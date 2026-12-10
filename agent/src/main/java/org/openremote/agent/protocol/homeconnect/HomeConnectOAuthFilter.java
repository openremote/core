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

import jakarta.ws.rs.client.Client;
import java.net.SocketException;
import java.util.Objects;
import java.util.function.Consumer;
import org.openremote.container.web.OAuthFilter;
import org.openremote.model.auth.OAuthRefreshTokenGrant;

/**
 * {@link OAuthFilter} that follows Home Connect's rotating refresh tokens. Every token response
 * carries a new refresh token; the filter swaps it into its grant (so a fallback to "full
 * authentication" uses the newest token) and reports it so the protocol can persist it.
 */
public class HomeConnectOAuthFilter extends OAuthFilter {

  protected final Consumer<String> refreshTokenConsumer;

  public HomeConnectOAuthFilter(
      Client client, OAuthRefreshTokenGrant grant, Consumer<String> refreshTokenConsumer) {
    super(client, grant);
    this.refreshTokenConsumer = refreshTokenConsumer;
  }

  @Override
  protected synchronized void updateToken() throws SocketException {
    super.updateToken();

    String refreshToken = authServerResponse != null ? authServerResponse.getRefreshToken() : null;
    OAuthRefreshTokenGrant grant = (OAuthRefreshTokenGrant) oAuthGrant;

    if (refreshToken != null && !Objects.equals(refreshToken, grant.getRefreshToken())) {
      oAuthGrant =
          new OAuthRefreshTokenGrant(
              grant.getTokenEndpointUri(),
              grant.getClientId(),
              grant.getClientSecret(),
              grant.getScope(),
              refreshToken);
      refreshTokenConsumer.accept(refreshToken);
    }
  }
}
