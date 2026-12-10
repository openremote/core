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

import jakarta.ws.rs.client.Client;
import jakarta.ws.rs.core.Response;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.openremote.model.syslog.SyslogCategory;

/**
 * Reads the global Home Connect event stream ({@code GET /api/homeappliances/events}) on its own
 * virtual thread and reconnects with exponential backoff. Server-Sent Events are parsed here rather
 * than with {@code SseEventSource}, whose automatic fast reconnects would run into the API's rate
 * limits.
 */
public class HomeConnectEventStream {

  /** One Server-Sent Event: {@code id} is the haId, {@code data} is JSON (may be empty). */
  public record Event(String type, String id, String data) {}

  public interface Listener {
    void onOpen();

    void onEvent(Event event);

    void onClosed(Throwable error);
  }

  protected static final long MIN_BACKOFF_MILLIS = 10000;
  protected static final long MAX_BACKOFF_MILLIS = 3600000;
  // A stream must stay open this long before the backoff resets, so a stream that keeps dropping
  // right after connecting cannot reconnect every 10 seconds
  protected static final long STABLE_STREAM_MILLIS = 300000;

  private static final Logger LOG =
      SyslogCategory.getLogger(PROTOCOL, HomeConnectEventStream.class);

  protected final HomeConnectClient client;
  protected final Supplier<Client> clientFactory;
  protected final Listener listener;
  protected volatile boolean running;
  protected volatile Client connectionClient;
  protected Thread thread;

  /**
   * Each connection gets its own client from {@code clientFactory}; closing that client is the only
   * way to end a stream quickly, because closing the response drains the (endless) body first.
   */
  public HomeConnectEventStream(
      HomeConnectClient client, Supplier<Client> clientFactory, Listener listener) {
    this.client = client;
    this.clientFactory = clientFactory;
    this.listener = listener;
  }

  public synchronized void start(String name) {
    if (running) {
      return;
    }
    running = true;
    thread = Thread.ofVirtual().name(name).start(this::run);
  }

  /** Closes the connection; Home Connect frees the stream slot as soon as the socket closes. */
  public synchronized void stop() {
    running = false;
    closeQuietly(connectionClient);
    if (thread != null) {
      thread.interrupt();
      thread = null;
    }
  }

  protected void run() {
    long backoffMillis = MIN_BACKOFF_MILLIS;

    while (running) {
      long openedAt = 0;
      Throwable error = null;
      Client connection = clientFactory.get();
      connectionClient = connection;
      try {
        if (!running) {
          return;
        }
        Response response = client.openEventStream(connection);
        openedAt = System.currentTimeMillis();
        listener.onOpen();
        read(response.readEntity(InputStream.class), listener::onEvent);
      } catch (Throwable t) {
        error = t;
      } finally {
        connectionClient = null;
        closeQuietly(connection);
      }

      if (!running) {
        return;
      }

      if (openedAt > 0 && System.currentTimeMillis() - openedAt >= STABLE_STREAM_MILLIS) {
        backoffMillis = MIN_BACKOFF_MILLIS;
      }
      listener.onClosed(error);

      long delay =
          Math.max(backoffMillis, client.getBlockedUntilMillis() - System.currentTimeMillis());
      LOG.log(
          Level.INFO,
          "Home Connect event stream closed, reconnecting in "
              + delay
              + "ms"
              + (error != null ? ": " + error.getMessage() : ""));
      try {
        Thread.sleep(delay);
      } catch (InterruptedException e) {
        return;
      }
      backoffMillis = Math.min(backoffMillis * 2, MAX_BACKOFF_MILLIS);
    }
  }

  protected static void closeQuietly(Client client) {
    if (client == null) {
      return;
    }
    try {
      client.close();
    } catch (Exception e) {
      LOG.log(Level.FINEST, "Ignoring error while closing event stream client", e);
    }
  }

  /** Parses Server-Sent Events until the stream ends; returns normally on end of stream. */
  public static void read(InputStream inputStream, Consumer<Event> consumer) throws Exception {
    try (BufferedReader reader =
        new BufferedReader(new InputStreamReader(inputStream, StandardCharsets.UTF_8))) {
      String type = null;
      String id = null;
      StringBuilder data = new StringBuilder();
      String line;

      while ((line = reader.readLine()) != null) {
        if (line.isEmpty()) {
          if (type != null || !data.isEmpty()) {
            consumer.accept(new Event(type, id, data.toString()));
          }
          type = null;
          id = null;
          data.setLength(0);
          continue;
        }
        if (line.startsWith(":")) {
          continue;
        }
        int colon = line.indexOf(':');
        String field = colon < 0 ? line : line.substring(0, colon);
        String value = colon < 0 ? "" : line.substring(colon + 1);
        if (value.startsWith(" ")) {
          value = value.substring(1);
        }
        switch (field) {
          case "event" -> type = value;
          case "id" -> id = value;
          case "data" -> {
            if (!data.isEmpty()) {
              data.append('\n');
            }
            data.append(value);
          }
          default -> {}
        }
      }
    }
  }
}
