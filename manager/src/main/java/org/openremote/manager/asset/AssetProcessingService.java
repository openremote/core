/*
 * Copyright 2017, OpenRemote Inc.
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
package org.openremote.manager.asset;

import static org.openremote.model.attribute.AttributeWriteFailure.*;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Tags;
import io.micrometer.core.instrument.Timer;
import jakarta.persistence.LockModeType;
import jakarta.validation.ConstraintViolation;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import org.apache.camel.Exchange;
import org.apache.camel.FluentProducerTemplate;
import org.apache.camel.ServiceStatus;
import org.apache.camel.builder.RouteBuilder;
import org.apache.camel.builder.RouteConfigurationBuilder;
import org.hibernate.jpa.AvailableHints;
import org.openremote.container.message.MessageBrokerService;
import org.openremote.container.persistence.PersistenceService;
import org.openremote.container.timer.TimerService;
import org.openremote.manager.agent.AgentService;
import org.openremote.manager.datapoint.AssetDatapointService;
import org.openremote.manager.event.AttributeEventInterceptor;
import org.openremote.manager.event.ClientEventService;
import org.openremote.manager.event.EventSubscriptionAuthorizer;
import org.openremote.manager.gateway.GatewayConnector;
import org.openremote.manager.gateway.GatewayService;
import org.openremote.manager.rules.RulesService;
import org.openremote.manager.security.ManagerIdentityService;
import org.openremote.model.Constants;
import org.openremote.model.Container;
import org.openremote.model.ContainerService;
import org.openremote.model.asset.Asset;
import org.openremote.model.attribute.Attribute;
import org.openremote.model.attribute.AttributeEvent;
import org.openremote.model.event.Event;
import org.openremote.model.security.ClientRole;
import org.openremote.model.util.ValueUtil;
import org.openremote.model.value.MetaItemType;

/**
 * Receives {@link AttributeEvent} from various sources (clients and services) and processes them.
 * An {@link AttributeEventInterceptor} can register to intercept the events using {@link
 * #addEventInterceptor} at which point they can decide whether or not to allow the event to
 * continue being processed or not.
 *
 * <p>Any {@link AttributeEvent}s that fail to be processed will generate an {@link
 * AssetProcessingException} which will be logged; there is currently no dead letter queue or retry
 * processing.
 *
 * <p>
 *
 * <h2>Rules Service processing logic</h2>
 *
 * <p>Checks if attribute has {@link MetaItemType#RULE_STATE}, and if so the message is passed
 * through the rule engines that are in scope for the asset.
 *
 * <p>
 *
 * <h2>Asset Storage Service processing logic</h2>
 *
 * <p>Always tries to persist the attribute value in the database and allows the message to continue
 * if the commit was successful.
 *
 * <h2>Asset Datapoint Service processing logic</h2>
 *
 * <p>Checks if attribute has {@link MetaItemType#STORE_DATA_POINTS} set to false or if the
 * attribute does not have an {@link org.openremote.model.asset.agent.AgentLink} meta, and if so the
 * {@link AttributeEvent} is not stored in a time series DB of historical data, otherwise the value
 * is stored. Then allows the message to continue if the commit was successful.
 */
public class AssetProcessingService extends RouteBuilder implements ContainerService {

  public static final String ATTRIBUTE_EVENT_ROUTE_CONFIG_ID = "attributeEvent";
  public static final int PRIORITY = AssetStorageService.PRIORITY + 1000;
  public static final String ATTRIBUTE_EVENT_PROCESSOR = "direct://AttributeEventProcessor";
  private static final String ATTRIBUTE_EVENT_ROUTE_ID = "AttributeEvent-Processor";
  private static final String ATTRIBUTE_EVENT_SEND_ENDPOINT =
      ATTRIBUTE_EVENT_PROCESSOR + "?block=false";
  private static final System.Logger LOG = System.getLogger(AssetProcessingService.class.getName());
  protected final List<AttributeEventInterceptor> eventInterceptors = new ArrayList<>();
  protected TimerService timerService;
  protected ManagerIdentityService identityService;
  protected PersistenceService persistenceService;
  protected RulesService rulesService;
  protected AgentService agentService;
  protected GatewayService gatewayService;
  protected AssetStorageService assetStorageService;
  protected AssetDatapointService assetDatapointService;
  protected AttributeLinkingService assetAttributeLinkingService;
  protected MessageBrokerService messageBrokerService;
  protected ClientEventService clientEventService;
  // Used in testing to detect if initial/startup processing has completed
  protected long lastProcessedEventTimestamp = System.currentTimeMillis();
  protected ExecutorService executorService;
  protected MeterRegistry meterRegistry;
  protected Timer eventTimer;
  protected Map<String, Counter> eventCounters;

  public static class AttributeEventProcessorUnavailableException extends IllegalStateException {
    private AttributeEventProcessorUnavailableException() {
      super("Attribute event processor is not ready");
    }
  }

  @Override
  public int getPriority() {
    return PRIORITY;
  }

  @Override
  public void init(Container container) throws Exception {
    timerService = container.getService(TimerService.class);
    identityService = container.getService(ManagerIdentityService.class);
    persistenceService = container.getService(PersistenceService.class);
    rulesService = container.getService(RulesService.class);
    agentService = container.getService(AgentService.class);
    gatewayService = container.getService(GatewayService.class);
    assetStorageService = container.getService(AssetStorageService.class);
    assetDatapointService = container.getService(AssetDatapointService.class);
    assetAttributeLinkingService = container.getService(AttributeLinkingService.class);
    messageBrokerService = container.getService(MessageBrokerService.class);
    clientEventService = container.getService(ClientEventService.class);
    executorService = container.getExecutor();
    EventSubscriptionAuthorizer assetEventAuthorizer =
        AssetStorageService.assetInfoAuthorizer(identityService, assetStorageService);

    clientEventService.addSubscriptionAuthorizer(
        (requestedRealm, auth, subscription) -> {
          if (!subscription.isEventType(AttributeEvent.class)) {
            return false;
          }
          return assetEventAuthorizer.authorise(requestedRealm, auth, subscription);
        });

    // TODO: Introduce caching here similar to ActiveMQ auth caching
    clientEventService.addEventAuthorizer(
        (requestedRealm, authContext, event) -> {
          if (!(event instanceof AttributeEvent attributeEvent)) {
            return false;
          }

          if (authContext != null && authContext.isSuperUser()) {
            return true;
          }

          // Check realm against user
          if (!identityService
              .getIdentityProvider()
              .isRealmActiveAndAccessible(authContext, requestedRealm)) {
            LOG.log(
                System.Logger.Level.INFO,
                "Realm is inactive, inaccessible or nonexistent: " + requestedRealm);
            return false;
          }

          // Users must have write attributes role
          if (authContext != null
              && !authContext.hasResourceRole(
                  ClientRole.WRITE_ATTRIBUTES.getValue(), Constants.KEYCLOAK_CLIENT_ID)) {
            LOG.log(
                System.Logger.Level.DEBUG,
                "User doesn't have required role '"
                    + ClientRole.WRITE_ATTRIBUTES
                    + "': username="
                    + authContext.getUsername()
                    + ", userRealm="
                    + authContext.getAuthenticatedRealmName());
            return false;
          }

          // Have to load the asset and attribute to perform additional checks - should permissions
          // be moved out of the
          // asset model (possibly if the performance is determined to be not good enough)
          // TODO: Use a targeted query to retrieve just the info we need
          Asset<?> asset = assetStorageService.find(attributeEvent.getId());
          Attribute<?> attribute =
              asset != null ? asset.getAttribute(attributeEvent.getName()).orElse(null) : null;

          if (asset == null || !asset.hasAttribute(attributeEvent.getName())) {
            LOG.log(
                System.Logger.Level.INFO,
                () ->
                    "Cannot authorize asset event as asset and/or attribute doesn't exist: "
                        + attributeEvent.getRef());
            return false;
          } else if (!Objects.equals(requestedRealm, asset.getRealm())) {
            LOG.log(
                System.Logger.Level.INFO,
                () ->
                    "Asset is not in the requested realm: requestedRealm="
                        + requestedRealm
                        + ", ref="
                        + attributeEvent.getRef());
            return false;
          }

          if (authContext != null) {
            // Check restricted user
            if (identityService.getIdentityProvider().isRestrictedUser(authContext)) {
              // Must be asset linked to user
              if (!assetStorageService.isUserAsset(
                  authContext.getUserId(), attributeEvent.getId())) {
                LOG.log(
                    System.Logger.Level.DEBUG,
                    () ->
                        "Restricted user is not linked to asset '"
                            + attributeEvent.getId()
                            + "': username="
                            + authContext.getUsername()
                            + ", userRealm="
                            + authContext.getAuthenticatedRealmName());
                return false;
              }

              if (attribute == null
                  || !attribute.getMetaValue(MetaItemType.ACCESS_RESTRICTED_WRITE).orElse(false)) {
                LOG.log(
                    System.Logger.Level.DEBUG,
                    () ->
                        "Asset attribute doesn't support restricted write on '"
                            + attributeEvent.getRef()
                            + "': username="
                            + authContext.getUsername()
                            + ", userRealm="
                            + authContext.getAuthenticatedRealmName());
                return false;
              }
            }
          } else {
            // Check attribute has public write flag set to true for anonymous write
            if (attribute == null
                || !attribute.getMetaValue(MetaItemType.ACCESS_PUBLIC_WRITE).orElse(false)) {
              LOG.log(
                  System.Logger.Level.DEBUG,
                  () ->
                      "Asset doesn't support public write on '"
                          + attributeEvent.getRef()
                          + "': username=null");
              return false;
            }
          }

          return true;
        });

    // Add exception handling for attribute event processing that logs queue full exceptions and
    // counts them
    messageBrokerService
        .getContext()
        .addRoutesConfigurations(
            new RouteConfigurationBuilder() {
              @SuppressWarnings("unchecked")
              @Override
              public void configuration() throws Exception {
                routeConfiguration(ATTRIBUTE_EVENT_ROUTE_CONFIG_ID)
                    .onException(
                        IllegalStateException.class,
                        RejectedExecutionException.class,
                        AssetProcessingException.class)
                    .handled(true)
                    .logExhausted(false)
                    .logStackTrace(false)
                    .process(
                        exchange -> {
                          Exception exception =
                              exchange.getProperty(Exchange.EXCEPTION_CAUGHT, Exception.class);

                          if (exception instanceof RejectedExecutionException
                              || (exception instanceof IllegalStateException illegalStateException
                                  && "Queue full".equals(illegalStateException.getMessage()))) {
                            exception =
                                new AssetProcessingException(
                                    QUEUE_FULL, "Queue for this message is full");
                          }

                          // Make the exception available if MEP is InOut
                          exchange.getMessage().setBody(exception);

                          if (!LOG.isLoggable(System.Logger.Level.WARNING)) {
                            return;
                          }

                          Object body = exchange.getIn().getBody();
                          StringBuilder error =
                              new StringBuilder("Route '")
                                  .append(exchange.getFromRouteId())
                                  .append("' error processing message: ")
                                  .append(body);

                          if (exception instanceof AssetProcessingException processingException) {
                            if (processingException.getReason() == ASSET_NOT_FOUND) {
                              LOG.log(System.Logger.Level.DEBUG, error::toString);
                            } else {
                              LOG.log(System.Logger.Level.WARNING, error::toString);
                            }
                          } else {
                            LOG.log(System.Logger.Level.WARNING, error::toString, exception);
                          }
                        });
              }
            });

    messageBrokerService.getContext().addRoutes(this);

    if (container.getMeterRegistry() != null) {
      meterRegistry = container.getMeterRegistry();
      eventCounters = new ConcurrentHashMap<>();
      eventTimer = meterRegistry.timer("or.attributes", Tags.empty());
    }
  }

  @Override
  public void start(Container container) throws Exception {}

  @Override
  public void stop(Container container) throws Exception {}

  @Override
  public void configure() throws Exception {

    // All user authorization checks MUST have been carried out before events reach this queue
    from(ATTRIBUTE_EVENT_PROCESSOR)
        .routeId(ATTRIBUTE_EVENT_ROUTE_ID)
        .routeConfigurationId(ATTRIBUTE_EVENT_ROUTE_CONFIG_ID)
        .threads()
        .executorService(executorService)
        .process(
            exchange -> {
              AttributeEvent event = exchange.getIn().getBody(AttributeEvent.class);

              if (event.getId() == null || event.getId().isEmpty())
                throw new AssetProcessingException(ASSET_ID_MISSING);
              if (event.getName() == null || event.getName().isEmpty())
                throw new AssetProcessingException(ATTRIBUTE_NAME_MISSING);

              if (event.getTimestamp() <= 0) {
                // Set timestamp if not set
                event.setTimestamp(timerService.getCurrentTimeMillis());
              } else if (event.getTimestamp() > timerService.getCurrentTimeMillis()) {
                // Use system time if event time is in the future (clock issue)
                event.setTimestamp(timerService.getCurrentTimeMillis());
              }

              LOG.log(
                  System.Logger.Level.TRACE,
                  () -> ">>> Attribute event processing start: " + event);
              Counter counter = getEventCounter(event.getSource());
              if (counter != null) {
                counter.increment();
              }

              boolean processed =
                  eventTimer != null
                      ? eventTimer.record(() -> processAttributeEvent(event))
                      : processAttributeEvent(event);

              exchange.getIn().setBody(processed);
            });
  }

  protected Counter getEventCounter(String source) {
    if (eventCounters == null) {
      return null;
    }
    String sourceTag = source == null ? "none" : source;
    if (sourceTag.startsWith(GatewayConnector.REMOTE_EVENT_SOURCE_PREFIX)) {
      // Keep one metric series for all gateway events.
      sourceTag = GatewayConnector.EVENT_SOURCE;
    }
    return eventCounters.computeIfAbsent(
        sourceTag,
        eventSource -> meterRegistry.counter("or.attributes", Tags.of("source", eventSource)));
  }

  public void addEventInterceptor(AttributeEventInterceptor eventInterceptor) {
    eventInterceptors.add(eventInterceptor);
    eventInterceptors.sort(Comparator.comparingInt(AttributeEventInterceptor::getPriority));
  }

  /**
   * Send an internal attribute change event for asynchronous processing.
   *
   * @throws AttributeEventProcessorUnavailableException if attribute event processing is
   *     unavailable
   */
  public void sendAttributeEvent(AttributeEvent attributeEvent) {
    sendAttributeEvent(attributeEvent, null);
  }

  /**
   * Send an internal attribute change event for asynchronous processing.
   *
   * @throws AttributeEventProcessorUnavailableException if attribute event processing is
   *     unavailable
   */
  public void sendAttributeEvent(AttributeEvent attributeEvent, String source) {
    prepareAttributeEvent(attributeEvent, source).asyncSend();
  }

  /**
   * Process an internal attribute change before continuing startup work that depends on the value.
   *
   * @throws AttributeEventProcessorUnavailableException if attribute event processing is
   *     unavailable
   * @throws AssetProcessingException if the attribute event cannot be processed
   */
  public void sendAttributeEventAndWait(AttributeEvent attributeEvent, String source) {
    Object result = prepareAttributeEvent(attributeEvent, source).request();
    if (result instanceof RuntimeException failure) {
      throw failure;
    }
  }

  private FluentProducerTemplate prepareAttributeEvent(
      AttributeEvent attributeEvent, String source) {
    if (messageBrokerService == null
        || !messageBrokerService.isStarted()
        || messageBrokerService
                .getContext()
                .getRouteController()
                .getRouteStatus(ATTRIBUTE_EVENT_ROUTE_ID)
            != ServiceStatus.Started) {
      throw new AttributeEventProcessorUnavailableException();
    }

    attributeEvent.setSource(source);
    if (attributeEvent.getTimestamp() <= 0) {
      attributeEvent.setTimestamp(timerService.getCurrentTimeMillis());
    }

    // Fail promptly if the consumer stops between the readiness check and the send.
    return messageBrokerService
        .getFluentProducerTemplate()
        .withBody(attributeEvent)
        .to(ATTRIBUTE_EVENT_SEND_ENDPOINT);
  }

  /**
   * Processes an attribute event under the per-asset lock. Inbound gateway events also hold a
   * database write lock through ownership validation and the update. Interceptors may consume the
   * event before it reaches storage.
   *
   * @param event the incoming attribute event, including its source
   * @return {@code true} if an update or outdated event was published, or {@code false} if an
   *     interceptor consumed the event
   * @throws AssetProcessingException if the asset or attribute is unavailable or processing fails
   */
  protected boolean processAttributeEvent(AttributeEvent event) throws AssetProcessingException {

    return assetStorageService.withAssetLock(
        event.getId(),
        () -> {
          long startMillis = System.currentTimeMillis();
          // Need to record time here otherwise an infinite loop generated inside one of the
          // interceptors means the timestamp
          // is not updated so tests can't then detect the problem.
          lastProcessedEventTimestamp = startMillis;

          Event result =
              persistenceService.doReturningTransaction(
                  em -> {
                    // Hold the row lock for inbound gateway writes through the ancestry check
                    // and update. Ordinary writes acquire a database lock when they update the row.
                    String source = event.getSource();
                    LockModeType lockMode =
                        source != null
                                && source.startsWith(GatewayConnector.REMOTE_EVENT_SOURCE_PREFIX)
                            ? LockModeType.PESSIMISTIC_WRITE
                            : LockModeType.NONE;
                    // TODO: Retrieve optimized DTO rather than whole asset
                    // Interceptors can mutate the asset or event in memory. Persist the value
                    // separately through updateAttributeValue.
                    Asset<?> asset =
                        em.find(
                            Asset.class,
                            event.getId(),
                            lockMode,
                            Map.of(AvailableHints.HINT_READ_ONLY, true));

                    // Treat pending deletion as missing so queued events cannot modify the asset.
                    if (asset == null || asset.isDeletePending()) {
                      throw new AssetProcessingException(ASSET_NOT_FOUND, event.getId());
                    }

                    Attribute<Object> attribute =
                        asset
                            .getAttribute(event.getName())
                            .orElseThrow(
                                () ->
                                    new AssetProcessingException(
                                        ATTRIBUTE_NOT_FOUND, event.getRef().toString()));

                    // Type coercion
                    Object value =
                        event
                            .getValue()
                            .map(
                                eventValue -> {
                                  Class<?> attributeValueType = attribute.getTypeClass();
                                  return ValueUtil.getValueCoerced(eventValue, attributeValueType)
                                      .orElseThrow(
                                          () -> {
                                            String msg =
                                                "Event processing failed unable to coerce value into the correct value type: realm="
                                                    + event.getRealm()
                                                    + ", attribute="
                                                    + event.getRef()
                                                    + ", event value type="
                                                    + eventValue.getClass()
                                                    + ", attribute value type="
                                                    + attributeValueType;
                                            return new AssetProcessingException(INVALID_VALUE, msg);
                                          });
                                })
                            .orElse(null);
                    event.setValue(value);

                    AttributeEvent enrichedEvent =
                        new AttributeEvent(
                                asset,
                                attribute,
                                event.getSource(),
                                event.getValue().orElse(null),
                                event.getTimestamp(),
                                attribute.getValue().orElse(null),
                                attribute.getTimestamp().orElse(0L))
                            .setOptimisticWriteSource(event.getOptimisticWriteSource());

                    // Do standard JSR-380 validation on the event
                    Set<ConstraintViolation<AttributeEvent>> validationFailures =
                        ValueUtil.validate(enrichedEvent);

                    if (!validationFailures.isEmpty()) {
                      String msg =
                          "Event processing failed value failed constraint validation: realm="
                              + enrichedEvent.getRealm()
                              + ", attribute="
                              + enrichedEvent.getRef()
                              + ", event value type="
                              + enrichedEvent
                                  .getValue()
                                  .map(v -> v.getClass().getName())
                                  .orElse("null")
                              + ", attribute value type="
                              + enrichedEvent.getTypeClass();
                      throw new AssetProcessingException(INVALID_VALUE, msg);
                    }

                    // TODO: Remove AttributeExecuteStatus
                    //            // For executable attributes, non-sensor sources can set a
                    // writable attribute execute status
                    //            if (attribute.getType() == ValueType.EXECUTION_STATUS && source !=
                    // SENSOR) {
                    //                Optional<AttributeExecuteStatus> status = event.getValue()
                    //                    .flatMap(ValueUtil::getString)
                    //                    .flatMap(AttributeExecuteStatus::fromString);
                    //
                    //                if (status.isPresent() && !status.get().isWrite()) {
                    //                    throw new
                    // AssetProcessingException(INVALID_ATTRIBUTE_EXECUTE_STATUS);
                    //                }
                    //            }

                    String interceptorName = null;
                    boolean intercepted = false;

                    for (AttributeEventInterceptor interceptor : eventInterceptors) {
                      try {
                        intercepted = interceptor.intercept(em, enrichedEvent);
                      } catch (AssetProcessingException ex) {
                        throw new AssetProcessingException(
                            ex.getReason(),
                            "Interceptor '" + interceptor + "' error=" + ex.getMessage());
                      } catch (Throwable t) {
                        throw new AssetProcessingException(
                            INTERCEPTOR_FAILURE,
                            "Interceptor '"
                                + interceptor
                                + "' uncaught exception error="
                                + t.getMessage(),
                            t);
                      }
                      if (intercepted) {
                        interceptorName = interceptor.getName();
                        break;
                      }
                    }

                    Event eventToPublish = null;
                    if (intercepted) {
                      LOG.log(
                          System.Logger.Level.TRACE,
                          "Event intercepted: interceptor="
                              + interceptorName
                              + ", ref="
                              + enrichedEvent.getRef()
                              + ", source="
                              + enrichedEvent.getSource());
                    } else {
                      if (enrichedEvent.isOutdated()) {
                        LOG.log(
                            System.Logger.Level.INFO,
                            () ->
                                "Event is older than current attribute value so marking as outdated: ref="
                                    + enrichedEvent.getRef()
                                    + ", event="
                                    + Instant.ofEpochMilli(enrichedEvent.getTimestamp())
                                    + ", previous="
                                    + Instant.ofEpochMilli(enrichedEvent.getOldValueTimestamp()));
                        // Generate an event for this so internal subscribers can act on it if
                        // needed
                        eventToPublish = new OutdatedAttributeEvent(enrichedEvent);
                      } else {
                        if (assetStorageService.updateAttributeValue(em, enrichedEvent)) {
                          eventToPublish = enrichedEvent;
                        } else {
                          throw new AssetProcessingException(
                              STATE_STORAGE_FAILED, "database update failed, no rows updated");
                        }
                      }
                    }

                    if (LOG.isLoggable(System.Logger.Level.DEBUG)) {
                      long processingMillis = System.currentTimeMillis() - startMillis;
                      LOG.log(
                          System.Logger.Level.DEBUG,
                          "<<< Attribute event processed in "
                              + processingMillis
                              + "ms: processor="
                              + Thread.currentThread().getName()
                              + ", event="
                              + enrichedEvent);
                    }
                    return eventToPublish;
                  });
          if (result != null) {
            clientEventService.publishEvent(result);
          }
          return result != null;
        });
  }

  @Override
  public String toString() {
    return getClass().getSimpleName() + "{" + '}';
  }
}
