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
package org.openremote.test.protocol.homeconnect

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.openremote.agent.protocol.homeconnect.HomeConnectAgent
import org.openremote.agent.protocol.homeconnect.HomeConnectApplianceAsset
import org.openremote.agent.protocol.homeconnect.HomeConnectDishwasherAsset
import org.openremote.agent.protocol.homeconnect.HomeConnectEventStream
import org.openremote.agent.protocol.homeconnect.HomeConnectKeys
import org.openremote.agent.protocol.homeconnect.HomeConnectProtocol
import org.openremote.agent.protocol.homeconnect.HomeConnectWasherAsset
import org.openremote.manager.agent.AgentService
import org.openremote.manager.asset.AssetProcessingService
import org.openremote.manager.asset.AssetStorageService
import org.openremote.model.asset.agent.ConnectionStatus
import org.openremote.model.attribute.AttributeEvent
import org.openremote.model.util.UniqueIdentifierGenerator
import org.openremote.test.ManagerContainerTrait
import spock.lang.Specification
import spock.util.concurrent.PollingConditions

import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

import static org.openremote.model.Constants.MASTER_REALM
import static org.openremote.model.value.MetaItemType.AGENT_LINK

class HomeConnectProtocolTest extends Specification implements ManagerContainerTrait {

  static final String DISHWASHER_ID = "SIEMENS-HCS02DWH1-6F8A2B"
  static final String WASHER_ID = "BOSCH-WAT28400-3C1E99"

  /** Minimal Home Connect API: OAuth device flow, appliance endpoints and the event stream. */
  static class MockHomeConnect {
    HttpServer server
    int devicePolls = 0
    int refreshTokenCounter = 1
    String validRefreshToken = "rt-1"
    int applianceListRequests = 0
    boolean rateLimitNextWrite = false
    List<String> writes = new CopyOnWriteArrayList<>()
    List<String> unauthorizedRequests = new CopyOnWriteArrayList<>()
    LinkedBlockingQueue<String> events = new LinkedBlockingQueue<>()
    volatile boolean running = true

    String dishwasher = """{"name":"Dishwasher","brand":"SIEMENS","vib":"HCS02DWH1","connected":true,"type":"Dishwasher","enumber":"HCS02DWH1/03","haId":"$DISHWASHER_ID"}"""
    String washer = """{"name":"Washer","brand":"BOSCH","vib":"WAT28400","connected":true,"type":"Washer","enumber":"WAT28400/01","haId":"$WASHER_ID"}"""

    void start() {
      server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
      server.executor = Executors.newCachedThreadPool()
      server.createContext("/") { HttpExchange exchange -> handle(exchange) }
      server.start()
    }

    void stop() {
      running = false
      server.stop(0)
    }

    String getUrl() {
      "http://127.0.0.1:${server.address.port}"
    }

    synchronized void handle(HttpExchange exchange) {
      def path = exchange.requestURI.path
      def method = exchange.requestMethod
      def body = new String(exchange.requestBody.readAllBytes(), StandardCharsets.UTF_8)

      if (path == "/security/oauth/device_authorization") {
        respond(exchange, 200, """{"device_code":"dc-1","user_code":"ABCD-1234","verification_uri":"$url/verify","verification_uri_complete":"$url/verify?user_code=ABCD-1234","expires_in":300,"interval":1}""")
        return
      }

      if (path == "/security/oauth/token") {
        def form = body.split("&").collectEntries {
          def parts = it.split("=", 2)
          [(URLDecoder.decode(parts[0], "UTF-8")): URLDecoder.decode(parts[1], "UTF-8")]
        }
        if (form.grant_type == "urn:ietf:params:oauth:grant-type:device_code") {
          if (devicePolls++ == 0) {
            respond(exchange, 400, """{"error":"authorization_pending"}""")
          } else {
            respond(exchange, 200, token())
          }
        } else if (form.grant_type == "refresh_token" && form.refresh_token == validRefreshToken) {
          respond(exchange, 200, token())
        } else {
          respond(exchange, 400, """{"error":"invalid_grant","error_description":"invalid refresh_token"}""")
        }
        return
      }

      if (!exchange.requestHeaders.getFirst("Authorization")?.startsWith("Bearer at-")) {
        unauthorizedRequests.add(path)
        respond(exchange, 401, """{"error":{"key":"invalid_token"}}""")
        return
      }

      if (path == "/api/homeappliances/events") {
        streamEvents(exchange)
        return
      }

      if (method != "GET") {
        writes.add("$method ${path.substring('/api/homeappliances/'.length())} $body".trim())
        if (rateLimitNextWrite) {
          rateLimitNextWrite = false
          exchange.responseHeaders.add("Retry-After", "2")
          respond(exchange, 429, """{"error":{"key":"429","description":"Too many requests"}}""")
        } else {
          respond(exchange, 204, null)
        }
        return
      }

      switch (path) {
        case "/api/homeappliances":
          applianceListRequests++
          respond(exchange, 200, """{"data":{"homeappliances":[$dishwasher]}}""")
          break
        case "/api/homeappliances/$WASHER_ID":
          respond(exchange, 200, """{"data":$washer}""")
          break
        case ~/.*\/status$/:
          respond(exchange, 200, """{"data":{"status":[
              {"key":"BSH.Common.Status.OperationState","value":"BSH.Common.EnumType.OperationState.Ready"},
              {"key":"BSH.Common.Status.DoorState","value":"BSH.Common.EnumType.DoorState.Closed"},
              {"key":"BSH.Common.Status.RemoteControlStartAllowed","value":true}]}}""")
          break
        case ~/.*\/settings$/:
          respond(exchange, 200, """{"data":{"settings":[
              {"key":"BSH.Common.Setting.PowerState","value":"BSH.Common.EnumType.PowerState.On"}]}}""")
          break
        case ~/.*\/programs\/active$/:
          respond(exchange, 404, """{"error":{"key":"SDK.Error.NoProgramActive","description":"There is no program active"}}""")
          break
        case ~/.*\/programs\/selected$/:
          respond(exchange, 200, """{"data":{"key":"Dishcare.Dishwasher.Program.Eco50","options":[
              {"key":"BSH.Common.Option.RemainingProgramTime","value":10800,"unit":"seconds"}]}}""")
          break
        case ~/.*\/programs\/available$/:
          respond(exchange, 200, """{"data":{"programs":[
              {"key":"Dishcare.Dishwasher.Program.Eco50"},{"key":"Dishcare.Dishwasher.Program.Quick45"}]}}""")
          break
        case ~/.*\/commands$/:
          respond(exchange, 200, """{"data":{"commands":[{"key":"BSH.Common.Command.PauseProgram","name":"Pause"}]}}""")
          break
        default:
          respond(exchange, 404, """{"error":{"key":"SDK.Error.UnknownPath"}}""")
      }
    }

    String token() {
      validRefreshToken = "rt-${++refreshTokenCounter}"
      """{"access_token":"at-$refreshTokenCounter","refresh_token":"$validRefreshToken","expires_in":86400,"token_type":"Bearer"}"""
    }

    // Called with the monitor held; release it while streaming so other requests are served
    void streamEvents(HttpExchange exchange) {
      exchange.responseHeaders.add("Content-Type", "text/event-stream")
      exchange.sendResponseHeaders(200, 0)
      Thread.start {
        def out = exchange.responseBody
        try {
          while (running) {
            def event = events.poll(20, TimeUnit.SECONDS) ?: "event: KEEP-ALIVE\n\n"
            out.write(event.getBytes(StandardCharsets.UTF_8))
            out.flush()
          }
        } catch (IOException ignored) {
          // Client closed the stream
        } finally {
          exchange.close()
        }
      }
    }

    void sendEvent(String type, String haId, String data) {
      events.add("event: $type\ndata: $data\nid: $haId\n\n")
    }

    static void respond(HttpExchange exchange, int status, String body) {
      if (body == null) {
        exchange.sendResponseHeaders(status, -1)
        exchange.close()
        return
      }
      def bytes = body.getBytes(StandardCharsets.UTF_8)
      exchange.responseHeaders.add("Content-Type", "application/json")
      exchange.sendResponseHeaders(status, bytes.length)
      exchange.responseBody.write(bytes)
      exchange.close()
    }
  }

  def "Event stream parser handles multi-line data, comments and missing fields"() {
    given:
    def stream = """: comment
event: STATUS
data: {"items":[
data: ]}
id: HA-1

event: KEEP-ALIVE

data: no type
"""
    def events = []

    when:
    HomeConnectEventStream.read(new ByteArrayInputStream(stream.getBytes(StandardCharsets.UTF_8)), {
      events.add(it)
    })

    then: "the last event without a terminating blank line is dropped, as the SSE spec requires"
    events.size() == 2
    events[0].type() == "STATUS"
    events[0].id() == "HA-1"
    events[0].data() == '{"items":[\n]}'
    events[1].type() == "KEEP-ALIVE"
  }

  def "Home Connect keys map to attribute names and values"() {
    expect:
    HomeConnectKeys.getAttributeName(key) == name

    where:
    key                                                              | name
    "BSH.Common.Status.OperationState"                               | "operationState"
    "BSH.Common.Root.ActiveProgram"                                  | "activeProgram"
    "Refrigeration.Common.Setting.BottleCooler.SetpointTemperature" | "bottleCoolerSetpointTemperature"
    "LaundryCare.Washer.Setting.IDos1BaseLevel"                      | "iDos1BaseLevel"
    "Cooking.Common.Option.Hood.VentingLevel"                        | "hoodVentingLevel"
    "BSH.Common.Appliance.Connected"                                 | "connected"
  }

  def "Home Connect agent authorizes, provisions appliances and follows events"() {
    given: "a mock Home Connect API"
    def mock = new MockHomeConnect()
    mock.start()

    and: "the container is started"
    def conditions = new PollingConditions(timeout: 60, delay: 0.5)
    def container = startContainer(defaultConfig(), defaultServices())
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetProcessingService = container.getService(AssetProcessingService.class)
    def agentService = container.getService(AgentService.class)

    when: "a Home Connect agent without a refresh token is created"
    def agent = new HomeConnectAgent("Home Connect")
    agent.setRealm(MASTER_REALM)
    agent.setClientId("test-client")
    agent.setApiUrl(mock.url)
    agent = assetStorageService.merge(agent)

    then: "the device flow publishes the user code and the approved token is saved after rotation"
    conditions.eventually {
      def stored = assetStorageService.find(agent.id) as HomeConnectAgent
      assert mock.devicePolls == 2
      assert stored.getRefreshToken().orElse(null) == "rt-3"
      assert stored.getAttributes().getValue(HomeConnectAgent.USER_CODE).orElse(null) == null
      assert agentService.getAgent(agent.id).getAgentStatus().orElse(null) == ConnectionStatus.CONNECTED
    }
    def protocol = agentService.getProtocolInstance(agent.id) as HomeConnectProtocol

    and: "the dishwasher is provisioned as a typed asset under the agent with linked attributes"
    def dishwasherId = UniqueIdentifierGenerator.generateId("HomeConnect" + agent.id + DISHWASHER_ID)
    conditions.eventually {
      def dishwasher = assetStorageService.find(dishwasherId) as HomeConnectDishwasherAsset
      assert dishwasher != null
      assert dishwasher.parentId == agent.id
      assert dishwasher.name == "Dishwasher"
      assert dishwasher.getHaId().orElse(null) == DISHWASHER_ID
      assert dishwasher.getAttribute(HomeConnectApplianceAsset.OPERATION_STATE).get().hasMeta(AGENT_LINK)
      assert dishwasher.getOperationState().orElse(null) == "Ready"
      assert dishwasher.getConnected().orElse(false)
      assert dishwasher.getAttributes().getValue(HomeConnectApplianceAsset.DOOR_STATE).orElse(null) == "Closed"
      assert dishwasher.getAttributes().getValue(HomeConnectApplianceAsset.POWER_STATE).orElse(null) == "On"
      assert dishwasher.getAttributes().getValue(HomeConnectApplianceAsset.SELECTED_PROGRAM).orElse(null) == "Dishcare.Dishwasher.Program.Eco50"
      assert dishwasher.getAttributes().getValue(HomeConnectApplianceAsset.REMAINING_PROGRAM_TIME).orElse(null) == 10800
      assert dishwasher.getAttributes().has(HomeConnectApplianceAsset.PAUSE_PROGRAM)
      assert dishwasher.getAttributes().has(HomeConnectApplianceAsset.STOP_PROGRAM)
    }

    and: "the token rotation did not restart the agent"
    agentService.getProtocolInstance(agent.id).is(protocol)
    mock.unauthorizedRequests.isEmpty()

    when: "a status event arrives"
    mock.sendEvent("STATUS", DISHWASHER_ID, '{"items":[{"key":"BSH.Common.Status.OperationState","value":"BSH.Common.EnumType.OperationState.Run","timestamp":1765360000}]}')

    then: "the linked attribute is updated"
    conditions.eventually {
      def dishwasher = assetStorageService.find(dishwasherId) as HomeConnectDishwasherAsset
      assert dishwasher.getOperationState().orElse(null) == "Run"
    }

    when: "an event carries a key the asset has no attribute for"
    mock.sendEvent("NOTIFY", DISHWASHER_ID, '{"items":[{"key":"Dishcare.Dishwasher.Option.ExtraDry","value":true}]}')

    then: "a dynamic attribute is added and linked"
    conditions.eventually {
      def dishwasher = assetStorageService.find(dishwasherId)
      assert dishwasher.getAttribute("extraDry").flatMap { it.getValue() }.orElse(null) == true
    }

    when: "the power state is written with its short enum value"
    assetProcessingService.sendAttributeEvent(new AttributeEvent(dishwasherId, HomeConnectApplianceAsset.POWER_STATE.name, "Off"))

    then: "the setting is sent with the full enum value"
    conditions.eventually {
      assert mock.writes.contains('PUT ' + DISHWASHER_ID + '/settings/BSH.Common.Setting.PowerState {"data":{"key":"BSH.Common.Setting.PowerState","value":"BSH.Common.EnumType.PowerState.Off"}}')
    }

    when: "the stop button is pressed"
    assetProcessingService.sendAttributeEvent(new AttributeEvent(dishwasherId, HomeConnectApplianceAsset.STOP_PROGRAM.name, true))

    then: "the active program is deleted"
    conditions.eventually {
      assert mock.writes.contains("DELETE $DISHWASHER_ID/programs/active".toString())
    }

    when: "Home Connect answers a write with 429"
    mock.rateLimitNextWrite = true
    assetProcessingService.sendAttributeEvent(new AttributeEvent(dishwasherId, HomeConnectApplianceAsset.SELECTED_PROGRAM.name, "Dishcare.Dishwasher.Program.Quick45"))

    then: "requests are paused until Retry-After has passed"
    conditions.eventually {
      assert mock.writes.any { it.startsWith("PUT $DISHWASHER_ID/programs/selected") }
      assert protocol.client.blockedUntilMillis> 0
    }

    when: "a new appliance is paired"
    mock.sendEvent("PAIRED", WASHER_ID, '{"key":"BSH.Common.Appliance.Paired","value":true}')

    then: "it is provisioned with its own asset type"
    def washerId = UniqueIdentifierGenerator.generateId("HomeConnect" + agent.id + WASHER_ID)
    conditions.eventually {
      def washer = assetStorageService.find(washerId)
      assert washer instanceof HomeConnectWasherAsset
      assert washer.parentId == agent.id
    }

    when: "the user renames the dishwasher and the agent restarts"
    def renamedDishwasher = assetStorageService.find(dishwasherId)
    renamedDishwasher.setName("Kitchen dishwasher")
    assetStorageService.merge(renamedDishwasher)
    def updatedAgent = assetStorageService.find(agent.id) as HomeConnectAgent
    updatedAgent.setClientSecret("secret")
    assetStorageService.merge(updatedAgent)

    then: "the new protocol instance syncs again with the saved token and keeps the user's name"
    conditions.eventually {
      assert !agentService.getProtocolInstance(agent.id).is(protocol)
      assert mock.applianceListRequests == 2
      assert agentService.getAgent(agent.id).getAgentStatus().orElse(null) == ConnectionStatus.CONNECTED
    }
    conditions.eventually {
      assert assetStorageService.find(dishwasherId).name == "Kitchen dishwasher"
      assert mock.unauthorizedRequests.isEmpty()
    }

    cleanup: "the mock server is stopped"
    mock?.stop()
  }
}
