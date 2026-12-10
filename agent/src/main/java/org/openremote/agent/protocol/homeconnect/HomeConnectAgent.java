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
import java.util.Optional;
import java.util.Set;
import org.openremote.model.asset.agent.Agent;
import org.openremote.model.asset.agent.AgentDescriptor;
import org.openremote.model.attribute.MetaItem;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.MetaItemType;
import org.openremote.model.value.ValueType;

/**
 * Agent for the Home Connect cloud API (Bosch, Siemens, Neff, Gaggenau and other BSH appliances).
 * Authorizes with the OAuth device flow and provisions an asset for every appliance on the account.
 */
@Entity
public class HomeConnectAgent
    extends Agent<HomeConnectAgent, HomeConnectProtocol, HomeConnectAgentLink> {

  public static final AgentDescriptor<HomeConnectAgent, HomeConnectProtocol, HomeConnectAgentLink>
      DESCRIPTOR =
          new AgentDescriptor<>(
              HomeConnectAgent.class, HomeConnectProtocol.class, HomeConnectAgentLink.class);

  public static final String DEFAULT_API_URL = "https://api.home-connect.com";

  public static final AttributeDescriptor<String> CLIENT_ID =
      new AttributeDescriptor<>("clientId", ValueType.TEXT);

  /** Only needed when the application was registered with a client secret. */
  public static final AttributeDescriptor<String> CLIENT_SECRET =
      new AttributeDescriptor<>("clientSecret", ValueType.TEXT, new MetaItem<>(MetaItemType.SECRET))
          .withOptional(true);

  /**
   * Defaults to {@link #DEFAULT_API_URL}; use https://api.home-connect.cn for accounts in China.
   */
  public static final AttributeDescriptor<String> API_URL =
      new AttributeDescriptor<>("apiUrl", ValueType.HTTP_URL).withOptional(true);

  /** Written by the protocol after authorization and after every token refresh. */
  public static final AttributeDescriptor<String> REFRESH_TOKEN =
      new AttributeDescriptor<>(
          "refreshToken",
          ValueType.TEXT,
          new MetaItem<>(MetaItemType.SECRET),
          new MetaItem<>(MetaItemType.READ_ONLY));

  /** The URL to open to approve access; set while the agent waits for authorization. */
  public static final AttributeDescriptor<String> AUTHORIZATION_URL =
      new AttributeDescriptor<>(
          "authorizationUrl", ValueType.TEXT, new MetaItem<>(MetaItemType.READ_ONLY));

  /** The code to enter at the authorization URL; set while the agent waits for authorization. */
  public static final AttributeDescriptor<String> USER_CODE =
      new AttributeDescriptor<>("userCode", ValueType.TEXT, new MetaItem<>(MetaItemType.READ_ONLY));

  /** Button that starts a new authorization, e.g. after the previous one expired. */
  public static final AttributeDescriptor<Boolean> AUTHORIZE =
      new AttributeDescriptor<>(
          "authorize", ValueType.BOOLEAN, new MetaItem<>(MetaItemType.MOMENTARY));

  // Attributes the protocol writes at runtime; changing them must not restart the agent
  private static final Set<String> RUNTIME_ATTRIBUTES =
      Set.of(
          REFRESH_TOKEN.getName(),
          AUTHORIZATION_URL.getName(),
          USER_CODE.getName(),
          AUTHORIZE.getName());

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected HomeConnectAgent() {}

  public HomeConnectAgent(String name) {
    super(name);
  }

  @Override
  public HomeConnectProtocol getProtocolInstance() {
    return new HomeConnectProtocol(this);
  }

  @Override
  public boolean isConfigurationAttribute(String attributeName) {
    return !RUNTIME_ATTRIBUTES.contains(attributeName)
        && super.isConfigurationAttribute(attributeName);
  }

  public Optional<String> getClientId() {
    return getAttributes().getValue(CLIENT_ID);
  }

  public HomeConnectAgent setClientId(String value) {
    getAttributes().getOrCreate(CLIENT_ID).setValue(value);
    return this;
  }

  public Optional<String> getClientSecret() {
    return getAttributes().getValue(CLIENT_SECRET);
  }

  public HomeConnectAgent setClientSecret(String value) {
    getAttributes().getOrCreate(CLIENT_SECRET).setValue(value);
    return this;
  }

  public String getApiUrl() {
    return getAttributes().getValue(API_URL).orElse(DEFAULT_API_URL);
  }

  public HomeConnectAgent setApiUrl(String value) {
    getAttributes().getOrCreate(API_URL).setValue(value);
    return this;
  }

  public Optional<String> getRefreshToken() {
    return getAttributes().getValue(REFRESH_TOKEN);
  }

  public HomeConnectAgent setRefreshToken(String value) {
    getAttributes().getOrCreate(REFRESH_TOKEN).setValue(value);
    return this;
  }
}
