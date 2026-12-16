/*
 * View Studio for OpenRemote
 * Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

package org.viewstudio.validation;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Problems;

/**
 * The publish checks of a view (docs/api.md, Views, "Publish only"), shared by {@code POST /views/{id}/publish} and the
 * import (docs/packaging.md, "Import", which publishes an imported view only when these checks pass). The layout rule needs the
 * realm's view rows and stays with the callers.
 *
 * <p>Checks, all collected: the parameters and the structure of the content (the save checks); every widget exists,
 * is published, not deprecated, and only containers have children; rule 18 (required data source inputs); rules 19
 * and 20 (the {@code view-slot} of a layout); rule 21 ({@code NAVIGATE} destinations) and its addition in
 * docs/packaging.md, "Delete protection" (required parameters of the target view, {@link ContentValidator#navigateParameterProblems}).
 */
public final class ViewPublishChecks {

  /** What the checks need to know about the realm. */
  public interface Lookup {
    /** Widget name to what the realm knows about it; absent names are unknown widgets. */
    Map<String, ContentValidator.WidgetInfo> widgets(Set<String> names) throws SQLException;

    /** View name to its {@code parameters} object; absent names are views that do not exist. */
    Map<String, JsonNode> viewParameters(Set<String> names) throws SQLException;
  }

  private ViewPublishChecks() {}

  /** All publish problems of a view (paths as in the API: {@code parameters...}, {@code content...}). */
  public static List<ApiException.Detail> problems(
      String realm, String viewType, JsonNode parameters, JsonNode content, Lookup lookup) throws SQLException {
    Problems p = new Problems("");
    ParametersValidator.validate(parameters).forEach(d -> p.add(d.path(), d.message()));
    ContentValidator.Result r = ContentValidator.validate(content, realm, ParametersValidator.names(parameters));
    r.problems().forEach(d -> p.add(d.path(), d.message()));
    if (r.isValid()) {
      Map<String, ContentValidator.WidgetInfo> facts = lookup.widgets(r.widgetNames());
      ContentValidator.checkWidgets(
              r.widgetUses(),
              n -> facts.getOrDefault(n, ContentValidator.WidgetInfo.MISSING),
              ContentValidator.Mode.PUBLISH)
          .forEach(d -> p.add(d.path(), d.message()));
      // Rule 18 (docs/views.md, "Validator rules"): a required data source input without any value.
      ContentValidator.requiredInputProblems(content).forEach(d -> p.add(d.path(), d.message()));
      // Rules 19 and 20 (docs/navigation.md, "`view-slot`"): the view-slot of a layout; rule 21 ("The `NAVIGATE` data source"): NAVIGATE.
      ContentValidator.slotProblems(viewType, r.widgetUses()).forEach(d -> p.add(d.path(), d.message()));
      ContentValidator.navigateProblems(content).forEach(d -> p.add(d.path(), d.message()));
      Set<String> targets = ContentValidator.navigateTargets(content);
      if (!targets.isEmpty()) {
        Map<String, JsonNode> declared = lookup.viewParameters(targets);
        ContentValidator.navigateParameterProblems(content, declared::get)
            .forEach(d -> p.add(d.path(), d.message()));
      }
    }
    return p.details();
  }
}
