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
package org.openremote.model.value

import spock.lang.Specification

import java.time.Instant

class ValueTypeTest extends Specification {

  def "host #host is valid: #expected"() {
    expect:
    evaluate(ValueType.HOSTNAME_OR_IP_ADDRESS, host) == expected
    evaluate(ValueType.HTTP_URL, "https://$host:8443/path" as String) == expected
    evaluate(ValueType.WS_URL, "wss://$host:8443/path" as String) == expected

    where:
    host || expected
    "localhost" || true
    "my-broker" || true
    "123" || true
    "my.amazing.X0947D354.broker.io" || true
    "my.amazing.0947D354.broker.io" || true
    "my.123.broker.io" || true
    "1.2.3.4" || true
    "1.2.3.256" || false
    "my.broker.0947" || false
    "my..broker.io" || false
    "my.-broker.io" || false
    "my.broker-.io" || false
    "my_broker.io" || false
  }

  private static boolean evaluate(ValueDescriptor<String> descriptor, String value) {
    descriptor.constraints.every { it.evaluate(value, Instant.EPOCH) }
  }
}
