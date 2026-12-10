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

import com.fasterxml.jackson.annotation.JsonPropertyDescription;
import jakarta.validation.constraints.NotNull;
import org.openremote.model.asset.agent.AgentLink;

public class HomeConnectAgentLink extends AgentLink<HomeConnectAgentLink> {

  @NotNull @JsonPropertyDescription("Home appliance ID (haId) as reported by the Home Connect API")
  private String haId;

  @NotNull @JsonPropertyDescription(
      "Home Connect key, e.g. BSH.Common.Status.OperationState or BSH.Common.Setting.PowerState")
  private String key;

  // For Hydrators
  protected HomeConnectAgentLink() {}

  public HomeConnectAgentLink(String id, String haId, String key) {
    super(id);
    this.haId = haId;
    this.key = key;
  }

  public String getHaId() {
    return haId;
  }

  public String getKey() {
    return key;
  }
}
