/*
 * Copyright 2026, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
package org.openremote.agent.protocol.homeconnect;

import static org.openremote.agent.protocol.homeconnect.HomeConnectKeys.ACTIVE_PROGRAM;
import static org.openremote.agent.protocol.homeconnect.HomeConnectKeys.SELECTED_PROGRAM;
import static org.openremote.agent.protocol.homeconnect.HomeConnectKeys.STOP_PROGRAM;
import static org.openremote.model.syslog.SyslogCategory.PROTOCOL;
import static org.openremote.model.value.MetaItemType.AGENT_LINK;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.ws.rs.client.Client;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.openremote.agent.protocol.AbstractProtocol;
import org.openremote.agent.protocol.homeconnect.HomeConnectClient.HomeConnectException;
import org.openremote.agent.protocol.homeconnect.HomeConnectKeys.Category;
import org.openremote.container.web.WebTargetBuilder;
import org.openremote.model.Container;
import org.openremote.model.asset.Asset;
import org.openremote.model.asset.agent.ConnectionStatus;
import org.openremote.model.attribute.Attribute;
import org.openremote.model.attribute.AttributeEvent;
import org.openremote.model.attribute.AttributeRef;
import org.openremote.model.attribute.MetaItem;
import org.openremote.model.auth.OAuthRefreshTokenGrant;
import org.openremote.model.syslog.SyslogCategory;
import org.openremote.model.util.TextUtil;
import org.openremote.model.util.UniqueIdentifierGenerator;
import org.openremote.model.util.ValueUtil;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.MetaItemType;
import org.openremote.model.value.ValueConstraint;
import org.openremote.model.value.ValueDescriptor;
import org.openremote.model.value.ValueType;

/**
 * Protocol for the Home Connect cloud API.
 *
 * <ol>
 *   <li>Without a refresh token the protocol runs the OAuth device flow: it publishes the
 *       authorization URL and user code on the agent and polls until the user approves.
 *   <li>With a refresh token it opens the global event stream. Each time the stream opens (at most
 *       once per {@link #MIN_FULL_SYNC_INTERVAL_MILLIS}) it lists all appliances, fetches their
 *       state and creates or extends one asset per appliance under the agent.
 *   <li>Events update linked attributes; unknown keys add attributes; {@code PAIRED} provisions new
 *       appliances. Attribute writes become settings, program and command requests.
 * </ol>
 *
 * Structural work (REST calls, asset changes, writes) runs on one worker thread so requests are
 * serialised and stay within the API's rate limits.
 */
public class HomeConnectProtocol extends AbstractProtocol<HomeConnectAgent, HomeConnectAgentLink> {

  public static final String PROTOCOL_DISPLAY_NAME = "Home Connect";
  public static final String ASSET_COLOUR = "1c75bc";

  /** Pseudo key for an appliance's connection state, set from the list and connection events. */
  public static final String CONNECTED_KEY = "BSH.Common.Appliance.Connected";

  // Keep-alive events arrive every 55 seconds
  protected static final long STREAM_READ_TIMEOUT_MILLIS = 70000;
  // Missed events are not replayed, so state is fetched again after a reconnect, but not more
  // often than this to protect the daily request limit
  protected static final long MIN_FULL_SYNC_INTERVAL_MILLIS = 900000;

  protected static final Map<String, Function<String, HomeConnectApplianceAsset<?>>>
      ASSET_FACTORIES =
          Map.ofEntries(
              Map.entry("AirConditioner", HomeConnectAirConditionerAsset::new),
              Map.entry("CleaningRobot", HomeConnectCleaningRobotAsset::new),
              Map.entry("CoffeeMaker", HomeConnectCoffeeMakerAsset::new),
              Map.entry("CookProcessor", HomeConnectCookProcessorAsset::new),
              Map.entry("Cooktop", HomeConnectCooktopAsset::new),
              Map.entry("Dishwasher", HomeConnectDishwasherAsset::new),
              Map.entry("Dryer", HomeConnectDryerAsset::new),
              Map.entry("Freezer", HomeConnectFreezerAsset::new),
              Map.entry("FridgeFreezer", HomeConnectFridgeFreezerAsset::new),
              Map.entry("Hob", HomeConnectHobAsset::new),
              Map.entry("Hood", HomeConnectHoodAsset::new),
              Map.entry("Microwave", HomeConnectMicrowaveAsset::new),
              Map.entry("Oven", HomeConnectOvenAsset::new),
              Map.entry("Refrigerator", HomeConnectRefrigeratorAsset::new),
              Map.entry("WarmingDrawer", HomeConnectWarmingDrawerAsset::new),
              Map.entry("Washer", HomeConnectWasherAsset::new),
              Map.entry("WasherDryer", HomeConnectWasherDryerAsset::new),
              Map.entry("WineCooler", HomeConnectWineCoolerAsset::new));

  private static final Logger LOG = SyslogCategory.getLogger(PROTOCOL, HomeConnectProtocol.class);

  protected record ApplianceInfo(
      String haId, String type, String name, String brand, String vib, String enumber) {}

  /** Latest value of a key in attribute form (enums shortened) with its Home Connect unit. */
  protected record Item(Object value, String unit) {}

  protected record LinkedKey(AttributeRef ref, Class<?> valueType) {}

  protected final Map<String, ApplianceInfo> appliances = new ConcurrentHashMap<>();
  // haId -> key -> latest value
  protected final Map<String, Map<String, Item>> values = new ConcurrentHashMap<>();
  // haId -> key -> linked attribute
  protected final Map<String, Map<String, LinkedKey>> linkedKeys = new ConcurrentHashMap<>();
  // key -> enum type prefix learned from reads, used to expand short enum values on write
  protected final Map<String, String> enumPrefixes = new ConcurrentHashMap<>();
  protected final Map<String, List<String>> availablePrograms = new ConcurrentHashMap<>();
  protected final Set<String> pendingAssetSyncs = ConcurrentHashMap.newKeySet();

  protected Client restClient;
  protected HomeConnectClient client;
  protected HomeConnectEventStream eventStream;
  protected ExecutorService worker;
  protected ScheduledFuture<?> deviceFlowFuture;
  protected volatile boolean stopped;
  protected volatile boolean authorizing;
  protected volatile long lastFullSyncMillis;

  public HomeConnectProtocol(HomeConnectAgent agent) {
    super(agent);
  }

  @Override
  public String getProtocolName() {
    return PROTOCOL_DISPLAY_NAME;
  }

  @Override
  public String getProtocolInstanceUri() {
    return agent.getApiUrl();
  }

  @Override
  protected void doStart(Container container) throws Exception {
    if (agent.getClientId().filter(id -> !id.isBlank()).isEmpty()) {
      LOG.warning("Client ID is not set: " + agent);
      setConnectionStatus(ConnectionStatus.ERROR);
      return;
    }

    String apiUrl = agent.getApiUrl().replaceAll("/+$", "");
    restClient = WebTargetBuilder.createClient(executorService);
    client = new HomeConnectClient(restClient, apiUrl);
    worker =
        Executors.newSingleThreadExecutor(
            Thread.ofVirtual().name("HomeConnect-" + agent.getId()).factory());

    Optional<String> refreshToken = agent.getRefreshToken().filter(token -> !token.isBlank());
    if (refreshToken.isPresent()) {
      connect(refreshToken.get());
    } else {
      startDeviceFlow();
    }
  }

  @Override
  protected void doStop(Container container) throws Exception {
    stopped = true;
    if (eventStream != null) {
      eventStream.stop();
    }
    if (deviceFlowFuture != null) {
      deviceFlowFuture.cancel(true);
    }
    if (worker != null) {
      worker.shutdownNow();
    }
    if (restClient != null) {
      restClient.close();
    }
  }

  @Override
  public boolean onAgentAttributeChanged(AttributeEvent event) {
    if (event.getName().equals(HomeConnectAgent.AUTHORIZE.getName())) {
      if (Boolean.TRUE.equals(event.getValue().orElse(null))) {
        LOG.info("Authorization requested: " + agent);
        startDeviceFlow();
      }
      return false;
    }
    return super.onAgentAttributeChanged(event);
  }

  @Override
  protected void doLinkAttribute(
      String assetId, Attribute<?> attribute, HomeConnectAgentLink agentLink) {
    LinkedKey linkedKey =
        new LinkedKey(new AttributeRef(assetId, attribute.getName()), attribute.getTypeClass());
    linkedKeys
        .computeIfAbsent(agentLink.getHaId(), haId -> new ConcurrentHashMap<>())
        .put(agentLink.getKey(), linkedKey);

    // Publish the cached value; the asset may have been linked after its state was fetched
    Item item = values.getOrDefault(agentLink.getHaId(), Map.of()).get(agentLink.getKey());
    if (item != null) {
      updateLinkedAttribute(linkedKey.ref(), coerce(item.value(), linkedKey.valueType()));
    }
  }

  @Override
  protected void doUnlinkAttribute(
      String assetId, Attribute<?> attribute, HomeConnectAgentLink agentLink) {
    AttributeRef ref = new AttributeRef(assetId, attribute.getName());
    Map<String, LinkedKey> keys = linkedKeys.get(agentLink.getHaId());
    if (keys != null) {
      keys.computeIfPresent(
          agentLink.getKey(), (key, linkedKey) -> linkedKey.ref().equals(ref) ? null : linkedKey);
    }
  }

  @Override
  protected void doLinkedAttributeWrite(
      HomeConnectAgentLink agentLink, AttributeEvent event, Object processedValue) {
    boolean isButton =
        STOP_PROGRAM.equals(agentLink.getKey())
            || HomeConnectKeys.getCategory(agentLink.getKey()).orElse(null) == Category.COMMAND;
    // Momentary buttons also send false on release
    if (isButton && !Boolean.TRUE.equals(processedValue)) {
      return;
    }
    submit("write " + agentLink.getKey(), () -> write(agentLink, processedValue));
  }

  // ---------------------------------------------------------------------------------------------
  // Authorization

  protected synchronized void startDeviceFlow() {
    if (stopped || client == null) {
      return;
    }
    if (eventStream != null) {
      eventStream.stop();
      eventStream = null;
    }
    if (deviceFlowFuture != null) {
      deviceFlowFuture.cancel(false);
    }
    authorizing = true;
    setConnectionStatus(ConnectionStatus.WAITING);
    deviceFlowFuture =
        scheduledExecutorService.schedule(this::requestDeviceCode, 0, TimeUnit.SECONDS);
  }

  protected void requestDeviceCode() {
    JsonNode authorization;
    try {
      authorization = client.requestDeviceAuthorization(agent.getClientId().orElseThrow());
    } catch (Exception e) {
      LOG.log(Level.WARNING, "Device authorization request failed: " + agent, e);
      setConnectionStatus(ConnectionStatus.ERROR);
      return;
    }

    String url =
        authorization
            .path("verification_uri_complete")
            .asText(authorization.path("verification_uri").asText());
    String userCode = authorization.path("user_code").asText();
    setAgentAttribute(HomeConnectAgent.AUTHORIZATION_URL, url);
    setAgentAttribute(HomeConnectAgent.USER_CODE, userCode);
    LOG.info("Approve Home Connect access at " + url + " with code " + userCode + ": " + agent);

    long expiresAt =
        System.currentTimeMillis() + authorization.path("expires_in").asLong(300) * 1000;
    scheduleDeviceTokenPoll(
        authorization.path("device_code").asText(),
        authorization.path("interval").asInt(5),
        expiresAt);
  }

  protected synchronized void scheduleDeviceTokenPoll(
      String deviceCode, int intervalSeconds, long expiresAt) {
    if (stopped) {
      return;
    }
    deviceFlowFuture =
        scheduledExecutorService.schedule(
            () -> pollDeviceToken(deviceCode, intervalSeconds, expiresAt),
            intervalSeconds,
            TimeUnit.SECONDS);
  }

  protected void pollDeviceToken(String deviceCode, int intervalSeconds, long expiresAt) {
    if (stopped) {
      return;
    }
    if (System.currentTimeMillis() > expiresAt) {
      failDeviceFlow("the user code expired; press authorize to start again");
      return;
    }

    try {
      JsonNode token =
          client.requestDeviceToken(
              agent.getClientId().orElseThrow(), agent.getClientSecret().orElse(null), deviceCode);
      String refreshToken = token.path("refresh_token").asText(null);
      if (TextUtil.isNullOrEmpty(refreshToken)) {
        failDeviceFlow("the token response has no refresh token");
        return;
      }
      LOG.info("Home Connect access approved: " + agent);
      setAgentAttribute(HomeConnectAgent.AUTHORIZATION_URL, null);
      setAgentAttribute(HomeConnectAgent.USER_CODE, null);
      saveRefreshToken(refreshToken);
      connect(refreshToken);
    } catch (HomeConnectException e) {
      if ("authorization_pending".equals(e.errorKey)) {
        scheduleDeviceTokenPoll(deviceCode, intervalSeconds, expiresAt);
      } else if ("slow_down".equals(e.errorKey)) {
        scheduleDeviceTokenPoll(deviceCode, intervalSeconds + 5, expiresAt);
      } else {
        failDeviceFlow(e.getMessage());
      }
    } catch (Exception e) {
      LOG.log(Level.FINE, "Device token poll failed, retrying: " + agent, e);
      scheduleDeviceTokenPoll(deviceCode, intervalSeconds, expiresAt);
    }
  }

  protected void failDeviceFlow(String reason) {
    LOG.warning("Home Connect authorization failed, " + reason + ": " + agent);
    setAgentAttribute(HomeConnectAgent.AUTHORIZATION_URL, null);
    setAgentAttribute(HomeConnectAgent.USER_CODE, null);
    setConnectionStatus(ConnectionStatus.ERROR);
  }

  protected synchronized void connect(String refreshToken) {
    if (stopped) {
      return;
    }
    authorizing = false;
    OAuthRefreshTokenGrant grant =
        new OAuthRefreshTokenGrant(
            client.getTokenEndpointUri(),
            agent.getClientId().orElseThrow(),
            agent.getClientSecret().orElse(null),
            null,
            refreshToken);
    client.setAuthFilter(new HomeConnectOAuthFilter(restClient, grant, this::saveRefreshToken));
    setConnectionStatus(ConnectionStatus.CONNECTING);

    eventStream =
        new HomeConnectEventStream(
            client,
            () ->
                WebTargetBuilder.createClient(executorService, 1, STREAM_READ_TIMEOUT_MILLIS, null),
            new HomeConnectEventStream.Listener() {
              @Override
              public void onOpen() {
                setConnectionStatus(ConnectionStatus.CONNECTED);
                if (System.currentTimeMillis() - lastFullSyncMillis
                    >= MIN_FULL_SYNC_INTERVAL_MILLIS) {
                  submit("sync appliances", HomeConnectProtocol.this::syncAll);
                }
              }

              @Override
              public void onEvent(HomeConnectEventStream.Event event) {
                try {
                  handleEvent(event);
                } catch (Exception e) {
                  LOG.log(Level.WARNING, "Failed to handle event " + event + ": " + agent, e);
                }
              }

              @Override
              public void onClosed(Throwable error) {
                if (isInvalidGrant(error)) {
                  onAuthorizationInvalid();
                } else {
                  setConnectionStatus(ConnectionStatus.DISCONNECTED);
                }
              }
            });
    eventStream.start("HomeConnect-events-" + agent.getId());
  }

  protected void saveRefreshToken(String refreshToken) {
    setAgentAttribute(HomeConnectAgent.REFRESH_TOKEN, refreshToken);
  }

  /** The refresh token was rejected (revoked, expired or reused): ask the user to authorize. */
  protected void onAuthorizationInvalid() {
    // The stream and the worker can both report the same rejected token
    if (authorizing) {
      return;
    }
    LOG.warning("Home Connect rejected the refresh token, authorization required: " + agent);
    setAgentAttribute(HomeConnectAgent.REFRESH_TOKEN, null);
    startDeviceFlow();
  }

  protected static boolean isInvalidGrant(Throwable error) {
    for (Throwable t = error; t != null; t = t.getCause()) {
      if (t.getMessage() != null && t.getMessage().contains("invalid_grant")) {
        return true;
      }
    }
    return false;
  }

  protected void setAgentAttribute(AttributeDescriptor<?> descriptor, Object value) {
    sendAttributeEvent(new AttributeEvent(agent.getId(), descriptor.getName(), value));
  }

  // ---------------------------------------------------------------------------------------------
  // Events

  protected void handleEvent(HomeConnectEventStream.Event event) {
    String haId = event.id();
    if (event.type() == null || haId == null || haId.isBlank()) {
      return;
    }

    switch (event.type()) {
      case "STATUS", "NOTIFY", "EVENT" -> {
        for (JsonNode item : items(event.data())) {
          updateValue(
              haId,
              item.path("key").asText(),
              toJava(item.get("value")),
              item.path("unit").asText(null));
        }
      }
      case "CONNECTED" -> {
        updateValue(haId, CONNECTED_KEY, true, null);
        submit("sync appliance " + haId, () -> syncAppliance(haId, false));
      }
      case "DISCONNECTED" -> updateValue(haId, CONNECTED_KEY, false, null);
      case "PAIRED" -> submit("sync appliance " + haId, () -> syncAppliance(haId, true));
      case "DEPAIRED" -> {
        LOG.info("Appliance removed from the Home Connect account, keeping its asset: " + haId);
        updateValue(haId, CONNECTED_KEY, false, null);
      }
      default -> {
        // KEEP-ALIVE and unknown event types
      }
    }
  }

  /** Event data is either {"items":[...]} or a single item object. */
  protected static List<JsonNode> items(String data) {
    List<JsonNode> items = new ArrayList<>();
    if (TextUtil.isNullOrEmpty(data)) {
      return items;
    }
    try {
      JsonNode json = ValueUtil.JSON.readTree(data);
      if (json.has("items")) {
        json.get("items").forEach(items::add);
      } else if (json.has("key")) {
        items.add(json);
      }
    } catch (Exception e) {
      LOG.log(Level.FINE, "Ignoring unparseable event data: " + data, e);
    }
    return items;
  }

  protected void updateValue(String haId, String key, Object rawValue, String unit) {
    if (TextUtil.isNullOrEmpty(key)) {
      return;
    }
    HomeConnectKeys.getEnumPrefix(rawValue).ifPresent(prefix -> enumPrefixes.put(key, prefix));
    Object value = HomeConnectKeys.toAttributeValue(rawValue);
    values.computeIfAbsent(haId, id -> new ConcurrentHashMap<>()).put(key, new Item(value, unit));

    LinkedKey linkedKey = linkedKeys.getOrDefault(haId, Map.of()).get(key);
    if (linkedKey != null) {
      updateLinkedAttribute(linkedKey.ref(), coerce(value, linkedKey.valueType()));
    } else if (appliances.containsKey(haId) && pendingAssetSyncs.add(haId)) {
      // A key without an attribute; add it to the appliance's asset
      submit(
          "add attributes for " + haId,
          () -> {
            pendingAssetSyncs.remove(haId);
            syncAsset(haId);
          });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Provisioning

  protected void syncAll() {
    lastFullSyncMillis = System.currentTimeMillis();
    JsonNode list = client.get("").path("homeappliances");
    for (JsonNode appliance : list) {
      String haId = appliance.path("haId").asText();
      try {
        putApplianceInfo(appliance);
        if (isConnected(haId)) {
          fetchState(haId);
        }
        syncAsset(haId);
      } catch (Exception e) {
        handleError("sync appliance " + haId, e);
      }
    }
  }

  protected void syncAppliance(String haId, boolean refreshInfo) {
    if (refreshInfo || !appliances.containsKey(haId)) {
      putApplianceInfo(client.get(haId));
    }
    if (isConnected(haId)) {
      fetchState(haId);
    }
    syncAsset(haId);
  }

  protected void putApplianceInfo(JsonNode appliance) {
    String haId = appliance.path("haId").asText();
    appliances.put(
        haId,
        new ApplianceInfo(
            haId,
            appliance.path("type").asText(),
            appliance.path("name").asText(appliance.path("type").asText(haId)),
            appliance.path("brand").asText(null),
            appliance.path("vib").asText(null),
            appliance.path("enumber").asText(null)));
    updateValue(haId, CONNECTED_KEY, appliance.path("connected").asBoolean(), null);
  }

  protected boolean isConnected(String haId) {
    Item connected = values.getOrDefault(haId, Map.of()).get(CONNECTED_KEY);
    return connected != null && Boolean.TRUE.equals(connected.value());
  }

  /**
   * Fetches status, settings, programs and commands (6 requests). Requests that may return 404
   * alternate with ones that succeed, because 10 failed requests in a row block the client.
   */
  protected void fetchState(String haId) {
    putItems(haId, client.get(haId + "/status").path("status"));
    fetchProgram(haId, "programs/active", ACTIVE_PROGRAM);
    putItems(haId, client.get(haId + "/settings").path("settings"));
    fetchProgram(haId, "programs/selected", SELECTED_PROGRAM);

    try {
      List<String> programs = new ArrayList<>();
      client
          .get(haId + "/programs/available")
          .path("programs")
          .forEach(program -> programs.add(program.path("key").asText()));
      availablePrograms.put(haId, programs);
      if (!programs.isEmpty()) {
        values.get(haId).putIfAbsent(STOP_PROGRAM, new Item(null, null));
      }
    } catch (HomeConnectException e) {
      LOG.fine("No available programs for " + haId + ": " + e.errorKey);
    }

    try {
      client
          .get(haId + "/commands")
          .path("commands")
          .forEach(
              command ->
                  values.get(haId).putIfAbsent(command.path("key").asText(), new Item(null, null)));
    } catch (HomeConnectException e) {
      LOG.fine("No commands for " + haId + ": " + e.errorKey);
    }
  }

  protected void fetchProgram(String haId, String path, String rootKey) {
    try {
      JsonNode program = client.get(haId + "/" + path);
      updateValue(haId, rootKey, program.path("key").asText(null), null);
      putItems(haId, program.path("options"));
    } catch (HomeConnectException e) {
      if (e.status != 404) {
        throw e;
      }
      updateValue(haId, rootKey, null, null);
    }
  }

  protected void putItems(String haId, JsonNode items) {
    for (JsonNode item : items) {
      updateValue(
          haId,
          item.path("key").asText(),
          toJava(item.get("value")),
          item.path("unit").asText(null));
    }
  }

  /**
   * Creates the appliance's asset, or adds attributes for keys it does not have yet. Existing
   * attributes, the name, location and other user changes are kept.
   */
  protected void syncAsset(String haId) {
    ApplianceInfo info = appliances.get(haId);
    if (info == null) {
      return;
    }

    String assetId = UniqueIdentifierGenerator.generateId("HomeConnect" + agent.getId() + haId);
    Asset<?> existing = assetService.findAsset(assetId);
    HomeConnectApplianceAsset<?> asset;
    boolean changed = false;

    if (existing instanceof HomeConnectApplianceAsset<?> applianceAsset) {
      asset = applianceAsset;
    } else if (existing != null) {
      LOG.warning("Asset " + assetId + " exists but is not a Home Connect appliance: " + haId);
      return;
    } else {
      asset =
          ASSET_FACTORIES
              .getOrDefault(info.type(), HomeConnectGenericApplianceAsset::new)
              .apply(info.name());
      asset.setId(assetId);
      asset.setParentId(agent.getId());
      asset.setRealm(agent.getRealm());
      changed = true;
    }

    changed |= setIfEmpty(asset, HomeConnectApplianceAsset.HA_ID, info.haId());
    changed |= setIfEmpty(asset, HomeConnectApplianceAsset.BRAND, info.brand());
    changed |= setIfEmpty(asset, HomeConnectApplianceAsset.VIB, info.vib());
    changed |= setIfEmpty(asset, HomeConnectApplianceAsset.E_NUMBER, info.enumber());

    Map<String, AttributeDescriptor<?>> descriptors =
        ValueUtil.getAssetInfo(asset.getType())
            .map(typeInfo -> typeInfo.getAttributeDescriptors())
            .orElse(Map.of());

    for (Map.Entry<String, Item> entry : values.getOrDefault(haId, Map.of()).entrySet()) {
      changed |= linkAttribute(asset, descriptors, haId, entry.getKey(), entry.getValue());
    }

    if (changed) {
      LOG.fine("Saving asset for appliance " + haId + ": " + assetId);
      assetService.mergeAsset(asset);
    }
  }

  /** Ensures the asset has an attribute linked to the key; returns true if the asset changed. */
  protected boolean linkAttribute(
      HomeConnectApplianceAsset<?> asset,
      Map<String, AttributeDescriptor<?>> descriptors,
      String haId,
      String key,
      Item item) {
    String name = HomeConnectKeys.getAttributeName(key);
    Optional<Attribute<Object>> attribute = asset.getAttribute(name);

    // Two keys with the same name (e.g. a status and a setting): prefix the category
    if (attribute.isPresent() && isLinkedToOtherKey(attribute.get(), key)) {
      String prefix =
          HomeConnectKeys.getCategory(key).map(c -> c.name().toLowerCase()).orElse("other");
      name = prefix + Character.toUpperCase(name.charAt(0)) + name.substring(1);
      attribute = asset.getAttribute(name);
      if (attribute.isPresent() && isLinkedToOtherKey(attribute.get(), key)) {
        LOG.warning("No free attribute name for " + key + " on " + haId);
        return false;
      }
    }

    Attribute<?> target;
    if (attribute.isPresent()) {
      target = attribute.get();
      if (getLinkedKey(target).isPresent()) {
        return false;
      }
    } else {
      AttributeDescriptor<?> descriptor = descriptors.get(name);
      target =
          descriptor != null
              ? new Attribute<>(descriptor)
              : createDynamicAttribute(name, key, item);
      asset.getAttributes().add(target);
    }

    target.addOrReplaceMeta(
        new MetaItem<>(AGENT_LINK, new HomeConnectAgentLink(agent.getId(), haId, key)));

    List<String> programs = availablePrograms.get(haId);
    if ((ACTIVE_PROGRAM.equals(key) || SELECTED_PROGRAM.equals(key))
        && programs != null
        && !programs.isEmpty()) {
      target.addOrReplaceMeta(
          new MetaItem<>(
              MetaItemType.CONSTRAINTS,
              new ValueConstraint[] {new ValueConstraint.AllowedValues(programs.toArray())}));
    }
    return true;
  }

  protected Attribute<?> createDynamicAttribute(String name, String key, Item item) {
    Category category = HomeConnectKeys.getCategory(key).orElse(null);
    boolean isButton = category == Category.COMMAND;
    ValueDescriptor<?> type;
    if (isButton || item.value() instanceof Boolean) {
      type = ValueType.BOOLEAN;
    } else if (item.value() instanceof Number) {
      type = ValueType.NUMBER;
    } else {
      type = ValueType.TEXT;
    }

    Attribute<?> attribute = new Attribute<>(name, type);
    if (isButton) {
      attribute.addOrReplaceMeta(new MetaItem<>(MetaItemType.MOMENTARY));
    } else if (category != Category.SETTING && category != Category.ROOT) {
      attribute.addOrReplaceMeta(new MetaItem<>(MetaItemType.READ_ONLY));
    }
    HomeConnectKeys.toUnits(item.unit())
        .ifPresent(units -> attribute.addOrReplaceMeta(new MetaItem<>(MetaItemType.UNITS, units)));
    return attribute;
  }

  protected static boolean isLinkedToOtherKey(Attribute<?> attribute, String key) {
    return getLinkedKey(attribute).map(linkedKey -> !linkedKey.equals(key)).orElse(false);
  }

  protected static Optional<String> getLinkedKey(Attribute<?> attribute) {
    return attribute
        .getMetaValue(AGENT_LINK)
        .filter(HomeConnectAgentLink.class::isInstance)
        .map(link -> ((HomeConnectAgentLink) link).getKey());
  }

  protected static boolean setIfEmpty(
      Asset<?> asset, AttributeDescriptor<String> descriptor, String value) {
    if (value == null || asset.getAttributes().getValue(descriptor).isPresent()) {
      return false;
    }
    asset.getAttributes().getOrCreate(descriptor).setValue(value);
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Writes

  protected void write(HomeConnectAgentLink agentLink, Object value) {
    String haId = agentLink.getHaId();
    String key = agentLink.getKey();

    if (!isConnected(haId)) {
      LOG.warning("Appliance is not connected, ignoring write to " + key + ": " + haId);
      return;
    }

    try {
      if (STOP_PROGRAM.equals(key)) {
        client.delete(haId + "/programs/active");
      } else if (ACTIVE_PROGRAM.equals(key) || SELECTED_PROGRAM.equals(key)) {
        String path = ACTIVE_PROGRAM.equals(key) ? "programs/active" : "programs/selected";
        if (value == null || value.toString().isBlank()) {
          if (ACTIVE_PROGRAM.equals(key)) {
            client.delete(haId + "/" + path);
          }
          return;
        }
        client.put(
            haId + "/" + path, ValueUtil.JSON.createObjectNode().put("key", value.toString()));
      } else {
        Category category = HomeConnectKeys.getCategory(key).orElse(null);
        if (category == Category.COMMAND) {
          client.put(haId + "/commands/" + key, keyValue(key, true));
        } else if (category == Category.SETTING) {
          client.put(haId + "/settings/" + key, keyValue(key, toApiValue(key, value)));
        } else {
          LOG.warning("Key is read-only, ignoring write: " + key);
        }
      }
    } catch (HomeConnectException e) {
      LOG.warning("Home Connect rejected write to " + key + " on " + haId + ": " + e.getMessage());
    }
  }

  protected static ObjectNode keyValue(String key, Object value) {
    ObjectNode data = ValueUtil.JSON.createObjectNode();
    data.put("key", key);
    data.set("value", ValueUtil.JSON.valueToTree(value));
    return data;
  }

  /** Expands short enum values and sends whole numbers as integers. */
  protected Object toApiValue(String key, Object value) {
    if (value instanceof String text && !text.contains(".")) {
      String prefix = enumPrefixes.get(key);
      if (prefix != null) {
        return prefix + text;
      }
    }
    if (value instanceof Double number && number == Math.rint(number) && !number.isInfinite()) {
      return number.longValue();
    }
    return value;
  }

  // ---------------------------------------------------------------------------------------------
  // Helpers

  protected void submit(String description, Runnable task) {
    if (stopped || worker == null) {
      return;
    }
    worker.execute(
        () -> {
          try {
            task.run();
          } catch (Exception e) {
            handleError(description, e);
          }
        });
  }

  protected void handleError(String description, Exception e) {
    if (isInvalidGrant(e)) {
      onAuthorizationInvalid();
    } else {
      LOG.log(
          Level.WARNING,
          "Home Connect " + description + " failed: " + e.getMessage() + ": " + agent);
      LOG.log(Level.FINE, "Home Connect " + description + " failure", e);
    }
  }

  protected static Object coerce(Object value, Class<?> type) {
    if (value == null || type == null || type == Object.class) {
      return value;
    }
    return ValueUtil.getValueCoerced(value, type).orElse(null);
  }

  protected static Object toJava(JsonNode node) {
    if (node == null || node.isNull() || node.isMissingNode()) {
      return null;
    }
    if (node.isBoolean()) {
      return node.booleanValue();
    }
    if (node.isIntegralNumber()) {
      return node.longValue();
    }
    if (node.isNumber()) {
      return node.doubleValue();
    }
    if (node.isTextual()) {
      return node.textValue();
    }
    return ValueUtil.JSON.convertValue(node, Object.class);
  }
}
