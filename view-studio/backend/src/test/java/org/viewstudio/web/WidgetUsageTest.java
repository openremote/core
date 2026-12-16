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

import java.util.List;
import org.viewstudio.store.ViewStore.ContentCandidate;
import org.viewstudio.testing.TestCase;

public class WidgetUsageTest extends TestCase {

  private static final String DOC =
      """
      {"schemaVersion": 1,
       "UI": {"Properties": {"Id": "root", "Type": "flex-container", "Area": "View",
                             "Inner": {"Type": "fake-in-props"}},
              "Widgets": [
                {"Properties": {"Id": "a", "Type": "panel", "Area": "UI"}, "Widgets": [
                  {"Properties": {"Id": "b", "Type": "line-chart", "Area": "UI"}, "Widgets": []}]}]},
       "Data": {"Ds": {"Id": "ds", "SourceType": "CUSTOM_REST", "Config": {"Type": "fake-in-config"}}},
       "DataBindings": [{"Id": "x", "SourceArea": "UI", "SourceId": "b", "SourceProperty": "p",
                         "SourceBaseType": "ANY", "TargetArea": "UI", "TargetId": "a", "TargetProperty": "Type",
                         "TargetBaseType": "ANY"}],
       "Events": []}
      """;

  private static String node(String type) {
    return "{\"schemaVersion\": 1, \"UI\": {\"Properties\": {\"Id\": \"r\", \"Type\": \"" + type
        + "\", \"Area\": \"View\"}, \"Widgets\": []}}";
  }

  public void testFindsNodesAtAnyDepth() {
    assertTrue(WidgetUsage.usesWidget(json(DOC), "flex-container"), "root");
    assertTrue(WidgetUsage.usesWidget(json(DOC), "panel"), "child");
    assertTrue(WidgetUsage.usesWidget(json(DOC), "line-chart"), "grandchild");
  }

  public void testIgnoresValuesOutsideTheTree() {
    assertFalse(WidgetUsage.usesWidget(json(DOC), "fake-in-props"), "a Properties value");
    assertFalse(WidgetUsage.usesWidget(json(DOC), "fake-in-config"), "data source config");
    assertFalse(WidgetUsage.usesWidget(json(DOC), "Type"), "binding property");
    assertFalse(WidgetUsage.usesWidget(json(DOC), "CUSTOM_REST"), "data source type");
    assertFalse(WidgetUsage.usesWidget(json(DOC), "line"), "no substring match");
  }

  public void testMalformedDocuments() {
    assertFalse(WidgetUsage.usesWidget(null, "x"), "null");
    assertFalse(WidgetUsage.usesWidget(json("[]"), "x"), "array");
    assertFalse(WidgetUsage.usesWidget(json("{\"UI\": 5}"), "x"), "UI not an object");
    assertFalse(WidgetUsage.usesWidget(json("{\"UI\": {\"Properties\": 5, \"Widgets\": {}}}"), "x"), "bad types");
    assertFalse(
        WidgetUsage.usesWidget(json("{\"UI\": {\"Properties\": {\"Type\": 5}, \"Widgets\": [7]}}"), "x"),
        "type not a string, child not an object");
    assertFalse(WidgetUsage.usesWidget(json("{\"root\": {\"widget\": \"x\"}}"), "x"), "the old shape is not read");
  }

  public void testDepthIsBounded() {
    StringBuilder b = new StringBuilder("{\"UI\": ");
    int depth = WidgetUsage.MAX_DEPTH + 5;
    for (int i = 0; i < depth; i++) {
      b.append("{\"Properties\": {\"Type\": \"w").append(i).append("\"}, \"Widgets\": [");
    }
    b.append("]}".repeat(depth)).append("}");
    assertTrue(WidgetUsage.usesWidget(json(b.toString()), "w" + (WidgetUsage.MAX_DEPTH - 1)), "within the bound");
    assertFalse(WidgetUsage.usesWidget(json(b.toString()), "w" + (WidgetUsage.MAX_DEPTH + 2)), "beyond the bound");
  }

  public void testViewsUsingConfirmsCandidates() {
    List<ContentCandidate> candidates =
        List.of(
            new ContentCandidate("uses", json(node("chart"))),
            new ContentCandidate("other", json(node("table"))),
            new ContentCandidate("no-content", null),
            new ContentCandidate(
                "false-positive",
                json(
                    "{\"UI\": {\"Properties\": {\"Type\": \"table\", \"X\": {\"Type\": \"chart\"}},"
                        + " \"Widgets\": []}}")));
    assertEquals(List.of("uses"), WidgetUsage.viewsUsing(candidates, "chart"), "names");
  }
}
