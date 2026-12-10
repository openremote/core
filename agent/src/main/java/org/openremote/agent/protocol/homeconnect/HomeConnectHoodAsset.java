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

/** Home Connect cooker hood (type Hood). */
@Entity
public class HomeConnectHoodAsset extends HomeConnectApplianceAsset<HomeConnectHoodAsset> {

  // Cooking.Common.Option.Hood.*; enum values such as FanStage02
  public static final AttributeDescriptor<String> HOOD_VENTING_LEVEL =
      readOnlyText("hoodVentingLevel").withOptional(true);
  public static final AttributeDescriptor<String> HOOD_INTENSIVE_LEVEL =
      readOnlyText("hoodIntensiveLevel").withOptional(true);

  // Cooking.Common.Setting.Lighting*
  public static final AttributeDescriptor<Boolean> LIGHTING =
      new AttributeDescriptor<>("lighting", ValueType.BOOLEAN).withOptional(true);
  public static final AttributeDescriptor<Double> LIGHTING_BRIGHTNESS =
      new AttributeDescriptor<>("lightingBrightness", ValueType.NUMBER)
          .withUnits(UNITS_PERCENTAGE)
          .withOptional(true);

  public static final AssetDescriptor<HomeConnectHoodAsset> DESCRIPTOR =
      new AssetDescriptor<>("fan", HomeConnectProtocol.ASSET_COLOUR, HomeConnectHoodAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectHoodAsset() {}

  public HomeConnectHoodAsset(String name) {
    super(name);
  }
}
