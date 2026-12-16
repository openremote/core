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

package org.viewstudio.web;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.TreeSet;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Problems;
import org.viewstudio.validation.ImportScanner;
import org.viewstudio.web.ImportMaps.ImportMap;
import org.viewstudio.web.ImportMaps.LibraryRef;

/**
 * The code checks of a widget publish (docs/api.md, Widgets, "Publish validation") and the {@code dependencies} they
 * produce. Pure: the import map is passed in. All problems have the path {@code code} (docs/api.md, error detail paths).
 *
 * <ul>
 *   <li>The code is not blank; it has a default export; it exports {@code manifest}.
 *   <li>Every specifier found by {@link ImportScanner} (static, side effect, export-from, dynamic with a literal) is
 *       bare and resolves in the realm import map ({@code imports} only: a module cannot import a CSS library).
 *       Relative, absolute and URL specifiers are rejected: a widget is a single module.
 *   <li>{@code dependencies} is the sorted, distinct list of {@code package@version} of the libraries the
 *       specifiers resolved to (a bare name resolves to the highest version at publish time).
 * </ul>
 */
public final class WidgetPublishing {

  public static final String PATH = "code";
  static final int MAX_SPECIFIER_IN_MESSAGE = 200;

  /** Outcome of the checks: problems (empty when the code may be published) and the dependencies. */
  public record Outcome(List<ApiException.Detail> problems, List<String> dependencies) {
    public boolean isValid() {
      return problems.isEmpty();
    }
  }

  private WidgetPublishing() {}

  public static Outcome check(String code, ImportMap importMap) {
    Problems p = new Problems(PATH);
    if (code == null || code.isBlank()) {
      p.add(PATH, "code must not be blank");
      return new Outcome(p.details(), List.of());
    }
    if (!ImportScanner.hasDefaultExport(code)) {
      p.add(PATH, "code has no default export (export default ...)");
    }
    if (!ImportScanner.hasManifestExport(code)) {
      p.add(PATH, "code does not export manifest (export const manifest = ... or export { manifest })");
    }
    TreeSet<String> dependencies = new TreeSet<>();
    for (ImportScanner.Specifier s : ImportScanner.scan(code)) {
      String shown = shorten(s.value());
      String where = "line " + s.line() + ": ";
      switch (s.kind()) {
        case RELATIVE, ABSOLUTE, URL ->
            p.add(
                PATH,
                where + "import of '" + shown + "' is not allowed: a widget is a single module, so relative, "
                    + "absolute and URL specifiers are rejected; import libraries by package name");
        case BARE -> {
          Optional<LibraryRef> lib = importMap.resolveModule(s.value());
          if (lib.isPresent()) {
            dependencies.add(lib.get().key());
          } else {
            p.add(PATH, where + "'" + shown + "' does not resolve in the import map of this realm");
          }
        }
      }
    }
    return new Outcome(p.details(), List.copyOf(new ArrayList<>(dependencies)));
  }

  private static String shorten(String specifier) {
    return specifier.length() <= MAX_SPECIFIER_IN_MESSAGE
        ? specifier
        : specifier.substring(0, MAX_SPECIFIER_IN_MESSAGE) + "...";
  }
}
