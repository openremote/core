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

import jakarta.persistence.Entity;
import org.openremote.model.asset.AssetDescriptor;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;

/** Home Connect cleaning robot (type CleaningRobot). */
@Entity
public class HomeConnectCleaningRobotAsset
    extends HomeConnectApplianceAsset<HomeConnectCleaningRobotAsset> {

  // BSH.Common.Status.Battery*
  public static final AttributeDescriptor<Double> BATTERY_LEVEL =
      readOnlyNumber("batteryLevel").withUnits(UNITS_PERCENTAGE);
  public static final AttributeDescriptor<String> BATTERY_CHARGING_STATE =
      readOnlyText("batteryChargingState").withOptional(true);

  // ConsumerProducts.CleaningRobot.Status.*
  public static final AttributeDescriptor<Boolean> LOST = readOnlyBoolean("lost");
  public static final AttributeDescriptor<Boolean> LIFTED = readOnlyBoolean("lifted");
  public static final AttributeDescriptor<Boolean> DUST_BOX_INSERTED =
      readOnlyBoolean("dustBoxInserted");

  // ConsumerProducts.CleaningRobot.Setting.CurrentMap
  public static final AttributeDescriptor<String> CURRENT_MAP =
      new AttributeDescriptor<>("currentMap", ValueType.TEXT).withOptional(true);

  public static final AssetDescriptor<HomeConnectCleaningRobotAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "robot-vacuum", HomeConnectProtocol.ASSET_COLOUR, HomeConnectCleaningRobotAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectCleaningRobotAsset() {}

  public HomeConnectCleaningRobotAsset(String name) {
    super(name);
  }
}
