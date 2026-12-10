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
package org.openremote.test.syslog

import jakarta.ws.rs.BadRequestException
import jakarta.ws.rs.ForbiddenException
import org.openremote.manager.event.ClientEventService
import org.openremote.manager.security.ManagerIdentityService
import org.openremote.manager.setup.SetupService
import org.openremote.manager.syslog.LogLevelService
import org.openremote.model.attribute.AttributeEvent
import org.openremote.model.security.ClientRole
import org.openremote.model.syslog.LogLevel
import org.openremote.model.syslog.LogLevelOverride
import org.openremote.model.syslog.LogLevelResource
import org.openremote.setup.integration.KeycloakTestSetup
import org.openremote.test.ManagerContainerTrait
import spock.lang.Specification
import spock.util.concurrent.PollingConditions

import java.util.logging.ConsoleHandler
import java.util.logging.Level
import java.util.logging.Logger

import static org.openremote.manager.security.ManagerIdentityProvider.OR_ADMIN_PASSWORD
import static org.openremote.manager.security.ManagerIdentityProvider.OR_ADMIN_PASSWORD_DEFAULT
import static org.openremote.model.Constants.*
import static org.openremote.model.util.MapAccess.getString

class LogLevelResourceTest extends Specification implements ManagerContainerTrait {

  static final String RULES_LOGGER = "org.openremote.manager.rules"
  static final String UNCONFIGURED_LOGGER = "org.openremote.test.syslog.unconfigured"
  static final String OUTPUT_LOGGER = "org.openremote.test.syslog.output"
  static final String OTHER_LOGGER = "org.openremote.test.syslog.other"

  def "Super user can set, replace and end a log level override"() {
    given: "the container is started and the console handler starts at INFO like in production"
    def container = startContainer(defaultConfig(), defaultServices())
    def logLevelService = container.getService(LogLevelService.class)
    def token = authenticate(container, MASTER_REALM, KEYCLOAK_CLIENT_ID, MASTER_REALM_ADMIN_USER,
            getString(container.getConfig(), OR_ADMIN_PASSWORD, OR_ADMIN_PASSWORD_DEFAULT))
    def resource = getClientApiTarget(serverUri(serverPort), MASTER_REALM, token).proxy(LogLevelResource.class)
    def rootLogger = Logger.getLogger("")
    def rulesLogger = Logger.getLogger(RULES_LOGGER)
    def unconfiguredLogger = Logger.getLogger(UNCONFIGURED_LOGGER)
    def consoleHandler = rootLogger.handlers.find { it instanceof ConsoleHandler }
    def consoleLevel = consoleHandler.level
    consoleHandler.level = Level.INFO
    def rootLevel = rootLogger.level
    def rulesLevel = rulesLogger.level

    expect: "no override is active"
    resource.getOverride(null) == null

    when: "an override for the root and the rules logger is set"
    def endTime = getInstantTimeOf(container).plusSeconds(3600)
    resource.setOverride(null, new LogLevelOverride([("")          : LogLevel.FINE,
      (RULES_LOGGER): LogLevel.FINEST], endTime))

    then: "the loggers and the console handler use the override levels"
    rootLogger.level == Level.FINE
    rulesLogger.level == Level.FINEST
    consoleHandler.level == Level.FINEST

    and: "the override can be read back"
    def active = resource.getOverride(null)
    active.levels == [("")          : LogLevel.FINE,
      (RULES_LOGGER): LogLevel.FINEST]
    active.endTime == endTime

    when: "the override is replaced by one for a logger without a configured level"
    resource.setOverride(null, new LogLevelOverride([(UNCONFIGURED_LOGGER): LogLevel.FINER], endTime))

    then: "the previous entries are restored and only the new entry applies"
    rootLogger.level == rootLevel
    rulesLogger.level == rulesLevel
    unconfiguredLogger.level == Level.FINER
    consoleHandler.level == Level.FINER

    when: "the override is ended early"
    resource.endOverride(null)

    then: "all levels are restored, including the inherited (null) level"
    unconfiguredLogger.level == null
    rootLogger.level == rootLevel
    rulesLogger.level == rulesLevel
    consoleHandler.level == Level.INFO
    resource.getOverride(null) == null

    cleanup:
    logLevelService?.endOverride("test")
    consoleHandler?.level = consoleLevel
  }

  def "Log level override reverts at the end time"() {
    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def logLevelService = container.getService(LogLevelService.class)
    def rulesLogger = Logger.getLogger(RULES_LOGGER)
    def rulesLevel = rulesLogger.level
    def conditions = new PollingConditions(timeout: 10, delay: 0.2)

    when: "an override is set that ends in two seconds"
    logLevelService.setOverride(new LogLevelOverride([(RULES_LOGGER): LogLevel.FINEST],
    getInstantTimeOf(container).plusSeconds(2)), "test")

    then: "the override is applied"
    rulesLogger.level == Level.FINEST

    and: "it reverts after the end time"
    conditions.eventually {
      assert logLevelService.getOverride() == null
      assert rulesLogger.level == rulesLevel
    }

    cleanup:
    logLevelService?.endOverride("test")
  }

  def "Log level override requests are validated"() {
    given: "the container is started and the super user is authenticated"
    def container = startContainer(defaultConfig(), defaultServices())
    def token = authenticate(container, MASTER_REALM, KEYCLOAK_CLIENT_ID, MASTER_REALM_ADMIN_USER,
            getString(container.getConfig(), OR_ADMIN_PASSWORD, OR_ADMIN_PASSWORD_DEFAULT))
    def resource = getClientApiTarget(serverUri(serverPort), MASTER_REALM, token).proxy(LogLevelResource.class)
    def now = getInstantTimeOf(container)

    when: "the end time is missing"
    resource.setOverride(null, new LogLevelOverride([(RULES_LOGGER): LogLevel.FINE], null))

    then:
    thrown(BadRequestException)

    when: "the end time is in the past"
    resource.setOverride(null, new LogLevelOverride([(RULES_LOGGER): LogLevel.FINE], now.minusSeconds(60)))

    then:
    thrown(BadRequestException)

    when: "no levels are given"
    resource.setOverride(null, new LogLevelOverride([:], now.plusSeconds(60)))

    then:
    thrown(BadRequestException)

    and: "no override is active"
    resource.getOverride(null) == null
  }

  def "Super user reads the log output of the override's loggers"() {
    given: "the container is started and the super user is authenticated"
    def container = startContainer(defaultConfig(), defaultServices())
    def logLevelService = container.getService(LogLevelService.class)
    def token = authenticate(container, MASTER_REALM, KEYCLOAK_CLIENT_ID, MASTER_REALM_ADMIN_USER,
            getString(container.getConfig(), OR_ADMIN_PASSWORD, OR_ADMIN_PASSWORD_DEFAULT))
    def resource = getClientApiTarget(serverUri(serverPort), MASTER_REALM, token).proxy(LogLevelResource.class)
    def outputLogger = Logger.getLogger(OUTPUT_LOGGER)
    def otherLogger = Logger.getLogger(OTHER_LOGGER)

    expect: "no output without an override"
    !resource.getOutput(null, null, null).records

    when: "an override is set and both loggers write"
    resource.setOverride(null, new LogLevelOverride([(OUTPUT_LOGGER): LogLevel.FINE],
    getInstantTimeOf(container).plusSeconds(3600)))
    outputLogger.fine("First output record")
    otherLogger.info("Other logger record")
    outputLogger.fine("Second output record")
    def output = resource.getOutput(null, 0, 50)

    then: "only the records of the overridden logger are returned, oldest first"
    output.records*.message == ["First output record", "Second output record"]
    output.records*.logger == [OUTPUT_LOGGER, OUTPUT_LOGGER]
    output.records*.level == ["FINE", "FINE"]
    !output.dropped

    when: "the client asks for records after the last one it has"
    outputLogger.fine("Third output record")
    def newer = resource.getOutput(null, output.records.last().sequence, 50)

    then: "only the newer record is returned"
    newer.records*.message == ["Third output record"]

    when: "the limit is out of range"
    resource.getOutput(null, 0, 201)

    then:
    thrown(BadRequestException)

    when: "the override ends"
    resource.endOverride(null)

    then: "the records are cleared"
    !resource.getOutput(null, 0, 50).records

    cleanup:
    logLevelService?.endOverride("test")
  }

  def "Client event service output at FINEST does not feed itself"() {
    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def logLevelService = container.getService(LogLevelService.class)
    def clientEventService = container.getService(ClientEventService.class)
    def conditions = new PollingConditions(timeout: 10, delay: 1)

    when: "the client event service is overridden to FINEST and publishes an event"
    logLevelService.setOverride(new LogLevelOverride([(ClientEventService.class.name): LogLevel.FINEST],
    getInstantTimeOf(container).plusSeconds(3600)), "test")
    clientEventService.publishEvent(new AttributeEvent("logOutputTest", "value", 1))

    then: "its record is captured"
    conditions.eventually {
      assert logLevelService.getOutput(0, 200).records.any { it.message.contains("logOutputTest") }
    }

    and: "reading the output does not keep producing records"
    conditions.eventually {
      def before = logLevelService.getOutput(0, 200).records.size()
      Thread.sleep(1000)
      assert logLevelService.getOutput(0, 200).records.size() == before
      assert before < 200
    }

    cleanup:
    logLevelService?.endOverride("test")
  }

  def "Admin client roles alone cannot read or change log levels"() {
    given: "a master realm user has admin client roles but no superuser realm role"
    def container = startContainer(defaultConfig(), defaultServices())
    def identityProvider = container.getService(ManagerIdentityService.class).getIdentityProvider()
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def username = "log-level-test-admin"
    def user = keycloakTestSetup.createUser(MASTER_REALM, username, username, "LogLevel", "admin",
            "${username}@openremote.local", true, ClientRole.READ_ADMIN, ClientRole.WRITE_ADMIN)
    def token = authenticate(container, MASTER_REALM, KEYCLOAK_CLIENT_ID, username, username)
    def resource = getClientApiTarget(serverUri(serverPort), MASTER_REALM, token).proxy(LogLevelResource.class)

    when: "the user reads the override"
    resource.getOverride(null)

    then:
    thrown(ForbiddenException)

    when: "the user sets an override"
    resource.setOverride(null, new LogLevelOverride([(RULES_LOGGER): LogLevel.FINEST],
    getInstantTimeOf(container).plusSeconds(60)))

    then:
    thrown(ForbiddenException)
    container.getService(LogLevelService.class).getOverride() == null

    when: "the user ends the override"
    resource.endOverride(null)

    then:
    thrown(ForbiddenException)

    when: "the user reads the log output"
    resource.getOutput(null, 0, 50)

    then:
    thrown(ForbiddenException)

    cleanup:
    if (user != null) {
      identityProvider.deleteUser(MASTER_REALM, user.id)
    }
  }
}
