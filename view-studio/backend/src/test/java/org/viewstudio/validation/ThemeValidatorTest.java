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
import org.viewstudio.api.ApiException;
import org.viewstudio.api.Json;
import org.viewstudio.testing.TestCase;

/** docs/presentation.md, "Themes": theme token names, values and the token limit. */
public class ThemeValidatorTest extends TestCase {

  private static List<ApiException.Detail> tokens(ObjectNode t) {
    return ThemeValidator.validateTokens(t, "tokens");
  }

  private static ObjectNode one(String name, String value) {
    ObjectNode t = Json.newObject();
    t.put(name, value);
    return t;
  }

  public void testValidTokens() {
    ObjectNode t = Json.newObject();
    t.put("--vs-surface", "#12181f");
    t.put("--or-app-color4", "#4d9d2a");
    t.put("--vs-font-family", "\"Segoe UI\", Roboto, sans-serif");
    t.put("--vs-radius", "4px");
    t.put("--vs-state-good-bg", "rgba(27, 94, 32, 0.12)");
    t.put("--vs-spacing", "calc(8px * 1.5)");
    t.put("--vs-text", "var(--or-app-color3)");
    assertValid(tokens(t), "catalogue style tokens");
    assertValid(ThemeValidator.validateTokens(null, "tokens"), "absent");
    assertValid(tokens(Json.newObject()), "empty");
  }

  public void testNames() {
    for (String ok : new String[] {"--vs-a", "--or-app-color1", "--vs-state-critical-bg", "--vs-x2"}) {
      assertTrue(ThemeValidator.isTokenName(ok), ok);
      assertValid(tokens(one(ok, "1px")), ok);
    }
    for (String bad :
        new String[] {"--foo-bar", "--vs-", "--vs--a", "--vs-A", "-vs-a", "vs-a", "--vs-a-", "--vs-a_b", "--vs-a b"}) {
      assertFalse(ThemeValidator.isTokenName(bad), "refused: " + bad);
      assertProblem(tokens(one(bad, "1px")), "tokens." + bad, "token name must match");
    }
    String max = "--vs-" + "a".repeat(59);
    assertEquals(64, max.length(), "64 characters");
    assertValid(tokens(one(max, "1px")), "64 characters");
    assertProblem(tokens(one(max + "b", "1px")), "tokens." + max + "b", "more than 64 characters");
  }

  public void testValueLengthAndWhitespace() {
    assertValid(tokens(one("--vs-a", "x".repeat(200))), "200 characters");
    assertProblem(tokens(one("--vs-a", "x".repeat(201))), "tokens.--vs-a", "at most 200 characters");
    assertProblem(tokens(one("--vs-a", "")), "tokens.--vs-a", "must not be empty");
    assertProblem(tokens(one("--vs-a", "   ")), "tokens.--vs-a", "must not be empty");
    assertProblem(tokens(one("--vs-a", " #fff")), "tokens.--vs-a", "white space");
    assertProblem(tokens(one("--vs-a", "#fff ")), "tokens.--vs-a", "white space");
    ObjectNode t = Json.newObject();
    t.put("--vs-a", 4);
    t.putNull("--vs-b");
    assertProblem(tokens(t), "tokens.--vs-a", "must be a string");
    assertProblem(tokens(t), "tokens.--vs-b", "must be a string");
    assertProblem(ThemeValidator.validateTokens(json("[]"), "tokens"), "tokens", "must be an object");
  }

  public void testForbiddenCharacters() {
    for (String bad : new String[] {"red;", "a{b", "a}b", "<b>", "a>b", "a\\66", "a\nb", "a\rb", "a\tb", "a b"}) {
      List<ApiException.Detail> p = tokens(one("--vs-a", bad));
      assertTrue(!p.isEmpty() && p.get(0).path().equals("tokens.--vs-a"), "refused: " + bad.replace("\n", "\\n"));
    }
  }

  public void testForbiddenFragmentsCaseInsensitive() {
    for (String bad :
        new String[] {"url(x.png)", "URL(x)", "Url( 'x' )", "expression(alert(1))", "EXPRESSION(1)", "@import x",
            "@IMPORT", "javascript:alert(1)", "JavaScript:x", "image(\"x.png\")", "image-set(\"a.png\" 1x)",
            "-webkit-image-set(\"a.png\" 1x)", "src(\"a\")", "linear-gradient(red, blue), url(x)"}) {
      assertProblem(tokens(one("--vs-a", bad)), "tokens.--vs-a", "must not contain");
    }
    assertProblem(tokens(one("--vs-a", "url(x)")), "tokens.--vs-a", "must not contain url(");
    assertValid(tokens(one("--vs-a", "linear-gradient(90deg, #fff, #000)")), "a gradient without addresses");
  }

  public void testTokenLimit() {
    ObjectNode t = Json.newObject();
    for (int i = 0; i < 200; i++) {
      t.put("--vs-t" + i, "1px");
    }
    assertValid(tokens(t), "200 tokens");
    t.put("--vs-t200", "1px");
    assertProblem(tokens(t), "tokens", "at most 200 tokens");
  }
}
