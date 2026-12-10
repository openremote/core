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

import jakarta.ws.rs.BadRequestException;
import jakarta.ws.rs.BeanParam;
import jakarta.ws.rs.ForbiddenException;
import org.openremote.container.web.WebResource;
import org.openremote.model.http.RequestParams;
import org.openremote.model.syslog.LogLevelOverride;
import org.openremote.model.syslog.LogLevelResource;
import org.openremote.model.syslog.LogOutput;

public class LogLevelResourceImpl extends WebResource implements LogLevelResource {

  protected static final int DEFAULT_OUTPUT_LIMIT = 50;
  protected static final int MAX_OUTPUT_LIMIT = 200;

  protected final LogLevelService logLevelService;

  public LogLevelResourceImpl(LogLevelService logLevelService) {
    this.logLevelService = logLevelService;
  }

  @Override
  public LogLevelOverride getOverride(@BeanParam RequestParams requestParams) {
    requireSuperUser();
    return logLevelService.getOverride();
  }

  @Override
  public void setOverride(@BeanParam RequestParams requestParams, LogLevelOverride override) {
    requireSuperUser();
    try {
      logLevelService.setOverride(override, getUsername());
    } catch (IllegalArgumentException e) {
      throw new BadRequestException(e.getMessage());
    }
  }

  @Override
  public void endOverride(@BeanParam RequestParams requestParams) {
    requireSuperUser();
    logLevelService.endOverride(getUsername());
  }

  @Override
  public LogOutput getOutput(@BeanParam RequestParams requestParams, Long after, Integer limit) {
    requireSuperUser();
    int outputLimit = limit != null ? limit : DEFAULT_OUTPUT_LIMIT;
    if (outputLimit < 1 || outputLimit > MAX_OUTPUT_LIMIT) {
      throw new BadRequestException("Limit must be between 1 and " + MAX_OUTPUT_LIMIT);
    }
    return logLevelService.getOutput(after != null ? after : 0, outputLimit);
  }

  protected void requireSuperUser() {
    if (!isSuperUser()) {
      throw new ForbiddenException("Only super admin can change log levels");
    }
  }
}
