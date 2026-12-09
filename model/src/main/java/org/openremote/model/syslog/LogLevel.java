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

import java.util.logging.Level;

/** Java Util Logging levels that a {@link LogLevelOverride} can set. */
public enum LogLevel {
  SEVERE(Level.SEVERE),
  WARNING(Level.WARNING),
  INFO(Level.INFO),
  CONFIG(Level.CONFIG),
  FINE(Level.FINE),
  FINER(Level.FINER),
  FINEST(Level.FINEST);

  private final Level level;

  LogLevel(Level level) {
    this.level = level;
  }

  public Level toLevel() {
    return level;
  }
}
