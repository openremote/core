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

/** Home Connect washer dryer (type WasherDryer). */
@Entity
public class HomeConnectWasherDryerAsset
    extends HomeConnectApplianceAsset<HomeConnectWasherDryerAsset> {

  public static final AttributeDescriptor<String> TEMPERATURE = HomeConnectWasherAsset.TEMPERATURE;
  public static final AttributeDescriptor<String> SPIN_SPEED = HomeConnectWasherAsset.SPIN_SPEED;
  public static final AttributeDescriptor<String> DRYING_TARGET =
      HomeConnectDryerAsset.DRYING_TARGET;

  public static final AssetDescriptor<HomeConnectWasherDryerAsset> DESCRIPTOR =
      new AssetDescriptor<>(
          "washing-machine", HomeConnectProtocol.ASSET_COLOUR, HomeConnectWasherDryerAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectWasherDryerAsset() {}

  public HomeConnectWasherDryerAsset(String name) {
    super(name);
  }
}
