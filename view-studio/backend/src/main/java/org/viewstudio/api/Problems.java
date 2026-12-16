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

package org.viewstudio.api;

import java.util.ArrayList;
import java.util.List;

/**
 * Collects validation problems with their JSON paths, so that a validator can report all of them at once.
 *
 * <p>Paths are written as {@code manifest.properties.title.baseType} and {@code content.UI.Widgets[1].Properties.Id}. To keep
 * error bodies bounded for hostile input, at most {@link #MAX_DETAILS} problems are kept; when more are added, one
 * final detail with the path of the root says how many were dropped.
 *
 * <p>Not thread safe; one instance per validation run.
 */
public final class Problems {

  /** Maximum number of details kept. */
  public static final int MAX_DETAILS = 200;

  /** Keys longer than this are shortened when they appear in a path. */
  static final int MAX_KEY_IN_PATH = 100;

  private final String root;
  private final List<ApiException.Detail> details = new ArrayList<>();
  private int dropped;

  /** @param root path used for the "too many problems" entry, for example {@code manifest} */
  public Problems(String root) {
    this.root = root;
  }

  public void add(String path, String message) {
    if (details.size() < MAX_DETAILS) {
      details.add(new ApiException.Detail(path, message));
    } else {
      dropped++;
    }
  }

  public boolean isEmpty() {
    return details.isEmpty();
  }

  /** Number of problems added, including dropped ones. */
  public int count() {
    return details.size() + dropped;
  }

  /** The collected details, with a final truncation note if problems were dropped. */
  public List<ApiException.Detail> details() {
    List<ApiException.Detail> out = new ArrayList<>(details);
    if (dropped > 0) {
      out.add(new ApiException.Detail(root, dropped + " further problems not listed"));
    }
    return List.copyOf(out);
  }

  /** Throws {@link ApiException#validation(String, List)} with all details if there is at least one problem. */
  public void throwIfAny(String message) {
    if (!isEmpty()) {
      throw ApiException.validation(message, details());
    }
  }

  /** Path of a member of an object: {@code child("manifest", "name")} is {@code manifest.name}. */
  public static String child(String path, String key) {
    String k = key.length() > MAX_KEY_IN_PATH ? key.substring(0, MAX_KEY_IN_PATH) + "..." : key;
    return path == null || path.isEmpty() ? k : path + "." + k;
  }

  /** Path of an array element: {@code index("content.UI.Widgets", 1)} is {@code content.UI.Widgets[1]}. */
  public static String index(String path, int i) {
    return path + "[" + i + "]";
  }
}
