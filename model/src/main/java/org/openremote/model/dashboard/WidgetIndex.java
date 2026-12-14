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
package org.openremote.model.dashboard;

import com.fasterxml.jackson.annotation.JsonCreator;
import java.util.List;

/**
 * A widget list, in the shape the widget host reads: paths of widget manifests, relative to the
 * list.
 */
public class WidgetIndex {

  protected List<String> widgets;

  @JsonCreator
  public WidgetIndex(List<String> widgets) {
    this.widgets = widgets;
  }

  public List<String> getWidgets() {
    return widgets;
  }
}
