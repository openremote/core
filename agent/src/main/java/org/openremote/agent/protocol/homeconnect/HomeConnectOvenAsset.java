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
import static org.openremote.model.Constants.UNITS_SECOND;

import jakarta.persistence.Entity;
import org.openremote.model.asset.AssetDescriptor;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;

/** Home Connect oven (type Oven). */
@Entity
public class HomeConnectOvenAsset extends HomeConnectApplianceAsset<HomeConnectOvenAsset> {

  // Cooking.Oven.Status.CurrentCavityTemperature
  public static final AttributeDescriptor<Double> CURRENT_CAVITY_TEMPERATURE =
      readOnlyNumber("currentCavityTemperature").withUnits(UNITS_CELSIUS);

  // Cooking.Oven.Option.SetpointTemperature and BSH.Common.Option.Duration
  public static final AttributeDescriptor<Double> SETPOINT_TEMPERATURE =
      readOnlyNumber("setpointTemperature").withUnits(UNITS_CELSIUS);
  public static final AttributeDescriptor<Integer> DURATION =
      readOnlyInteger("duration").withUnits(UNITS_SECOND);

  // Cooking.Oven.Setting.SabbathMode
  public static final AttributeDescriptor<Boolean> SABBATH_MODE =
      new AttributeDescriptor<>("sabbathMode", ValueType.BOOLEAN).withOptional(true);

  public static final AssetDescriptor<HomeConnectOvenAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "toaster-oven", HomeConnectProtocol.ASSET_COLOUR, HomeConnectOvenAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectOvenAsset() {}

  public HomeConnectOvenAsset(String name) {
    super(name);
  }
}
