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
package org.openremote.agent.protocol.modbus

import org.openremote.agent.protocol.modbus.ModbusAgentLink.ModbusDataType
import org.openremote.model.asset.agent.AgentLink
import org.openremote.model.util.ValueUtil
import spock.lang.Specification

class ModbusAgentLinkTest extends Specification {

  def setupSpec() {
    ValueUtil.initialise(null)
  }

  def "schema marks the unit id of a Modbus agent link as a template parameter"() {
    when:
    def properties = ValueUtil.getSchema(AgentLink).at("/definitions/ModbusAgentLink/properties")

    then:
    properties.at("/unitId/templateParameter").asBoolean()
  }

  def "configured register count #amount and type #type resolve to #expected registers"() {
    given:
    def link = new ModbusAgentLink("agent")
    link.registersAmount = amount
    link.readValueType = type

    expect:
    link.resolveRegisterCount() == expected
    link.registersAmount == amount

    where:
    amount | type                 || expected
    null   | ModbusDataType.INT   || 1
    null   | ModbusDataType.REAL  || 2
    null   | ModbusDataType.LREAL || 4
    0      | ModbusDataType.DINT  || 2
    -1     | ModbusDataType.LINT  || 4
    1      | ModbusDataType.DINT  || 1
    4      | null                 || 4
    null   | null                 || 1
  }
}
