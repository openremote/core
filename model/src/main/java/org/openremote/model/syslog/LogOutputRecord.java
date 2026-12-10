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
package org.openremote.model.syslog;

/**
 * One log record captured while a {@link LogLevelOverride} is active. Sequence numbers keep
 * increasing across overrides until the manager restarts.
 */
public class LogOutputRecord {

  protected long sequence;
  protected long timestamp;
  protected String level;
  protected String logger;
  protected String thread;
  protected String message;

  public LogOutputRecord() {}

  public LogOutputRecord(
      long sequence, long timestamp, String level, String logger, String thread, String message) {
    this.sequence = sequence;
    this.timestamp = timestamp;
    this.level = level;
    this.logger = logger;
    this.thread = thread;
    this.message = message;
  }

  public long getSequence() {
    return sequence;
  }

  /** Epoch milliseconds at which the record was logged. */
  public long getTimestamp() {
    return timestamp;
  }

  /** JUL level name of the record, for example FINE or CONFIG. */
  public String getLevel() {
    return level;
  }

  public String getLogger() {
    return logger;
  }

  public String getThread() {
    return thread;
  }

  /** Formatted message, followed by the stack trace when the record has one. */
  public String getMessage() {
    return message;
  }

  @Override
  public String toString() {
    return getClass().getSimpleName()
        + "{sequence="
        + sequence
        + ", level="
        + level
        + ", logger="
        + logger
        + '}';
  }
}
