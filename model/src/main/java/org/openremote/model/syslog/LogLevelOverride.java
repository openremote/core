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

import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import java.time.Instant;
import java.util.Map;

/**
 * Temporary logger levels that replace the levels from the logging configuration until {@link
 * #endTime}. Keys are logger names; the empty name is the root logger. As in logging.properties,
 * the most specific logger with a level wins.
 */
public class LogLevelOverride {

  @NotEmpty protected Map<@NotNull String, @NotNull LogLevel> levels;

  @NotNull protected Instant endTime;

  public LogLevelOverride() {}

  public LogLevelOverride(Map<String, LogLevel> levels, Instant endTime) {
    this.levels = levels;
    this.endTime = endTime;
  }

  public Map<String, LogLevel> getLevels() {
    return levels;
  }

  public void setLevels(Map<String, LogLevel> levels) {
    this.levels = levels;
  }

  public Instant getEndTime() {
    return endTime;
  }

  public void setEndTime(Instant endTime) {
    this.endTime = endTime;
  }

  @Override
  public String toString() {
    return getClass().getSimpleName() + "{levels=" + levels + ", endTime=" + endTime + '}';
  }
}
