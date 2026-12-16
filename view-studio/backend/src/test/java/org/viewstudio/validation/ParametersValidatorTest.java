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

import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Set;
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

public class ParametersValidatorTest extends TestCase {

  public void testAcceptsValidParameters() {
    // The example of docs/api.md, plus the other types.
    assertValid(
        ParametersValidator.validate(
            json(
                """
                {"assetId": {"baseType": "STRING", "default": "abc", "required": false},
                 "limit": {"baseType": "NUMBER", "default": 10},
                 "since": {"baseType": "DATETIME"},
                 "rows": {"baseType": "DATATABLE", "default": []},
                 "filter": {"baseType": "JSON", "default": null, "required": true}}
                """)),
        "valid parameters");
    assertValid(ParametersValidator.validate(null), "absent");
    assertValid(ParametersValidator.validate(json("{}")), "empty");
  }

  public void testRejections() {
    assertProblem(ParametersValidator.validate(json("[]")), "parameters", "must be an object");
    List<ApiException.Detail> p =
        ParametersValidator.validate(
            json(
                """
                {"asset-id": {"baseType": "STRING"},
                 "a": "STRING",
                 "b": {"baseType": "STRING", "label": "B"},
                 "c": {},
                 "d": {"baseType": "TEXT"},
                 "e": {"baseType": "NUMBER", "default": "1"},
                 "f": {"baseType": "STRING", "required": "no"},
                 "g": {"baseType": 5},
                 "h": {"type": "STRING"}}
                """));
    assertProblem(p, "parameters.asset-id", "parameter name must match");
    assertProblem(p, "parameters.a", "must be an object");
    assertProblem(p, "parameters.b.label", "unknown property");
    assertProblem(p, "parameters.c.baseType", "is required");
    assertProblem(p, "parameters.d.baseType", "unknown base type TEXT");
    assertProblem(p, "parameters.e.default", "does not match base type NUMBER");
    assertProblem(p, "parameters.f.required", "must be a boolean");
    assertProblem(p, "parameters.g.baseType", "must be a string");
    assertProblem(p, "parameters.h.type", "unknown property");
    assertProblem(p, "parameters.h.baseType", "is required");
    assertEquals(10, p.size(), "one problem per bad entry, two for the old key type");
  }

  public void testLimitAndNames() {
    ObjectNode many = Json.newObject();
    for (int i = 0; i < 50; i++) {
      many.set("p" + i, json("{\"baseType\": \"ANY\"}"));
    }
    assertValid(ParametersValidator.validate(many), "50 parameters");
    many.set("p50", json("{\"baseType\": \"ANY\"}"));
    assertProblem(ParametersValidator.validate(many), "parameters", "at most 50");
    assertEquals(Set.of("x", "y"), ParametersValidator.names(json("{\"x\": {}, \"y\": {}}")), "names");
    assertEquals(Set.of(), ParametersValidator.names(null), "no names");
  }
}
