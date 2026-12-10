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
package org.openremote.manager.syslog;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.logging.ConsoleHandler;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.openremote.container.timer.TimerService;
import org.openremote.manager.web.ManagerWebService;
import org.openremote.model.Container;
import org.openremote.model.ContainerService;
import org.openremote.model.syslog.LogLevel;
import org.openremote.model.syslog.LogLevelOverride;
import org.openremote.model.syslog.LogOutput;

/**
 * Applies a temporary {@link LogLevelOverride} to JUL loggers and the console handler, and restores
 * the previous levels at the end time, when ended early, or when the service stops. Nothing is
 * persisted, so a restart also restores the levels from the logging configuration. While an
 * override is active, a {@link LogOutputBuffer} keeps the recent records of its loggers.
 */
public class LogLevelService implements ContainerService {

  private static final Logger LOG = Logger.getLogger(LogLevelService.class.getName());

  protected TimerService timerService;
  protected ScheduledExecutorService scheduledExecutorService;

  // All fields below are guarded by this
  protected LogLevelOverride activeOverride;
  protected ScheduledFuture<?> revertFuture;
  // Levels before the override was applied; also keeps strong references because JUL only holds
  // loggers weakly, so an unreferenced logger could lose its overridden level
  protected final Map<Logger, Level> capturedLoggerLevels = new HashMap<>();
  protected final Map<Handler, Level> capturedHandlerLevels = new HashMap<>();
  protected LogOutputBuffer outputBuffer;

  @Override
  public int getPriority() {
    return ContainerService.DEFAULT_PRIORITY;
  }

  @Override
  public void init(Container container) throws Exception {
    timerService = container.getService(TimerService.class);
    scheduledExecutorService = container.getScheduledExecutor();

    if (container.hasService(ManagerWebService.class)) {
      container.getService(ManagerWebService.class).addApiSingleton(new LogLevelResourceImpl(this));
    }
  }

  @Override
  public void start(Container container) throws Exception {}

  @Override
  public synchronized void stop(Container container) throws Exception {
    revert();
  }

  public synchronized LogLevelOverride getOverride() {
    return activeOverride;
  }

  /** Returns the newest captured records after the given sequence number, oldest first. */
  public synchronized LogOutput getOutput(long after, int limit) {
    return outputBuffer != null ? outputBuffer.get(after, limit) : new LogOutput(List.of(), false);
  }

  /**
   * Replaces any active override with the given one.
   *
   * @throws IllegalArgumentException when the end time is not in the future
   */
  public synchronized void setOverride(LogLevelOverride override, String username) {
    Instant now = timerService.getNow();
    if (!override.getEndTime().isAfter(now)) {
      throw new IllegalArgumentException("End time must be in the future");
    }

    revert();

    // Log before applying so the record isn't filtered out by the new levels
    LOG.info(
        "Log level override set by '"
            + username
            + "' until "
            + override.getEndTime()
            + ": "
            + override.getLevels());

    Level lowest = Level.OFF;
    for (Map.Entry<String, LogLevel> entry : override.getLevels().entrySet()) {
      Logger logger = Logger.getLogger(entry.getKey());
      Level level = entry.getValue().toLevel();
      capturedLoggerLevels.put(logger, logger.getLevel());
      logger.setLevel(level);
      if (level.intValue() < lowest.intValue()) {
        lowest = level;
      }
    }

    for (Handler handler : Logger.getLogger("").getHandlers()) {
      if (handler instanceof ConsoleHandler && handler.getLevel().intValue() > lowest.intValue()) {
        capturedHandlerLevels.put(handler, handler.getLevel());
        handler.setLevel(lowest);
      }
    }

    // Added after the levels are set, because the buffer resolves which records belong to the
    // override from the logger levels
    outputBuffer = new LogOutputBuffer(override.getLevels().keySet());
    Logger.getLogger("").addHandler(outputBuffer);

    LogLevelOverride applied =
        new LogLevelOverride(Map.copyOf(override.getLevels()), override.getEndTime());
    activeOverride = applied;
    revertFuture =
        scheduledExecutorService.schedule(
            () -> expire(applied),
            Duration.between(now, override.getEndTime()).toMillis(),
            TimeUnit.MILLISECONDS);
  }

  /** Ends the active override, if any, and restores the previous levels. */
  public synchronized void endOverride(String username) {
    if (activeOverride != null) {
      revert();
      LOG.info("Log level override ended by '" + username + "'");
    }
  }

  protected synchronized void expire(LogLevelOverride override) {
    if (activeOverride == override) {
      revert();
      LOG.info("Log level override expired");
    }
  }

  protected void revert() {
    if (revertFuture != null) {
      revertFuture.cancel(false);
      revertFuture = null;
    }
    capturedLoggerLevels.forEach(Logger::setLevel);
    capturedLoggerLevels.clear();
    capturedHandlerLevels.forEach(Handler::setLevel);
    capturedHandlerLevels.clear();
    if (outputBuffer != null) {
      Logger.getLogger("").removeHandler(outputBuffer);
      outputBuffer.close();
      outputBuffer = null;
    }
    activeOverride = null;
  }

  @Override
  public String toString() {
    return getClass().getSimpleName() + "{}";
  }
}
