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

/** Home Connect cook processor (type CookProcessor). */
@Entity
public class HomeConnectCookProcessorAsset
    extends HomeConnectApplianceAsset<HomeConnectCookProcessorAsset> {

  public static final AssetDescriptor<HomeConnectCookProcessorAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "blender", HomeConnectProtocol.ASSET_COLOUR, HomeConnectCookProcessorAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectCookProcessorAsset() {}

  public HomeConnectCookProcessorAsset(String name) {
    super(name);
  }
}
