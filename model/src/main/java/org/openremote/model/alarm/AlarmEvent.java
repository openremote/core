/*
 * Copyright 2024, OpenRemote Inc.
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
package org.openremote.model.alarm;

import org.openremote.model.PersistenceEvent;
import org.openremote.model.event.shared.RealmScopedEvent;

public class AlarmEvent extends RealmScopedEvent {
  protected PersistenceEvent.Cause cause;

  public AlarmEvent(String realm, PersistenceEvent.Cause cause) {
    super(realm);
    this.cause = cause;
  }

  @Override
  public String toString() {
    return getClass().getSimpleName() + "{" + "realm=" + realm + ", cause=" + cause + '}';
  }
}
