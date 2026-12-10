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

import jakarta.persistence.Entity;
import org.openremote.model.asset.AssetDescriptor;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueType;

/** Home Connect washing machine (type Washer). */
@Entity
public class HomeConnectWasherAsset extends HomeConnectApplianceAsset<HomeConnectWasherAsset> {

  // LaundryCare.Washer.Option.*; enum values such as GC40 or RPM1200
  public static final AttributeDescriptor<String> TEMPERATURE =
      readOnlyText("temperature").withOptional(true);
  public static final AttributeDescriptor<String> SPIN_SPEED =
      readOnlyText("spinSpeed").withOptional(true);

  // LaundryCare.Washer.Setting.IDos*BaseLevel
  public static final AttributeDescriptor<Integer> I_DOS_1_BASE_LEVEL =
      new AttributeDescriptor<>("iDos1BaseLevel", ValueType.INTEGER).withOptional(true);
  public static final AttributeDescriptor<Integer> I_DOS_2_BASE_LEVEL =
      new AttributeDescriptor<>("iDos2BaseLevel", ValueType.INTEGER).withOptional(true);

  public static final AssetDescriptor<HomeConnectWasherAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "washing-machine", HomeConnectProtocol.ASSET_COLOUR, HomeConnectWasherAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectWasherAsset() {}

  public HomeConnectWasherAsset(String name) {
    super(name);
  }
}
