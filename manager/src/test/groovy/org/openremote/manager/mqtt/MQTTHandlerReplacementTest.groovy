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
package org.openremote.manager.mqtt

import io.netty.buffer.ByteBuf
import org.apache.activemq.artemis.core.config.Configuration
import org.apache.activemq.artemis.core.server.embedded.EmbeddedActiveMQ
import org.apache.activemq.artemis.spi.core.protocol.RemotingConnection
import org.openremote.container.security.AuthContext
import org.openremote.model.Container
import org.openremote.model.protocol.mqtt.Topic
import org.openremote.model.util.Debouncer
import spock.lang.Specification

import java.util.logging.Logger

class MQTTHandlerReplacementTest extends Specification {

  def "only the selected handlers are initialized and started, and the same instances stop once in reverse order"() {
    given: "a built-in handler, a replacement for it and an unrelated peer"
    def events = []
    def builtIn = new BuiltInHandler(events: events)
    def replacement = new ReplacementHandler(events: events)
    def peer = new PeerHandler(events: events)
    def broker = new MQTTBrokerService()
    def container = Stub(Container)
    def configuration = Stub(Configuration)
    broker.server = Stub(EmbeddedActiveMQ)
    broker.userAssetDisconnectDebouncer = Stub(Debouncer)

    when: "the handlers are selected and taken through their lifecycle, stopping through the broker as the container does"
    broker.customHandlers = MQTTBrokerService.selectHandlers([builtIn, peer, replacement])
    broker.initHandlers(container, configuration)
    broker.startHandlers(container)
    broker.stop(container)

    then: "the replaced handler is discarded and the others run in priority order"
    broker.customHandlers == [replacement, peer]

    and: "only the selected instances receive lifecycle callbacks, stopping once in reverse order"
    events == [
      [replacement, "init"],
      [peer, "init"],
      [replacement, "start"],
      [peer, "start"],
      [peer, "stop"],
      [replacement, "stop"]
    ]
  }

  def "when a handler fails to initialize, only the handlers initialized before it stop, once and in reverse order"() {
    given: "two handlers that initialize, one that fails and one after it, and no broker yet"
    def events = []
    def first = new BuiltInHandler(events: events)
    def second = new PeerHandler(events: events)
    def failing = new FailingInitHandler(events: events)
    def last = new LastHandler(events: events)
    def broker = new MQTTBrokerService()
    def container = Stub(Container)
    broker.userAssetDisconnectDebouncer = Stub(Debouncer)
    broker.customHandlers = MQTTBrokerService.selectHandlers([last, failing, second, first])

    when: "the handlers are initialized"
    broker.initHandlers(container, Stub(Configuration))

    then: "the failure is rethrown"
    thrown(IllegalStateException)

    when: "the container rolls back by stopping the broker, which may happen more than once"
    broker.stop(container)
    broker.stop(container)

    then: "only the initialized handlers stop, once each, in reverse order"
    events == [
      [first, "init"],
      [second, "init"],
      [failing, "init"],
      [second, "stop"],
      [first, "stop"]
    ]
  }

  def "a handler that extends another without declaring it runs alongside its parent"() {
    given:
    def parent = new BuiltInHandler(events: [])
    def subclass = new BuiltInSubclassHandler(events: [])

    expect:
    MQTTBrokerService.selectHandlers([parent, subclass]) as Set == [parent, subclass] as Set
  }

  def "a handler declaring its own class is not discarded"() {
    given:
    def handler = new SelfReplacingHandler(events: [])

    expect:
    MQTTBrokerService.selectHandlers([handler]) == [handler]
  }

  def "a replacement cycle is rejected naming the participating handlers"() {
    when:
    MQTTBrokerService.selectHandlers([new CycleAHandler(events: []), new CycleBHandler(events: []), new PeerHandler(events: [])])

    then:
    IllegalStateException ex = thrown()
    ex.message.contains(CycleAHandler.name)
    ex.message.contains(CycleBHandler.name)
    !ex.message.contains(PeerHandler.name)
  }

  def "a declared replacement that is not loaded is ignored"() {
    given:
    def replacement = new ReplacementHandler(events: [])

    expect:
    MQTTBrokerService.selectHandlers([replacement]) == [replacement]
  }

  static abstract class RecordingHandler extends MQTTHandler {
    List events

    @Override
    void init(Container container, Configuration serverConfiguration) {
      events << [this, "init"]
    }

    @Override
    void start(Container container) {
      events << [this, "start"]
    }

    @Override
    void stop() {
      events << [this, "stop"]
    }

    @Override
    protected boolean topicMatches(Topic topic) {
      false
    }

    @Override
    protected Logger getLogger() {
      Logger.getLogger(getClass().name)
    }

    @Override
    boolean canSubscribe(RemotingConnection connection, AuthContext authContext, Topic topic) {
      false
    }

    @Override
    boolean canPublish(RemotingConnection connection, AuthContext authContext, Topic topic) {
      false
    }

    @Override
    void onSubscribe(RemotingConnection connection, Topic topic) {}

    @Override
    void onUnsubscribe(RemotingConnection connection, Topic topic) {}

    @Override
    Set<String> getPublishListenerTopics() {
      [] as Set
    }

    @Override
    void onPublish(RemotingConnection connection, Topic topic, ByteBuf body) {}
  }

  static class BuiltInHandler extends RecordingHandler {}

  static class BuiltInSubclassHandler extends BuiltInHandler {}

  static class ReplacementHandler extends RecordingHandler {
    @Override
    Set<Class<? extends MQTTHandler>> getReplacedHandlers() {
      [BuiltInHandler] as Set
    }
  }

  static class PeerHandler extends RecordingHandler {
    @Override
    int getPriority() {
      10
    }
  }

  static class FailingInitHandler extends RecordingHandler {
    @Override
    void init(Container container, Configuration serverConfiguration) {
      super.init(container, serverConfiguration)
      throw new IllegalStateException("init failed")
    }

    @Override
    int getPriority() {
      20
    }
  }

  static class LastHandler extends RecordingHandler {
    @Override
    int getPriority() {
      30
    }
  }

  static class SelfReplacingHandler extends RecordingHandler {
    @Override
    Set<Class<? extends MQTTHandler>> getReplacedHandlers() {
      [SelfReplacingHandler] as Set
    }
  }

  static class CycleAHandler extends RecordingHandler {
    @Override
    Set<Class<? extends MQTTHandler>> getReplacedHandlers() {
      [CycleBHandler] as Set
    }
  }

  static class CycleBHandler extends RecordingHandler {
    @Override
    Set<Class<? extends MQTTHandler>> getReplacedHandlers() {
      [CycleAHandler] as Set
    }
  }
}
