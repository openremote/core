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
package org.openremote.test.persistence

import jakarta.persistence.EntityManager
import org.hibernate.engine.spi.SharedSessionContractImplementor
import org.openremote.container.persistence.PersistenceEventInterceptor
import org.openremote.container.persistence.PersistenceService
import org.openremote.manager.asset.AssetStorageService
import org.openremote.model.PersistenceEvent
import org.openremote.model.asset.Asset
import org.openremote.model.asset.impl.ThingAsset
import org.openremote.model.attribute.Attribute
import org.openremote.model.attribute.MetaItem
import org.openremote.model.attribute.MetaMap
import org.openremote.model.dashboard.Dashboard
import org.openremote.model.dashboard.DashboardGridItem
import org.openremote.model.dashboard.DashboardScalingPreset
import org.openremote.model.dashboard.DashboardScreenPreset
import org.openremote.model.dashboard.DashboardTemplate
import org.openremote.model.dashboard.DashboardWidget
import org.openremote.model.datapoint.AssetDatapoint
import org.openremote.model.datapoint.AssetPredictedDatapoint
import org.openremote.model.gateway.GatewayAssetSyncRule
import org.openremote.model.gateway.GatewayAttributeFilter
import org.openremote.model.gateway.GatewayConnection
import org.openremote.model.notification.Notification
import org.openremote.model.notification.PushNotificationMessage
import org.openremote.model.notification.SentNotification
import org.openremote.model.provisioning.X509ProvisioningConfig
import org.openremote.model.provisioning.X509ProvisioningData
import org.openremote.model.query.AssetQuery
import org.openremote.model.rules.GlobalRuleset
import org.openremote.model.rules.Ruleset
import org.openremote.model.value.ValueType
import org.openremote.test.ManagerContainerTrait
import spock.lang.Shared
import spock.lang.Specification

import java.time.Instant

import static org.openremote.model.Constants.MASTER_REALM
import static org.openremote.model.PersistenceEvent.Cause.DELETE
import static org.openremote.model.PersistenceEvent.Cause.UPDATE

class JsonColumnChangeDetectionTest extends Specification implements ManagerContainerTrait {

  @Shared
  PersistenceService persistenceService
  @Shared
  AssetStorageService assetStorageService
  @Shared
  String datapointAssetId

  def setupSpec() {
    def container = startContainer(defaultConfig(), defaultServices())
    persistenceService = container.getService(PersistenceService.class)
    assetStorageService = container.getService(AssetStorageService.class)
    datapointAssetId = assetStorageService.merge(new ThingAsset("JSON column datapoints").setRealm(MASTER_REALM)).id
  }

  def cleanupSpec() {
    if (datapointAssetId != null) {
      assetStorageService.delete([datapointAssetId])
    }
  }

  def "A #name is not written back when it is read or saved unchanged"() {
    given: "a stored #name whose JSON column holds an array inside an untyped value"
    def stored = entity.create.call()
    def type = stored.getClass()
    def id = identifierOf(stored)

    when: "it is read in a transaction"
    def (read, readEvents) = persistenceService.doReturningTransaction { EntityManager em ->
      def found = em.find(type, id)
      [found, flushedEventCauses(em)]
    }

    then: "the read does not write it"
    read != null
    readEvents.isEmpty()
    versionOf(read) == versionOf(stored)

    when: "the copy that was read is saved unchanged"
    def (saved, saveEvents) = persistenceService.doReturningTransaction { EntityManager em ->
      def merged = em.merge(read)
      [merged, flushedEventCauses(em)]
    }

    then: "the save does not write it"
    saveEvents.isEmpty()
    versionOf(saved) == versionOf(read)

    cleanup: "the #name is removed"
    remove(stored)

    where:
    entity << jsonEntities()
    name = entity.name
  }

  def "Deleting a #name records only the deletion"() {
    given: "a stored #name whose JSON column holds an array inside an untyped value"
    def stored = entity.create.call()
    def type = stored.getClass()
    def id = identifierOf(stored)

    when: "it is loaded and deleted in one transaction"
    def deleteEvents = persistenceService.doReturningTransaction { EntityManager em ->
      em.remove(em.find(type, id))
      flushedEventCauses(em)
    }

    then: "its JSON column does not make it look changed, so no update is recorded alongside the deletion"
    deleteEvents == [DELETE]

    cleanup: "the #name is removed"
    remove(stored)

    where: "assets are left out, as they are deleted through the asset storage service"
    entity << jsonEntities().findAll { it.name != "asset" }
    name = entity.name
  }

  def "A change to an array in the JSON column of a #name is written"() {
    given: "a stored #name whose JSON column holds an array inside an untyped value"
    def stored = entity.create.call()
    def type = stored.getClass()
    def id = identifierOf(stored)

    when: "an element of the array is changed and saved"
    entity.change.call(stored)
    def (saved, changeEvents) = persistenceService.doReturningTransaction { EntityManager em ->
      def merged = em.merge(stored)
      [merged, flushedEvents(em)]
    }
    def reread = persistenceService.doReturningTransaction { EntityManager em -> em.find(type, id) }

    then: "the change is written, and its update lists the JSON column"
    changeEvents*.cause == [UPDATE]
    changeEvents[0].hasPropertyChanged(entity.property)
    entity.isChanged.call(reread)
    versionOf(stored) == null || versionOf(saved) == versionOf(stored) + 1

    cleanup: "the #name is removed"
    remove(stored)

    where: "datapoints are left out, as they are immutable"
    entity << jsonEntities().findAll { it.change != null }
    name = entity.name
  }

  def "A change to another property of a #name lists only that property"() {
    given: "a stored #name whose JSON column holds an array inside an untyped value"
    def stored = entity.create.call()
    def type = stored.getClass()
    def id = identifierOf(stored)

    and: "a copy of it that was read"
    def read = persistenceService.doReturningTransaction { EntityManager em -> em.find(type, id) }

    when: "another property of the copy is changed and saved"
    entity.setOther.call(read)
    def changeEvents = persistenceService.doReturningTransaction { EntityManager em ->
      em.merge(read)
      flushedEvents(em)
    }

    then: "its update lists that property and not the JSON column"
    changeEvents*.cause == [UPDATE]
    changeEvents[0].propertyNames == [entity.other]

    cleanup: "the #name is removed"
    remove(stored)

    where: "datapoints are left out, as they are immutable"
    entity << jsonEntities().findAll { it.setOther != null }
    name = entity.name
  }

  def "A read-only transaction does not save changes to the entities it loads"() {
    given: "a stored sent notification"
    def stored = save(sentNotification())

    when: "it is changed inside a read-only transaction"
    persistenceService.doReadOnlyTransaction { EntityManager em ->
      em.find(SentNotification.class, stored.id).setName("Changed")
    }
    def reread = persistenceService.doReturningTransaction { EntityManager em ->
      em.find(SentNotification.class, stored.id)
    }

    then: "the change is not saved"
    reread.name == "JSON columns"

    cleanup: "the sent notification is removed"
    remove(stored)
  }

  /**
   * The entities with a JSON column and its property, how to store one, how to change an array in
   * its JSON, and how to change another property
   */
  protected List<Map<String, Object>> jsonEntities() {
    [
      [
        name     : "asset",
        property : "attributes",
        create   : { createAsset() },
        change   : {
          it.getAttribute("json").get().setValue([list: ["a", "c"]], Instant.now().toEpochMilli())
        },
        isChanged: { it.getAttribute("json").get().value.get().list[1] == "c" },
        other    : "name",
        setOther : { it.setName("Changed") }
      ],
      [
        name     : "dashboard",
        property : "template",
        create   : { save(dashboard()) },
        change   : { it.template.widgets[0].widgetConfig.attributeRefs[1] = "c" },
        isChanged: { it.template.widgets[0].widgetConfig.attributeRefs[1] == "c" },
        other    : "displayName",
        setOther : { it.setDisplayName("Changed") }
      ],
      [
        name     : "sent notification",
        property : "message",
        create   : { save(sentNotification()) },
        change   : { it.message.data.list[1] = "c" },
        isChanged: { it.message.data.list[1] == "c" },
        other    : "name",
        setOther : { it.setName("Changed") }
      ],
      [
        name     : "gateway connection",
        property : "assetSyncRules",
        create   : { save(gatewayConnection()) },
        change   : {
          it.assetSyncRules["*"].addAttributeMeta["*"].get("custom").get().value.get()[1] = "c"
        },
        isChanged: {
          it.assetSyncRules["*"].addAttributeMeta["*"].get("custom").get().value.get()[1] == "c"
        },
        other    : "host",
        setOther : { it.setHost("127.0.0.1") }
      ],
      [
        name     : "X.509 provisioning config",
        property : "data",
        create   : { save(provisioningConfig()) },
        change   : { it.data.setCACertPEM("changed") },
        isChanged: { it.data.CACertPEM == "changed" },
        other    : "name",
        setOther : { it.setName("Changed") }
      ],
      [
        name     : "ruleset",
        property : "meta",
        create   : { save(ruleset()) },
        change   : { it.meta.custom[1] = "c" },
        isChanged: { it.meta.custom[1] == "c" },
        other    : "name",
        setOther : { it.setName("Changed") }
      ],
      [
        name  : "asset datapoint",
        create: {
          save(new AssetDatapoint(datapointAssetId, "json", [list: ["a", "b"]], Instant.now().toEpochMilli()))
        }
      ],
      [
        name  : "asset predicted datapoint",
        create: {
          save(new AssetPredictedDatapoint(datapointAssetId, "json", [list: ["a", "b"]], Instant.now().toEpochMilli()))
        }
      ]
    ]
  }

  /**
   * Flushes the entity manager and returns a copy of the persistence events its session recorded,
   * as they are cleared when the transaction completes
   */
  protected static List<PersistenceEvent<?>> flushedEvents(EntityManager em) {
    em.flush()
    def interceptor = em.unwrap(SharedSessionContractImplementor.class).interceptor as PersistenceEventInterceptor
    new ArrayList<>(interceptor.persistenceEvents)
  }

  /** Flushes the entity manager and returns the causes of the persistence events its session recorded */
  protected static List<PersistenceEvent.Cause> flushedEventCauses(EntityManager em) {
    flushedEvents(em).collect { it.cause }
  }

  protected Object identifierOf(Object entity) {
    persistenceService.entityManagerFactory.persistenceUnitUtil.getIdentifier(entity)
  }

  protected <T> T save(T entity) {
    persistenceService.doReturningTransaction { EntityManager em -> em.merge(entity) }
  }

  protected void remove(Object stored) {
    if (stored == null) {
      return
    }
    if (stored instanceof Asset) {
      assetStorageService.delete([stored.id])
      return
    }
    def id = identifierOf(stored)
    persistenceService.doTransaction { EntityManager em ->
      def found = em.find(stored.getClass(), id)
      if (found != null) {
        em.remove(found)
      }
    }
  }

  protected static Long versionOf(Object entity) {
    entity.metaClass.hasProperty(entity, "version") ? entity.version as Long : null
  }

  protected Asset<?> createAsset() {
    assetStorageService.merge(new ThingAsset("JSON columns").setRealm(MASTER_REALM).addOrReplaceAttributes(
                    new Attribute<>("json", ValueType.JSON, [list: ["a", "b"]])
            ))
  }

  protected static Dashboard dashboard() {
    def screenPresets = [new DashboardScreenPreset("preset", DashboardScalingPreset.KEEP_LAYOUT)] as DashboardScreenPreset[]
    def widget = new DashboardWidget()
            .setDisplayName("Widget")
            .setWidgetTypeId("linechart")
            .setGridItem(new DashboardGridItem().setX(0).setY(0).setW(1).setH(1))
            .setWidgetConfig([attributeRefs: ["a", "b"]])
    new Dashboard(MASTER_REALM, "JSON columns", screenPresets, "owner")
            .setTemplate(new DashboardTemplate(screenPresets).setWidgets([widget] as DashboardWidget[]))
  }

  protected static SentNotification sentNotification() {
    new SentNotification()
            .setName("JSON columns")
            .setType(PushNotificationMessage.TYPE)
            .setSource(Notification.Source.INTERNAL)
            .setTarget(Notification.TargetType.REALM)
            .setTargetId(MASTER_REALM)
            .setRealm(MASTER_REALM)
            .setSentOn(Instant.now())
            .setMessage(new PushNotificationMessage().setTitle("JSON columns").setData([list: ["a", "b"]]))
  }

  protected static GatewayConnection gatewayConnection() {
    def syncRule = new GatewayAssetSyncRule()
            .setExcludeAttributes(["notes"])
            .setAddAttributeMeta(["*": new MetaMap([new MetaItem<>("custom", ValueType.JSON, ["a", "b"])])])
    new GatewayConnection(
            MASTER_REALM,
            "localhost",
            8080,
            MASTER_REALM,
            "client",
            UUID.randomUUID().toString(),
            false,
            [
              new GatewayAttributeFilter().setMatcher(new AssetQuery().names("a")).setDuration("PT1M")
            ],
            ["*": syncRule],
            true)
  }

  protected static X509ProvisioningConfig provisioningConfig() {
    new X509ProvisioningConfig("JSON columns", new X509ProvisioningData().setCACertPEM("pem"))
            .setRealm(MASTER_REALM)
  }

  protected static Ruleset ruleset() {
    new GlobalRuleset("JSON columns", Ruleset.Lang.GROOVY, "")
            .setEnabled(false)
            .setMeta([custom: ["a", "b"]])
  }
}
