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

import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.logging.Formatter;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogManager;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import org.openremote.model.syslog.LogOutput;
import org.openremote.model.syslog.LogOutputRecord;

/**
 * Keeps the most recent records from the loggers of a log level override in memory, so they can be
 * read without console access. A record belongs to the override when the nearest logger with a
 * level, starting at the record's own logger, is one of the override's loggers. That is the logger
 * whose level decided the record was logged.
 *
 * <p>This handler must not log: a record logged from {@link #publish} would be published to it
 * again.
 */
public class LogOutputBuffer extends Handler {

  public static final int MAX_RECORDS = 5000;

  // Shared by all buffers, so a client that still polls with a sequence number from a replaced
  // override receives the records of the new one
  protected static final AtomicLong SEQUENCE = new AtomicLong();

  protected final Set<String> loggerNames;
  // Logger levels don't change while an override is active, so the answer per logger name holds
  protected final Map<String, Boolean> capturedLoggers = new ConcurrentHashMap<>();
  protected final Formatter messageFormatter =
      new Formatter() {
        @Override
        public String format(LogRecord record) {
          return formatMessage(record);
        }
      };

  // Guarded by this
  protected final ArrayDeque<LogOutputRecord> records = new ArrayDeque<>();
  protected long droppedSequence;

  public LogOutputBuffer(Set<String> loggerNames) {
    this.loggerNames = Set.copyOf(loggerNames);
    setLevel(Level.ALL);
  }

  @Override
  public void publish(LogRecord record) {
    if (record == null || !isCaptured(record.getLoggerName())) {
      return;
    }

    String message = messageFormatter.format(record);
    if (record.getThrown() != null) {
      StringWriter stackTrace = new StringWriter();
      record.getThrown().printStackTrace(new PrintWriter(stackTrace, true));
      message += "\n" + stackTrace;
    }
    String thread = Thread.currentThread().getName();

    synchronized (this) {
      if (records.size() == MAX_RECORDS) {
        droppedSequence = records.removeFirst().getSequence();
      }
      records.addLast(
          new LogOutputRecord(
              SEQUENCE.incrementAndGet(),
              record.getMillis(),
              record.getLevel().getName(),
              record.getLoggerName(),
              thread,
              message));
    }
  }

  /**
   * Returns the newest records, at most {@code limit}, with a sequence number above {@code after}.
   */
  public synchronized LogOutput get(long after, int limit) {
    List<LogOutputRecord> result = new ArrayList<>(Math.min(limit, records.size()));
    boolean dropped = droppedSequence > after;

    for (Iterator<LogOutputRecord> it = records.descendingIterator(); it.hasNext(); ) {
      LogOutputRecord record = it.next();
      if (record.getSequence() <= after) {
        break;
      }
      if (result.size() == limit) {
        dropped = true;
        break;
      }
      result.add(record);
    }

    Collections.reverse(result);
    return new LogOutput(result, dropped);
  }

  protected boolean isCaptured(String loggerName) {
    // Anonymous loggers have no name; they can't be part of an override
    return loggerName != null
        && capturedLoggers.computeIfAbsent(loggerName, this::isDecidedByOverride);
  }

  protected boolean isDecidedByOverride(String loggerName) {
    for (Logger logger = LogManager.getLogManager().getLogger(loggerName);
        logger != null;
        logger = logger.getParent()) {
      if (logger.getLevel() != null) {
        return loggerNames.contains(logger.getName());
      }
    }
    return false;
  }

  @Override
  public void flush() {}

  @Override
  public synchronized void close() {
    records.clear();
  }
}
