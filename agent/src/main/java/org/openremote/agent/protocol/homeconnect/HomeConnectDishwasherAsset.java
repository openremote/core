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

/** Home Connect dishwasher (type Dishwasher). */
@Entity
public class HomeConnectDishwasherAsset
    extends HomeConnectApplianceAsset<HomeConnectDishwasherAsset> {

  // Dishcare.Dishwasher.Event.*; values are Present, Off or Confirmed
  public static final AttributeDescriptor<String> SALT_NEARLY_EMPTY =
      readOnlyText("saltNearlyEmpty").withOptional(true);
  public static final AttributeDescriptor<String> RINSE_AID_NEARLY_EMPTY =
      readOnlyText("rinseAidNearlyEmpty").withOptional(true);

  public static final AssetDescriptor<HomeConnectDishwasherAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "dishwasher", HomeConnectProtocol.ASSET_COLOUR, HomeConnectDishwasherAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectDishwasherAsset() {}

  public HomeConnectDishwasherAsset(String name) {
    super(name);
  }
}
