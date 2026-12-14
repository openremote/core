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
package org.openremote.manager.dashboard

import java.nio.file.Files
import java.nio.file.Path
import spock.lang.Specification
import spock.lang.TempDir

class WidgetServiceTest extends Specification {

  @TempDir
  Path widgetsDir

  def widget(String folder, Map manifest, List<String> files = ["index.js"]) {
    def dir = Files.createDirectories(widgetsDir.resolve(folder))
    files.each {
      Path file = dir.resolve(it)
      Files.createDirectories(file.parent)
      Files.writeString(file, "")
    }
    Files.writeString(dir.resolve("widget.json"), groovy.json.JsonOutput.toJson(manifest))
  }

  def manifest(String id, Map extra = [:]) {
    [
      id: id,
      version: "1.0.0",
      api: "^0.1.0",
      module: "./index.js",
      element: "my-" + id,
      displayName: id + ":name"
    ] + extra
  }

  def "should list valid widgets in folder name order"() {
    given:
    widget("b-widget", manifest("b"))
    def settings = [
      settingsModule: "./settings.js",
      settingsElement: "my-a-settings",
      translations: [en: "./locales/en.json"]
    ]
    widget("a-widget", manifest("a", settings), ["index.js", "settings.js", "locales/en.json"])

    expect:
    WidgetService.discover(widgetsDir) == [
      "/widgets/a-widget/widget.json",
      "/widgets/b-widget/widget.json"
    ]
  }

  def "should give no widgets when the folder does not exist"() {
    expect:
    WidgetService.discover(widgetsDir.resolve("missing")).isEmpty()
  }

  def "should leave out a widget whose manifest #problem"() {
    given:
    widget("good", manifest("good"))
    // Sorts after "good", so it is the one left out of a clash
    widget("z-bad", badManifest, files)

    expect:
    WidgetService.discover(widgetsDir) == ["/widgets/good/widget.json"]

    where:
    problem                              | badManifest                                              | files
    "misses a field"                     | manifest("bad").findAll { it.key != "element" }          | ["index.js"]
    "names a missing module"             | manifest("bad")                                          | []
    "names a module outside its folder"  | manifest("bad", [module: "../good/index.js"])            | ["index.js"]
    "names translations outside it"      | manifest("bad", [translations: [en: "../good/x.json"]])  | ["index.js"]
    "reuses an id"                       | manifest("good", [element: "my-other"])                  | ["index.js"]
    "reuses an element tag"              | manifest("bad", [element: "my-good"])                    | ["index.js"]
    "reuses a tag as settings element"   | manifest("bad", [settingsElement: "my-good"])            | ["index.js"]
  }

  def "should leave out a widget whose manifest is not JSON"() {
    given:
    widget("good", manifest("good"))
    def bad = Files.createDirectories(widgetsDir.resolve("z-bad"))
    Files.writeString(bad.resolve("widget.json"), "{")

    expect:
    WidgetService.discover(widgetsDir) == ["/widgets/good/widget.json"]
  }

  def "should leave out a folder whose name is not a plain path segment"() {
    given:
    widget("my widget", manifest("spaced"))

    expect:
    WidgetService.discover(widgetsDir).isEmpty()
  }
}
