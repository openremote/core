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

import java.util.List;

/** Log records captured while a {@link LogLevelOverride} is active, oldest first. */
public class LogOutput {

  protected List<LogOutputRecord> records;
  protected boolean dropped;

  public LogOutput() {}

  public LogOutput(List<LogOutputRecord> records, boolean dropped) {
    this.records = records;
    this.dropped = dropped;
  }

  public List<LogOutputRecord> getRecords() {
    return records;
  }

  /**
   * True when records logged after the requested sequence number are missing from {@link
   * #getRecords()}, because the limit cut them off or the buffer already dropped them.
   */
  public boolean isDropped() {
    return dropped;
  }

  @Override
  public String toString() {
    return getClass().getSimpleName()
        + "{records="
        + (records != null ? records.size() : 0)
        + ", dropped="
        + dropped
        + '}';
  }
}
