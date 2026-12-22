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
package org.openremote.manager.gateway

import org.openremote.agent.protocol.http.HTTPAgentLink
import org.openremote.agent.protocol.websocket.WebsocketIOClient
import org.openremote.container.timer.TimerService
import org.openremote.manager.agent.AgentService
import org.openremote.manager.asset.AssetProcessingService
import org.openremote.model.asset.impl.ThingAsset
import org.openremote.model.attribute.Attribute
import org.openremote.model.attribute.AttributeEvent
import org.openremote.model.attribute.MetaItem
import org.openremote.model.event.shared.SharedEvent
import org.openremote.model.gateway.GatewayAssetSyncRule
import org.openremote.model.gateway.GatewayAttributeFilter
import org.openremote.model.gateway.GatewayConnection
import org.openremote.model.util.ValueUtil
import spock.lang.Specification

import static org.openremote.model.value.MetaItemType.AGENT_LINK
import static org.openremote.model.value.ValueType.INTEGER

class GatewayPendingWriteTest extends Specification {

  private static final String ASSET_ID = "Ab23456789ABCDEFGHIJKL"
  private ThingAsset asset
  private final Attribute<Integer> attribute = new Attribute<>("level", INTEGER)
  .addOrReplaceMeta(new MetaItem<>(AGENT_LINK, new HTTPAgentLink(ASSET_ID)))
  private long now = 1000

  def setupSpec() {
    ValueUtil.initialise(null)
  }

  def setup() {
    asset = new ThingAsset("Device").setId(ASSET_ID).setRealm("edge")
  }

  def "the last pending write allows one matching agent update"() {
    given:
    def connector = connector(new GatewayAttributeFilter().setDuration("PT1M"))
    def filter = connector.getOutboundAttributeEventFilter()
    assert filter.apply(update(0)) != null

    when:
    write(connector, 1)
    write(connector, 2)

    then:
    filter.apply(update(1)) == null
    filter.apply(update(2, "RuleEngine")) == null
    filter.apply(update(2, AgentService.simpleName, now - 1)) == null
    filter.apply(update(3)) == null
    filter.apply(update(2)) != null
    filter.apply(update(2)) == null
  }

  def "a matching update in an open duration window starts the interval"() {
    given:
    def connector = connector(new GatewayAttributeFilter().setDuration("PT1M"))
    def filter = connector.getOutboundAttributeEventFilter()
    write(connector, 1)

    expect:
    filter.apply(update(1)) != null

    when:
    now++

    then:
    filter.apply(update(2)) == null
  }

  def "a pending write expires after five seconds"() {
    given:
    def connector = connector(new GatewayAttributeFilter().setDuration("PT1M"))
    def filter = connector.getOutboundAttributeEventFilter()
    assert filter.apply(update(0)) != null
    write(connector, 1)

    when:
    now += elapsedMillis

    then:
    (filter.apply(update(1)) != null) == allowed

    where:
    elapsedMillis | allowed
    4999          | true
    5000          | false
  }

  def "a newer write replaces an older pending write and starts its own bypass window"() {
    given:
    def connector = connector(new GatewayAttributeFilter().setDuration("PT1M"))
    def filter = connector.getOutboundAttributeEventFilter()
    assert filter.apply(update(0)) != null
    write(connector, 1)
    now += 3000
    write(connector, 2)

    when:
    now += 3000

    then:
    filter.apply(update(1)) == null
    filter.apply(update(2)) != null
  }

  def "a pending write bypasses every filter setting"() {
    given:
    def connector = connector(filterSettings)
    def filter = connector.getOutboundAttributeEventFilter()

    expect: "the filter blocks the update without a pending write"
    filter.apply(update(1, AgentService.simpleName, now, oldValue)) == null

    when:
    write(connector, 1)

    then: "one matching update is forwarded"
    filter.apply(update(1, AgentService.simpleName, now, oldValue)) != null
    filter.apply(update(1, AgentService.simpleName, now, oldValue)) == null

    where:
    filterSettings                                                       | oldValue
    new GatewayAttributeFilter().setSkipAlways(true)                     | 0
    new GatewayAttributeFilter().setDuration("PT1M").setSkipAlways(true) | 0
    // Writing the current value again
    new GatewayAttributeFilter().setValueChange(true)                    | 1
    // A write within the delta
    new GatewayAttributeFilter().setDelta(5d)                            | 0
  }

  def "a pending write does not bypass a sync rule exclusion"() {
    given:
    def connector = connector(new GatewayAttributeFilter().setDuration("PT1M"),
            ["*": new GatewayAssetSyncRule(excludeAttributes: ["level"])])
    def filter = connector.getOutboundAttributeEventFilter()
    write(connector, 1)

    expect:
    filter.apply(update(1)) == null
  }

  private TestConnector connector(GatewayAttributeFilter filter, Map<String, GatewayAssetSyncRule> syncRules = null) {
    def timerService = Stub(TimerService) {
      getCurrentTimeMillis() >> { now }
    }
    def connection = new GatewayConnection("edge", "localhost", null, "central", "client", "secret", false,
            filter == null ? [] : [filter], syncRules, false)
    new TestConnector(connection, timerService, Stub(AssetProcessingService))
  }

  private AttributeEvent update(int value, String source = AgentService.simpleName, long timestamp = now, Integer oldValue = null) {
    new AttributeEvent(asset, attribute, source, value, timestamp, oldValue, 0L)
  }

  private static void write(TestConnector connector, int value) {
    connector.onCentralManagerMessage(TestConnector.messageToString(
                    SharedEvent.MESSAGE_PREFIX, new AttributeEvent(ASSET_ID, "level", value)))
  }

  private static class TestConnector extends GatewayClientConnector {
    TestConnector(GatewayConnection connection, TimerService timerService, AssetProcessingService assetProcessingService) {
      super(connection, null, null, timerService, null, assetProcessingService)
    }

    @Override
    protected WebsocketIOClient<String> createClient() {
      null
    }
  }
}
