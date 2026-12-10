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

import org.openremote.manager.syslog.LogOutputBuffer
import spock.lang.Specification

import java.util.logging.Level
import java.util.logging.LogRecord
import java.util.logging.Logger

class LogOutputBufferTest extends Specification {

  static final String PREFIX = "org.openremote.test.syslog.output"

  // JUL holds loggers weakly; keep them for the duration of a test
  List<Logger> loggers = []
  Map<Logger, Level> levels = [:]

  Logger logger(String name, Level level = null) {
    def logger = Logger.getLogger(name)
    levels.put(logger, logger.level)
    logger.level = level
    loggers.add(logger)
    logger
  }

  static LogRecord record(String loggerName, String message, Level level = Level.FINE) {
    def record = new LogRecord(level, message)
    record.loggerName = loggerName
    record
  }

  def cleanup() {
    levels.each { logger, level -> logger.level = level }
  }

  def "Only records whose level is decided by an override logger are kept"() {
    given: "an overridden logger with a child that inherits and a child with its own level"
    logger("${PREFIX}.entry", Level.FINE)
    logger("${PREFIX}.entry.inherits")
    logger("${PREFIX}.entry.configured", Level.INFO)
    logger("${PREFIX}.sibling", Level.FINE)
    def buffer = new LogOutputBuffer(["${PREFIX}.entry".toString()] as Set)

    when: "each logger publishes a record"
    ["entry", "entry.inherits", "entry.configured", "sibling"].each {
      buffer.publish(record("${PREFIX}.${it}", it))
    }

    then: "only the override logger and the child without a level are kept"
    buffer.get(0, 50).records*.message == ["entry", "entry.inherits"]
  }

  def "A root entry keeps records from loggers that inherit from root only"() {
    given: "a logger tree without levels and one logger with its own level"
    logger("test.logoutput.inherits")
    logger("test.logoutput.configured", Level.FINE)
    def buffer = new LogOutputBuffer(["" as String] as Set)

    when:
    buffer.publish(record("test.logoutput.inherits", "inherits"))
    buffer.publish(record("test.logoutput.configured", "configured"))

    then:
    buffer.get(0, 50).records*.message == ["inherits"]
  }

  def "Records keep their details and the stack trace"() {
    given:
    logger("${PREFIX}.details", Level.FINEST)
    def buffer = new LogOutputBuffer(["${PREFIX}.details".toString()] as Set)
    def record = record("${PREFIX}.details", "Value {0}", Level.FINEST)
    record.parameters = [42] as Object[]
    record.thrown = new IllegalStateException("Broken")

    when:
    buffer.publish(record)
    def captured = buffer.get(0, 50).records[0]

    then:
    captured.level == "FINEST"
    captured.logger == "${PREFIX}.details"
    captured.timestamp == record.millis
    captured.thread == Thread.currentThread().name
    captured.message.startsWith("Value 42\njava.lang.IllegalStateException: Broken")
  }

  def "The buffer keeps the newest records and reports dropped ones"() {
    given:
    logger("${PREFIX}.busy", Level.FINE)
    def buffer = new LogOutputBuffer(["${PREFIX}.busy".toString()] as Set)

    when: "more records are published than the buffer holds"
    (1..LogOutputBuffer.MAX_RECORDS + 1000).each {
      buffer.publish(record("${PREFIX}.busy", "record $it"))
    }
    def all = buffer.get(0, Integer.MAX_VALUE)

    then: "the oldest records were dropped"
    all.records.size() == LogOutputBuffer.MAX_RECORDS
    all.records.first().message == "record 1001"
    all.records.last().message == "record ${LogOutputBuffer.MAX_RECORDS + 1000}"
    all.dropped

    when: "a client asks for the newest records only"
    def newest = buffer.get(0, 200)

    then: "it gets the newest ones, oldest first, and learns that some were skipped"
    newest.records.size() == 200
    newest.records.last().sequence == all.records.last().sequence
    newest.records*.sequence == newest.records*.sequence.sort()
    newest.dropped

    when: "a client that is up to date asks again"
    def upToDate = buffer.get(all.records.last().sequence, 50)

    then:
    upToDate.records.isEmpty()
    !upToDate.dropped

    when: "a client that is a few records behind asks"
    def behind = buffer.get(all.records[-4].sequence, 50)

    then:
    behind.records*.message == all.records[-3..-1]*.message
    !behind.dropped
  }
}
