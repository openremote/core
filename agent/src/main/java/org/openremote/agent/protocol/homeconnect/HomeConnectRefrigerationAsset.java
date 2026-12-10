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

import static org.openremote.model.Constants.UNITS_CELSIUS;

import org.openremote.model.util.TsIgnoreTypeParams;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;

/**
 * Keys shared by refrigerators, freezers, fridge freezers and wine coolers (Refrigeration.Common.*
 * and Refrigeration.FridgeFreezer.*).
 */
@TsIgnoreTypeParams
public abstract class HomeConnectRefrigerationAsset<T extends HomeConnectRefrigerationAsset<T>>
    extends HomeConnectApplianceAsset<T> {

  public static final AttributeDescriptor<Double> SETPOINT_TEMPERATURE_REFRIGERATOR =
      setpoint("setpointTemperatureRefrigerator");
  public static final AttributeDescriptor<Double> SETPOINT_TEMPERATURE_FREEZER =
      setpoint("setpointTemperatureFreezer");
  public static final AttributeDescriptor<Boolean> SUPER_MODE_REFRIGERATOR =
      setting("superModeRefrigerator");
  public static final AttributeDescriptor<Boolean> SUPER_MODE_FREEZER = setting("superModeFreezer");
  public static final AttributeDescriptor<Boolean> ECO_MODE = setting("ecoMode");
  public static final AttributeDescriptor<Boolean> VACATION_MODE = setting("vacationMode");
  public static final AttributeDescriptor<Boolean> FRESH_MODE = setting("freshMode");
  public static final AttributeDescriptor<Boolean> SABBATH_MODE = setting("sabbathMode");

  // Refrigeration.Common.Status.Door.*; values are Open or Closed
  public static final AttributeDescriptor<String> DOOR_REFRIGERATOR =
      readOnlyText("doorRefrigerator").withOptional(true);
  public static final AttributeDescriptor<String> DOOR_FREEZER =
      readOnlyText("doorFreezer").withOptional(true);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectRefrigerationAsset() {}

  protected HomeConnectRefrigerationAsset(String name) {
    super(name);
  }

  private static AttributeDescriptor<Double> setpoint(String name) {
    return new AttributeDescriptor<>(name, ValueType.NUMBER)
        .withUnits(UNITS_CELSIUS)
        .withOptional(true);
  }

  private static AttributeDescriptor<Boolean> setting(String name) {
    return new AttributeDescriptor<>(name, ValueType.BOOLEAN).withOptional(true);
  }
}
