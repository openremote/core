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

import static org.openremote.model.syslog.SyslogCategory.PROTOCOL;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.failsafe.RateLimiter;
import jakarta.ws.rs.client.Client;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.time.Duration;
import java.time.LocalDate;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.openremote.model.syslog.SyslogCategory;
import org.openremote.model.util.TextUtil;
import org.openremote.model.util.ValueUtil;

/**
 * Home Connect REST calls. All API requests share one rate limiter and honour {@code Retry-After}
 * after a 429, because Home Connect blocks clients that exceed 50 requests per minute or 1000 per
 * day (per client ID and user).
 */
public class HomeConnectClient {

  public static final String MEDIA_TYPE = "application/vnd.bsh.sdk.v1+json";
  public static final String SCOPE = "IdentifyAppliance Monitor Control Settings";
  public static final String DEVICE_CODE_GRANT_TYPE =
      "urn:ietf:params:oauth:grant-type:device_code";

  protected static final int REQUESTS_PER_MINUTE = 40;
  protected static final int DAILY_REQUEST_WARNING = 800;
  protected static final long DEFAULT_RETRY_AFTER_MILLIS = 60000;

  private static final Logger LOG = SyslogCategory.getLogger(PROTOCOL, HomeConnectClient.class);

  /** A non-2xx response from Home Connect; {@code errorKey} is e.g. SDK.Error.NoProgramActive. */
  public static class HomeConnectException extends RuntimeException {
    public final int status;
    public final String errorKey;

    public HomeConnectException(int status, String errorKey, String message) {
      super(
          "Home Connect request failed: status=" + status + ", error=" + errorKey + ", " + message);
      this.status = status;
      this.errorKey = errorKey;
    }
  }

  protected final Client client;
  protected final String apiUrl;
  protected final RateLimiter<Object> rateLimiter =
      RateLimiter.smoothBuilder(REQUESTS_PER_MINUTE, Duration.ofMinutes(1)).build();
  protected HomeConnectOAuthFilter authFilter;
  protected volatile long blockedUntilMillis;
  protected LocalDate requestCountDate = LocalDate.now();
  protected int requestCount;

  public HomeConnectClient(Client client, String apiUrl) {
    this.client = client;
    this.apiUrl = apiUrl;
  }

  public void setAuthFilter(HomeConnectOAuthFilter authFilter) {
    this.authFilter = authFilter;
  }

  public String getTokenEndpointUri() {
    return apiUrl + "/security/oauth/token";
  }

  /** Returns the {@code data} object of {@code GET /api/homeappliances/{path}}. */
  public JsonNode get(String path) {
    return execute(path, Invocation.Builder::get);
  }

  public void put(String path, ObjectNode data) {
    String body = ValueUtil.JSON.createObjectNode().set("data", data).toString();
    execute(path, request -> request.put(Entity.entity(body, MEDIA_TYPE)));
  }

  public void delete(String path) {
    execute(path, Invocation.Builder::delete);
  }

  /**
   * Opens the event stream; the caller owns (and must close) the response. Counts as one request.
   */
  public Response openEventStream(Client streamClient) {
    beforeRequest();
    Response response =
        apiTarget(streamClient, "events")
            .request(MediaType.SERVER_SENT_EVENTS_TYPE)
            .header(HttpHeaders.ACCEPT_LANGUAGE, "en-GB")
            .get();
    try {
      checkResponse(response);
    } catch (RuntimeException e) {
      response.close();
      throw e;
    }
    return response;
  }

  /** {@code POST /security/oauth/device_authorization}; not subject to the API rate limits. */
  public JsonNode requestDeviceAuthorization(String clientId) {
    Form form = new Form().param("client_id", clientId).param("scope", SCOPE);
    return postForm("/security/oauth/device_authorization", form);
  }

  /**
   * Polls the token endpoint for a device code; throws a {@link HomeConnectException} whose {@code
   * errorKey} is the OAuth error (e.g. authorization_pending) until the user approves access.
   */
  public JsonNode requestDeviceToken(String clientId, String clientSecret, String deviceCode) {
    Form form =
        new Form()
            .param("grant_type", DEVICE_CODE_GRANT_TYPE)
            .param("device_code", deviceCode)
            .param("client_id", clientId);
    if (!TextUtil.isNullOrEmpty(clientSecret)) {
      form.param("client_secret", clientSecret);
    }
    return postForm("/security/oauth/token", form);
  }

  public long getBlockedUntilMillis() {
    return blockedUntilMillis;
  }

  protected JsonNode postForm(String path, Form form) {
    try (Response response =
        client
            .target(apiUrl + path)
            .request(MediaType.APPLICATION_JSON_TYPE)
            .post(Entity.form(form))) {
      String body = response.hasEntity() ? response.readEntity(String.class) : null;
      JsonNode json = parse(body);
      if (response.getStatusInfo().getFamily() != Response.Status.Family.SUCCESSFUL) {
        String error = json != null && json.hasNonNull("error") ? json.get("error").asText() : null;
        throw new HomeConnectException(response.getStatus(), error, body);
      }
      return json;
    }
  }

  protected JsonNode execute(String path, Function<Invocation.Builder, Response> method) {
    beforeRequest();
    try (Response response =
        method.apply(
            apiTarget(client, path)
                .request()
                .header(HttpHeaders.ACCEPT, MEDIA_TYPE)
                .header(HttpHeaders.ACCEPT_LANGUAGE, "en-GB"))) {
      checkResponse(response);
      if (!response.hasEntity()) {
        return null;
      }
      JsonNode json = parse(response.readEntity(String.class));
      return json != null ? json.get("data") : null;
    }
  }

  protected WebTarget apiTarget(Client client, String path) {
    WebTarget target = client.target(apiUrl).path("api/homeappliances");
    if (!TextUtil.isNullOrEmpty(path)) {
      target = target.path(path);
    }
    return target.register(authFilter);
  }

  /** Waits for a Retry-After block to end and for a rate limiter permit. */
  protected void beforeRequest() {
    try {
      long waitMillis = blockedUntilMillis - System.currentTimeMillis();
      if (waitMillis > 0) {
        LOG.fine("Rate limited by Home Connect, waiting " + waitMillis + "ms before next request");
        Thread.sleep(waitMillis);
      }
      rateLimiter.acquirePermit();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("Interrupted while waiting to send a request", e);
    }
    countRequest();
  }

  protected synchronized void countRequest() {
    LocalDate today = LocalDate.now();
    if (!today.equals(requestCountDate)) {
      requestCountDate = today;
      requestCount = 0;
    }
    requestCount++;
    if (requestCount == DAILY_REQUEST_WARNING) {
      LOG.warning(
          "Home Connect requests today reached "
              + DAILY_REQUEST_WARNING
              + "; the API allows 1000 per day per client and user");
    }
  }

  protected void checkResponse(Response response) {
    int status = response.getStatus();
    if (response.getStatusInfo().getFamily() == Response.Status.Family.SUCCESSFUL) {
      return;
    }
    if (status == 429) {
      long retryAfterMillis = DEFAULT_RETRY_AFTER_MILLIS;
      String retryAfter = response.getHeaderString(HttpHeaders.RETRY_AFTER);
      if (retryAfter != null) {
        try {
          retryAfterMillis = Long.parseLong(retryAfter.trim()) * 1000;
        } catch (NumberFormatException e) {
          LOG.log(Level.FINE, "Ignoring unparseable Retry-After header: " + retryAfter);
        }
      }
      blockedUntilMillis = System.currentTimeMillis() + retryAfterMillis;
      LOG.warning("Home Connect rate limit hit; pausing requests for " + retryAfterMillis + "ms");
    }
    String body = response.hasEntity() ? response.readEntity(String.class) : null;
    JsonNode json = parse(body);
    String errorKey =
        json != null && json.path("error").hasNonNull("key")
            ? json.path("error").get("key").asText()
            : null;
    throw new HomeConnectException(status, errorKey, body);
  }

  protected static JsonNode parse(String body) {
    if (TextUtil.isNullOrEmpty(body)) {
      return null;
    }
    try {
      return ValueUtil.JSON.readTree(body);
    } catch (Exception e) {
      return null;
    }
  }
}
