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

import com.fasterxml.jackson.databind.node.ArrayNode;
import java.util.List;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

/** docs/presentation.md, "State definitions": base types, operators, values, the default rule, labels and styles. */
public class StateValidatorTest extends TestCase {

  private static List<ApiException.Detail> rules(String json, String baseType) {
    return StateValidator.validateRules(json(json), baseType, "rules");
  }

  public void testContractExample() {
    assertValid(
        rules(
            """
            [{"op": "lt", "value": 60, "label": "Low", "style": {"tone": "critical", "icon": "alert", "badge": true}},
             {"op": "between", "value": 60, "value2": 80, "label": "[[state.fair]]", "style": {"tone": "warning"}},
             {"op": "default", "label": "Good", "style": {"color": "#1b5e20", "background": "#e8f5e9"}}]""",
            "NUMBER"),
        "a NUMBER definition with lt, between and default rules");
  }

  public void testBaseTypes() {
    for (String t : new String[] {"NUMBER", "STRING", "BOOLEAN"}) {
      assertTrue(StateValidator.isBaseType(t), t);
    }
    for (String t : new String[] {"DATETIME", "JSON", "number", "", "ANY"}) {
      assertFalse(StateValidator.isBaseType(t), t);
    }
    assertFalse(StateValidator.isBaseType(null), "null");
  }

  public void testRuleCount() {
    assertProblem(rules("[]", "NUMBER"), "rules", "at least one rule");
    assertProblem(StateValidator.validateRules(null, "NUMBER", "rules"), "rules", "is required");
    assertProblem(rules("{}", "NUMBER"), "rules", "must be an array");
    ArrayNode many = Json.newArray();
    for (int i = 0; i < 50; i++) {
      many.addObject().put("op", "eq").put("value", i);
    }
    assertValid(StateValidator.validateRules(many, "NUMBER", "rules"), "50 rules");
    many.addObject().put("op", "eq").put("value", 50);
    assertProblem(StateValidator.validateRules(many, "NUMBER", "rules"), "rules", "at most 50 rules");
    assertProblem(rules("[1]", "NUMBER"), "rules[0]", "must be an object");
  }

  public void testOperatorsByBaseType() {
    for (String op : new String[] {"lt", "lte", "gt", "gte", "eq", "ne"}) {
      assertValid(rules("[{\"op\": \"" + op + "\", \"value\": 1.5}]", "NUMBER"), "NUMBER " + op);
    }
    for (String op : new String[] {"eq", "ne", "contains", "startsWith"}) {
      assertValid(rules("[{\"op\": \"" + op + "\", \"value\": \"Run\", \"ignoreCase\": true}]", "STRING"), "STRING " + op);
    }
    assertValid(rules("[{\"op\": \"eq\", \"value\": true}]", "BOOLEAN"), "BOOLEAN eq");
    assertProblem(rules("[{\"op\": \"contains\", \"value\": 1}]", "NUMBER"), "rules[0].op", "for base type NUMBER");
    assertProblem(rules("[{\"op\": \"lt\", \"value\": \"a\"}]", "STRING"), "rules[0].op", "for base type STRING");
    assertProblem(rules("[{\"op\": \"ne\", \"value\": true}]", "BOOLEAN"), "rules[0].op", "for base type BOOLEAN");
    assertProblem(rules("[{\"value\": 1}]", "NUMBER"), "rules[0].op", "is required");
    assertProblem(rules("[{\"op\": 1, \"value\": 1}]", "NUMBER"), "rules[0].op", "must be a string");
    assertProblem(rules("[{\"op\": \"lt\", \"value\": 1, \"extra\": 1}]", "NUMBER"), "rules[0].extra", "unknown property");
  }

  public void testValuesMustHaveTheBaseType() {
    assertProblem(rules("[{\"op\": \"lt\", \"value\": \"60\"}]", "NUMBER"), "rules[0].value", "must be a number");
    assertProblem(rules("[{\"op\": \"lt\"}]", "NUMBER"), "rules[0].value", "is required for op lt");
    assertProblem(rules("[{\"op\": \"eq\", \"value\": 1}]", "STRING"), "rules[0].value", "must be a string");
    assertProblem(rules("[{\"op\": \"eq\", \"value\": \"true\"}]", "BOOLEAN"), "rules[0].value", "must be a boolean");
    assertProblem(
        rules("[{\"op\": \"eq\", \"value\": \"" + "x".repeat(501) + "\"}]", "STRING"),
        "rules[0].value",
        "at most 500 characters");
  }

  public void testBetween() {
    assertProblem(rules("[{\"op\": \"between\", \"value\": 1}]", "NUMBER"), "rules[0].value2", "is required");
    assertProblem(
        rules("[{\"op\": \"between\", \"value\": 1, \"value2\": \"2\"}]", "NUMBER"), "rules[0].value2", "must be a number");
    assertProblem(
        rules("[{\"op\": \"between\", \"value\": 5, \"value2\": 5}]", "NUMBER"), "rules[0].value2", "greater than value");
    assertValid(rules("[{\"op\": \"between\", \"value\": -1.5, \"value2\": 1e3}]", "NUMBER"), "decimal bounds");
    assertProblem(rules("[{\"op\": \"lt\", \"value\": 1, \"value2\": 2}]", "NUMBER"), "rules[0].value2", "only allowed for op between");
  }

  public void testIn() {
    assertValid(rules("[{\"op\": \"in\", \"value\": [\"RUN\", \"IDLE\"], \"ignoreCase\": true}]", "STRING"), "in");
    assertProblem(rules("[{\"op\": \"in\", \"value\": \"RUN\"}]", "STRING"), "rules[0].value", "must be an array");
    assertProblem(rules("[{\"op\": \"in\", \"value\": []}]", "STRING"), "rules[0].value", "1 to 50");
    assertProblem(rules("[{\"op\": \"in\", \"value\": [\"a\", 2]}]", "STRING"), "rules[0].value[1]", "must be a string");
    ArrayNode many = Json.newArray();
    for (int i = 0; i < 51; i++) {
      many.add("s" + i);
    }
    ArrayNode r = Json.newArray();
    r.addObject().put("op", "in").set("value", many);
    assertProblem(StateValidator.validateRules(r, "STRING", "rules"), "rules[0].value", "1 to 50");
  }

  public void testIgnoreCase() {
    assertProblem(
        rules("[{\"op\": \"eq\", \"value\": 1, \"ignoreCase\": true}]", "NUMBER"),
        "rules[0].ignoreCase",
        "only allowed for base type STRING");
    assertProblem(
        rules("[{\"op\": \"eq\", \"value\": \"a\", \"ignoreCase\": \"yes\"}]", "STRING"),
        "rules[0].ignoreCase",
        "must be a boolean");
  }

  public void testDefaultRule() {
    assertValid(rules("[{\"op\": \"default\"}]", "BOOLEAN"), "default alone");
    assertProblem(
        rules("[{\"op\": \"default\"}, {\"op\": \"lt\", \"value\": 1}]", "NUMBER"), "rules[0].op", "as the last rule");
    assertProblem(
        rules("[{\"op\": \"default\"}, {\"op\": \"default\"}]", "NUMBER"), "rules[0].op", "only allowed once");
    assertProblem(rules("[{\"op\": \"default\", \"value\": 1}]", "NUMBER"), "rules[0].value", "not allowed for op default");
    assertProblem(
        rules("[{\"op\": \"default\", \"value2\": 1}]", "NUMBER"), "rules[0].value2", "not allowed for op default");
    assertProblem(
        rules("[{\"op\": \"default\", \"ignoreCase\": true}]", "STRING"),
        "rules[0].ignoreCase",
        "not allowed for op default");
  }

  public void testLabel() {
    assertValid(rules("[{\"op\": \"default\", \"label\": \"[[state.ok]]\"}]", "NUMBER"), "token label");
    assertValid(rules("[{\"op\": \"default\", \"label\": \"" + "😀".repeat(120) + "\"}]", "NUMBER"), "120 code points");
    assertProblem(
        rules("[{\"op\": \"default\", \"label\": \"" + "x".repeat(121) + "\"}]", "NUMBER"),
        "rules[0].label",
        "at most 120 characters");
    assertProblem(rules("[{\"op\": \"default\", \"label\": 1}]", "NUMBER"), "rules[0].label", "must be a string");
  }

  public void testStyle() {
    assertValid(
        rules(
            "[{\"op\": \"default\", \"style\": {\"tone\": \"info\", \"icon\": \"check-circle\", \"badge\": false, \"bold\": true}}]",
            "NUMBER"),
        "all members");
    assertProblem(rules("[{\"op\": \"default\", \"style\": 1}]", "NUMBER"), "rules[0].style", "must be an object");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"tone\": \"danger\"}}]", "NUMBER"), "rules[0].style.tone", "must be one of");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"icon\": \"Alert\"}}]", "NUMBER"), "rules[0].style.icon", "must match");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"icon\": \"" + "a".repeat(41) + "\"}}]", "NUMBER"),
        "rules[0].style.icon",
        "must match");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"badge\": \"yes\"}}]", "NUMBER"), "rules[0].style.badge", "must be a boolean");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"bold\": 1}}]", "NUMBER"), "rules[0].style.bold", "must be a boolean");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"font\": \"x\"}}]", "NUMBER"), "rules[0].style.font", "unknown property");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"color\": \"red\"}}]", "NUMBER"), "rules[0].style.color", "must be #rgb");
    assertProblem(
        rules("[{\"op\": \"default\", \"style\": {\"background\": \"url(x)\"}}]", "NUMBER"),
        "rules[0].style.background",
        "must be #rgb");
  }

  public void testColours() {
    for (String ok :
        new String[] {"#fff", "#FFFFFF", "#1b5e20", "#1b5e2080", "rgb(27, 94, 32)", "rgba(27,94,32,0.5)",
            "RGB(1 2 3)", "rgb(10% 20% 30% / 50%)", "hsl(120, 50%, 40%)", "hsla(120deg 50% 40% / 0.3)",
            "rgba(0, 0, 0, .25)", "var(--vs-state-good)", "var( --or-app-color4 )"}) {
      assertEquals(null, StateValidator.colorProblem(ok), ok);
    }
    for (String bad :
        new String[] {"red", "#ff", "#ffff", "#fffff", "#ggg", "rgb(1, 2)", "rgb(1, 2, 3, 4, 5)", "rgb(a, b, c)",
            "rgb(1,2,3);x", "rgb(calc(1),2,3)", "var(--foo)", "var(--vs-a, red)", "var(--vs-A)", "expression(1)",
            "url(x)", " #fff", "#fff ", "hsl(1,2,3) red", "rgb(" + "1, ".repeat(40) + "1)"}) {
      assertTrue(StateValidator.colorProblem(bad) != null, "refused: " + bad);
    }
  }

  public void testUnknownBaseTypeSkipsTypeChecks() {
    // The base type itself is reported by the resource; the rules are still checked structurally.
    assertValid(rules("[{\"op\": \"lt\", \"value\": \"x\"}]", null), "no type: value not checked");
    assertProblem(rules("[{\"op\": \"near\", \"value\": 1}]", null), "rules[0].op", "unknown operator");
  }
}
