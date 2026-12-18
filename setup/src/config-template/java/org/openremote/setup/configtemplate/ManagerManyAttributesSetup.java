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
package org.openremote.setup.configtemplate;

import static org.openremote.model.Constants.MASTER_REALM;
import static org.openremote.model.value.MetaItemType.*;

import java.util.ArrayList;
import java.util.List;
import org.openremote.agent.protocol.modbus.ModbusAgentLink;
import org.openremote.agent.protocol.modbus.ModbusAgentLink.ModbusDataType;
import org.openremote.agent.protocol.modbus.ModbusAgentLink.ReadMemoryArea;
import org.openremote.agent.protocol.modbus.ModbusTcpAgent;
import org.openremote.manager.setup.ManagerSetup;
import org.openremote.model.Container;
import org.openremote.model.attribute.Attribute;
import org.openremote.model.attribute.MetaItem;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;
import org.openremote.setup.configtemplate.model.ManyAttributesAsset;

/**
 * Seeds a configured asset with all {@value ManyAttributesAsset#REQUIRED_COUNT} required and
 * {@value ManyAttributesAsset#OPTIONAL_COUNT} optional attributes of {@link ManyAttributesAsset},
 * and a target that holds only the required ones, to try how exporting and importing a
 * configuration template scales. Every attribute links to one Modbus agent, spread over {@value
 * #UNIT_COUNT} unit ids, so the import asks for an agent shared by all of them and for unit ids
 * shared by a quarter each.
 */
public class ManagerManyAttributesSetup extends ManagerSetup {

  public static final int UNIT_COUNT = 4;

  public ManagerManyAttributesSetup(Container container) {
    super(container);
  }

  @Override
  public void onStart() throws Exception {
    super.onStart();

    // Disabled, so it never connects
    ModbusTcpAgent agent = new ModbusTcpAgent("Many attributes agent (Modbus TCP)");
    agent.setRealm(MASTER_REALM);
    agent.setDisabled(true);
    String agentId = assetStorageService.merge(agent).getId();

    List<AttributeDescriptor<?>> descriptors = new ArrayList<>(ManyAttributesAsset.REQUIRED);
    descriptors.addAll(ManyAttributesAsset.OPTIONAL);
    List<Attribute<?>> attributes = new ArrayList<>();
    for (int index = 0; index < descriptors.size(); index++) {
      AttributeDescriptor<?> descriptor = descriptors.get(index);
      attributes.add(
          new Attribute<>(descriptor)
              .addOrReplaceMeta(
                  new MetaItem<>(LABEL, label(descriptor)),
                  new MetaItem<>(STORE_DATA_POINTS, true),
                  new MetaItem<>(AGENT_LINK, link(agentId, descriptor, index))));
    }

    ManyAttributesAsset configured = new ManyAttributesAsset("Many attributes 1 (configured)");
    configured.setRealm(MASTER_REALM);
    configured.getAttributes().addOrReplace(attributes);
    assetStorageService.merge(configured);

    // Holds the required attributes only, so the import offers to add every optional one
    ManyAttributesAsset target = new ManyAttributesAsset("Many attributes 2 (import target)");
    target.setRealm(MASTER_REALM);
    assetStorageService.merge(target);
  }

  /** The label of an attribute, e.g. "Optional 001" for optional001. */
  protected static String label(AttributeDescriptor<?> descriptor) {
    String name = descriptor.getName();
    return (descriptor.isOptional() ? "Optional " : "Required ")
        + name.substring(name.length() - 3);
  }

  protected static ModbusAgentLink link(
      String agentId, AttributeDescriptor<?> descriptor, int index) {
    int unitId = 1 + index % UNIT_COUNT;
    int address = 1 + index / UNIT_COUNT;

    if (ValueType.BOOLEAN.equals(descriptor.getType())) {
      return ManagerConfigTemplateSetup.modbusLink(
          agentId, unitId, ReadMemoryArea.COIL, ModbusDataType.BOOL, address);
    }
    return ManagerConfigTemplateSetup.modbusLink(
        agentId, unitId, ReadMemoryArea.HOLDING, ModbusDataType.REAL, address);
  }
}
