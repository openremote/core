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
package org.openremote.container.util

import io.opentelemetry.api.trace.Span
import io.opentelemetry.api.trace.SpanContext
import io.opentelemetry.api.trace.TraceFlags
import io.opentelemetry.api.trace.TraceState
import spock.lang.Specification

import java.util.logging.Level
import java.util.logging.LogRecord

class LogFormatterTest extends Specification {

  def "log correlation follows the current span for #formatter.class.simpleName with #flags"() {
    given:
    def traceId = "0123456789abcdef0123456789abcdef"
    def spanId = "0123456789abcdef"
    def span = Span.wrap(SpanContext.create(traceId, spanId, flags, TraceState.getDefault()))
    def record = new LogRecord(Level.WARNING, "Failed to read {0}")
    record.loggerName = "org.openremote.test"
    record.parameters = ["sensor"] as Object[]
    record.thrown = new IllegalStateException("offline")
    def original = formatter.format(record)
    def suffix = " trace_id=${traceId} span_id=${spanId}"

    when:
    def correlated = span.makeCurrent().withCloseable { formatter.format(record) }

    then:
    original.contains(" : Failed to read sensor\njava.lang.IllegalStateException: offline")
    correlated == original.replace("Failed to read sensor\n", "Failed to read sensor${suffix}\n")
    formatter.format(record) == original

    where:
    formatter                | flags
    new LogFormatter()       | TraceFlags.sampled
    new LogFormatter()       | TraceFlags.default
    new NoTimeLogFormatter() | TraceFlags.sampled
    new NoTimeLogFormatter() | TraceFlags.default
  }
}
