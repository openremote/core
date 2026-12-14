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
package org.openremote.manager.dashboard;

import static org.openremote.manager.web.ManagerWebService.OR_CUSTOM_APP_DOCROOT;
import static org.openremote.manager.web.ManagerWebService.OR_CUSTOM_APP_DOCROOT_DEFAULT;
import static org.openremote.model.util.MapAccess.getString;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.openremote.manager.web.ManagerWebService;
import org.openremote.model.Container;
import org.openremote.model.ContainerService;
import org.openremote.model.dashboard.WidgetIndex;
import org.openremote.model.util.ValueUtil;

/**
 * Finds the Insights widget types a deployment adds, so apps load them without being rebuilt. Each
 * widget is a folder under {@value #WIDGETS_FOLDER} in the custom app doc root, which the manager
 * serves at the root path. The list is read once at startup.
 */
public class WidgetService implements ContainerService {

  public static final String WIDGETS_FOLDER = "widgets";
  public static final String MANIFEST_FILE = "widget.json";
  protected static final Pattern FOLDER_NAME = Pattern.compile("[A-Za-z0-9._-]+");
  protected static final List<String> REQUIRED_FIELDS =
      List.of("id", "version", "api", "module", "element", "displayName");
  private static final Logger LOG = Logger.getLogger(WidgetService.class.getName());

  protected WidgetIndex index = new WidgetIndex(List.of());

  /** Id and element tags of a widget manifest that passed validation. */
  protected record ValidManifest(String id, List<String> tags) {}

  @Override
  public void init(Container container) throws Exception {
    Path docRoot =
        Paths.get(
            getString(container.getConfig(), OR_CUSTOM_APP_DOCROOT, OR_CUSTOM_APP_DOCROOT_DEFAULT));
    Path widgetsDir = docRoot.resolve(WIDGETS_FOLDER);
    index = new WidgetIndex(discover(widgetsDir));
    LOG.info("Widgets found in " + widgetsDir.toAbsolutePath() + ": " + index.getWidgets().size());
    container.getService(ManagerWebService.class).addApiSingleton(new WidgetResourceImpl(this));
  }

  @Override
  public void start(Container container) throws Exception {
    // Nothing to start, the list is read in init
  }

  @Override
  public void stop(Container container) throws Exception {
    // Nothing to stop
  }

  public WidgetIndex getIndex() {
    return index;
  }

  /**
   * Finds the widgets in a folder, one subfolder each in name order, and returns the paths their
   * manifests are served at. A widget with an invalid manifest, or with an id or element tag an
   * earlier one uses, is logged and left out.
   */
  public static List<String> discover(Path widgetsDir) {
    if (!Files.isDirectory(widgetsDir)) {
      return List.of();
    }
    List<Path> folders;
    try (Stream<Path> stream = Files.list(widgetsDir)) {
      folders = stream.filter(Files::isDirectory).sorted().toList();
    } catch (IOException e) {
      LOG.log(Level.WARNING, "Could not list the widgets in " + widgetsDir, e);
      return List.of();
    }
    Set<String> ids = new HashSet<>();
    Set<String> tags = new HashSet<>();
    List<String> paths = new ArrayList<>();
    for (Path folder : folders) {
      String name = folder.getFileName().toString();
      try {
        if (!FOLDER_NAME.matcher(name).matches()) {
          throw new IllegalArgumentException(
              "its folder name has characters other than letters, digits, '.', '_' and '-'");
        }
        ValidManifest manifest = validate(folder);
        if (ids.contains(manifest.id())) {
          throw new IllegalArgumentException(
              "id \"" + manifest.id() + "\" is used by another widget");
        }
        String usedTag = manifest.tags().stream().filter(tags::contains).findFirst().orElse(null);
        if (usedTag != null) {
          throw new IllegalArgumentException("element <" + usedTag + "> is used by another widget");
        }
        ids.add(manifest.id());
        tags.addAll(manifest.tags());
        paths.add("/" + WIDGETS_FOLDER + "/" + name + "/" + MANIFEST_FILE);
      } catch (IOException | IllegalArgumentException e) {
        LOG.warning("Widget in " + folder + " is left out: " + e.getMessage());
      }
    }
    return paths;
  }

  /**
   * Checks the fields a host needs, and that every file the manifest names is a file inside the
   * widget's folder.
   */
  protected static ValidManifest validate(Path folder) throws IOException {
    Path root = folder.toAbsolutePath().normalize();
    JsonNode manifest = ValueUtil.JSON.readTree(root.resolve(MANIFEST_FILE).toFile());
    for (String field : REQUIRED_FIELDS) {
      if (!manifest.path(field).isTextual() || manifest.path(field).asText().isBlank()) {
        throw new IllegalArgumentException("its manifest misses " + field);
      }
    }
    List<String> files = new ArrayList<>();
    List<String> tags = new ArrayList<>();
    files.add(manifest.path("module").asText());
    tags.add(manifest.path("element").asText());
    if (manifest.path("settingsModule").isTextual()) {
      files.add(manifest.path("settingsModule").asText());
    }
    if (manifest.path("settingsElement").isTextual()) {
      tags.add(manifest.path("settingsElement").asText());
    }
    manifest.path("translations").forEach(file -> files.add(file.asText()));
    for (String file : files) {
      Path path = root.resolve(file).normalize();
      if (!path.startsWith(root)) {
        throw new IllegalArgumentException("path \"" + file + "\" is outside its folder");
      }
      if (!Files.isRegularFile(path)) {
        throw new IllegalArgumentException("file \"" + file + "\" does not exist");
      }
    }
    return new ValidManifest(manifest.path("id").asText(), tags);
  }
}
