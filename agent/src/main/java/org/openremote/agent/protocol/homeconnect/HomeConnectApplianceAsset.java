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
package org.openremote.agent.protocol.homeconnect;

import static org.openremote.model.Constants.UNITS_PERCENTAGE;
import static org.openremote.model.Constants.UNITS_SECOND;

import java.util.Optional;
import org.openremote.model.asset.Asset;
import org.openremote.model.attribute.MetaItem;
import org.openremote.model.util.TsIgnoreTypeParams;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.MetaItemType;
import org.openremote.model.value.ValueConstraint;
import org.openremote.model.value.ValueType;

/**
 * Base type for Home Connect appliances. Each appliance type has its own subclass; attribute
 * descriptors follow the naming rule in {@link HomeConnectKeys#getAttributeName}, so the protocol
 * can match them to Home Connect keys without a mapping table. Keys without a descriptor become
 * dynamic attributes.
 */
@SuppressWarnings("unchecked")
@TsIgnoreTypeParams
public abstract class HomeConnectApplianceAsset<T extends HomeConnectApplianceAsset<T>>
    extends Asset<T> {

  // Identity, from GET /api/homeappliances
  public static final AttributeDescriptor<String> HA_ID = readOnlyText("haId");
  public static final AttributeDescriptor<String> BRAND = readOnlyText("brand");
  public static final AttributeDescriptor<String> VIB = readOnlyText("vib");
  public static final AttributeDescriptor<String> E_NUMBER = readOnlyText("enumber");
  public static final AttributeDescriptor<Boolean> CONNECTED =
      new AttributeDescriptor<>(
          "connected", ValueType.BOOLEAN, new MetaItem<>(MetaItemType.READ_ONLY));

  // BSH.Common.Status.*
  public static final AttributeDescriptor<String> OPERATION_STATE =
      readOnlyText("operationState").withOptional(true);
  public static final AttributeDescriptor<String> DOOR_STATE =
      readOnlyText("doorState").withOptional(true);
  public static final AttributeDescriptor<Boolean> REMOTE_CONTROL_ACTIVE =
      readOnlyBoolean("remoteControlActive");
  public static final AttributeDescriptor<Boolean> REMOTE_CONTROL_START_ALLOWED =
      readOnlyBoolean("remoteControlStartAllowed");
  public static final AttributeDescriptor<Boolean> LOCAL_CONTROL_ACTIVE =
      readOnlyBoolean("localControlActive");

  // BSH.Common.Setting.PowerState
  public static final AttributeDescriptor<String> POWER_STATE =
      new AttributeDescriptor<>("powerState", ValueType.TEXT)
          .withConstraints(new ValueConstraint.AllowedValues("On", "Off", "Standby"))
          .withOptional(true);

  // BSH.Common.Root.*; full program keys, e.g. Dishcare.Dishwasher.Program.Eco50
  public static final AttributeDescriptor<String> ACTIVE_PROGRAM =
      new AttributeDescriptor<>("activeProgram", ValueType.TEXT).withOptional(true);
  public static final AttributeDescriptor<String> SELECTED_PROGRAM =
      new AttributeDescriptor<>("selectedProgram", ValueType.TEXT).withOptional(true);

  // BSH.Common.Option.*
  public static final AttributeDescriptor<Integer> REMAINING_PROGRAM_TIME =
      readOnlyInteger("remainingProgramTime").withUnits(UNITS_SECOND);
  public static final AttributeDescriptor<Integer> ELAPSED_PROGRAM_TIME =
      readOnlyInteger("elapsedProgramTime").withUnits(UNITS_SECOND);
  public static final AttributeDescriptor<Integer> PROGRAM_PROGRESS =
      readOnlyInteger("programProgress").withUnits(UNITS_PERCENTAGE);

  // BSH.Common.Command.* and the stop button (DELETE programs/active)
  public static final AttributeDescriptor<Boolean> STOP_PROGRAM = button("stopProgram");
  public static final AttributeDescriptor<Boolean> PAUSE_PROGRAM = button("pauseProgram");
  public static final AttributeDescriptor<Boolean> RESUME_PROGRAM = button("resumeProgram");

  // BSH.Common.Event.*; values are Present, Off or Confirmed
  public static final AttributeDescriptor<String> PROGRAM_FINISHED =
      readOnlyText("programFinished").withOptional(true);
  public static final AttributeDescriptor<String> PROGRAM_ABORTED =
      readOnlyText("programAborted").withOptional(true);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectApplianceAsset() {}

  protected HomeConnectApplianceAsset(String name) {
    super(name);
  }

  public Optional<String> getHaId() {
    return getAttributes().getValue(HA_ID);
  }

  public T setHaId(String value) {
    getAttributes().getOrCreate(HA_ID).setValue(value);
    return (T) this;
  }

  public Optional<String> getOperationState() {
    return getAttributes().getValue(OPERATION_STATE);
  }

  public Optional<Boolean> getConnected() {
    return getAttributes().getValue(CONNECTED);
  }

  protected static AttributeDescriptor<String> readOnlyText(String name) {
    return new AttributeDescriptor<>(name, ValueType.TEXT, new MetaItem<>(MetaItemType.READ_ONLY));
  }

  protected static AttributeDescriptor<Boolean> readOnlyBoolean(String name) {
    return new AttributeDescriptor<>(
            name, ValueType.BOOLEAN, new MetaItem<>(MetaItemType.READ_ONLY))
        .withOptional(true);
  }

  protected static AttributeDescriptor<Integer> readOnlyInteger(String name) {
    return new AttributeDescriptor<>(
            name, ValueType.INTEGER, new MetaItem<>(MetaItemType.READ_ONLY))
        .withOptional(true);
  }

  protected static AttributeDescriptor<Double> readOnlyNumber(String name) {
    return new AttributeDescriptor<>(name, ValueType.NUMBER, new MetaItem<>(MetaItemType.READ_ONLY))
        .withOptional(true);
  }

  protected static AttributeDescriptor<Boolean> button(String name) {
    return new AttributeDescriptor<>(
            name, ValueType.BOOLEAN, new MetaItem<>(MetaItemType.MOMENTARY))
        .withOptional(true);
  }
}
