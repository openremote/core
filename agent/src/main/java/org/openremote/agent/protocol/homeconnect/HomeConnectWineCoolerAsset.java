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

import jakarta.persistence.Entity;
import org.openremote.model.asset.AssetDescriptor;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;

/** Home Connect wine cooler (type WineCooler). */
@Entity
public class HomeConnectWineCoolerAsset
    extends HomeConnectRefrigerationAsset<HomeConnectWineCoolerAsset> {

  // Refrigeration.Common.Setting.WineCompartment.SetpointTemperature
  public static final AttributeDescriptor<Double> WINE_COMPARTMENT_SETPOINT_TEMPERATURE =
      new AttributeDescriptor<>("wineCompartmentSetpointTemperature", ValueType.NUMBER)
          .withUnits(UNITS_CELSIUS)
          .withOptional(true);

  public static final AssetDescriptor<HomeConnectWineCoolerAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "glass-wine", HomeConnectProtocol.ASSET_COLOUR, HomeConnectWineCoolerAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectWineCoolerAsset() {}

  public HomeConnectWineCoolerAsset(String name) {
    super(name);
  }
}
