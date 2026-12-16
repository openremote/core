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

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Finds the module specifiers of a widget's JavaScript source and its exports, for the publish checks of docs/api.md.
 *
 * <p>Recognised forms: static {@code import x from 'm'} (any import clause of identifiers, {@code *}, {@code as},
 * braces and commas), side effect {@code import 'm'}, {@code export * from 'm'}, {@code export * as ns from 'm'},
 * {@code export { a, b as c } from 'm'}, and dynamic {@code import('m')} whose first argument is a string literal or
 * a template literal without substitutions. An {@code import} or {@code export} preceded by {@code .} is a member
 * access and is ignored, as is {@code import.meta}.
 *
 * <p><b>This is a lexical scan, not a parser.</b> The source is split into tokens; comments ({@code //},
 * {@code /* *}{@code /}, a leading {@code #!} line) are skipped, and string literals, template literals and regular
 * expression literals become single tokens, so the word {@code import} inside them is never taken for a keyword.
 * Known limits, stated openly:
 *
 * <ul>
 *   <li>Whether {@code /} starts a regular expression or is a division is decided from the previous token (regex
 *       after an operator, an opening bracket, a comma, a semicolon, start of input or a keyword such as
 *       {@code return}; division after an identifier, a literal, {@code )}, {@code ]} or {@code }}). A regex that
 *       follows {@code )} or {@code }} (for example {@code if (x) /re/.test(s)}) is read as division, and a division
 *       after a postfix {@code ++} or {@code --} is read as a regex. Because string
 *       and regex tokens end at the end of a line, such a mistake affects at most the rest of that line.
 *   <li>Template literals are tracked with nested {@code ${...}} expressions. A backtick that is mistaken for the
 *       start of a template (only possible after one of the regex mistakes above) can hide code up to the next
 *       backtick.
 *   <li>Syntactically invalid code is scanned as far as possible; no syntax errors are reported (the IDE checks
 *       syntax before publish, docs/widgets.md).
 *   <li>A dynamic import with a computed argument ({@code import(name)}) yields no specifier: it cannot be
 *       resolved statically and is not reported.
 *   <li>{@code export const a = 1, manifest = {}} (manifest as a later declarator) is not recognised as a manifest
 *       export; only {@code export const manifest} and an export list without {@code from} that exports the name
 *       {@code manifest} count.
 * </ul>
 */
public final class ImportScanner {

  /** Classification of a specifier. */
  public enum Kind {
    /** A package name, resolved through the import map, e.g. {@code echarts}, {@code @scope/name}. */
    BARE,
    /** Starts with {@code ./} or {@code ../} (or is {@code .} or {@code ..}). */
    RELATIVE,
    /** Starts with a single {@code /}. */
    ABSOLUTE,
    /** Has a URL scheme ({@code http:}, {@code https:}, {@code data:}, {@code blob:}, ...) or starts with {@code //}. */
    URL
  }

  /** The syntactic form a specifier was found in. */
  public enum Form {
    STATIC,
    SIDE_EFFECT,
    EXPORT_FROM,
    DYNAMIC
  }

  /** One module specifier found in the source; {@code line} is 1-based. */
  public record Specifier(String value, Kind kind, Form form, int line) {}

  private static final Pattern SCHEME = Pattern.compile("^[A-Za-z][A-Za-z0-9+.-]*:");

  /** Identifiers after which a {@code /} starts a regular expression. */
  private static final Set<String> REGEX_AFTER_WORD =
      Set.of(
          "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else",
          "yield", "await", "default", "extends");

  private ImportScanner() {}

  /** All specifiers in source order. */
  public static List<Specifier> scan(String code) {
    List<Token> t = new Lexer(code).tokens();
    List<Specifier> out = new ArrayList<>();
    for (int i = 0; i < t.size(); i++) {
      Token k = t.get(i);
      if (k.type != Type.WORD || isMemberAccess(t, i)) {
        continue;
      }
      if (k.text.equals("import")) {
        importAt(t, i, out);
      } else if (k.text.equals("export")) {
        exportFromAt(t, i, out);
      }
    }
    return List.copyOf(out);
  }

  /**
   * The localization keys a widget's code asks for by a literal (docs/packaging.md, "References"): the first argument of a
   * member call {@code .t(...)} ({@code ctx.t('key')}, {@code ctx.t("key", "Fallback")}, {@code this.ctx.t(`key`)})
   * when it is a string literal or a template literal without substitutions and is followed by {@code ,} or
   * {@code )}. Only values that are valid keys ({@link LocalizationValidator#isKey}) count. In source order, without
   * duplicates.
   *
   * <p>Limits, on top of those of the lexical scan (class comment): a computed argument ({@code ctx.t(key)},
   * {@code ctx.t('a.' + name)}, a template with {@code ${...}}) is not a key and is ignored; a call that is not a
   * member call ({@code t('key')} after {@code const { t } = ctx}) or that goes through another name
   * ({@code ctx['t']('key')}, {@code const tr = ctx.t}) is not recognised; any member named {@code t} counts, whatever
   * the object (a key of another library's {@code i18n.t('x')} is reported too). Keys built at run time are declared
   * in the manifest ({@code localizationKeys}).
   */
  public static List<String> translationKeys(String code) {
    List<Token> t = new Lexer(code).tokens();
    Set<String> seen = new LinkedHashSet<>();
    for (int i = 1; i < t.size(); i++) {
      if (!isWord(t, i, "t") || !isMemberAccess(t, i) || !isPunct(t, i + 1, "(")) {
        continue;
      }
      Token arg = at(t, i + 2);
      Token after = at(t, i + 3);
      if (arg != null
          && arg.value != null
          && (arg.type == Type.STRING || arg.type == Type.TEMPLATE)
          && after != null
          && (after.isPunct(")") || after.isPunct(","))
          && LocalizationValidator.isKey(arg.value)) {
        seen.add(arg.value);
      }
    }
    return List.copyOf(seen);
  }

  /** Classifies a specifier. */
  public static Kind classify(String specifier) {
    if (specifier.startsWith("./")
        || specifier.startsWith("../")
        || specifier.equals(".")
        || specifier.equals("..")) {
      return Kind.RELATIVE;
    }
    if (specifier.startsWith("//")) {
      return Kind.URL;
    }
    if (specifier.startsWith("/")) {
      return Kind.ABSOLUTE;
    }
    if (SCHEME.matcher(specifier).find()) {
      return Kind.URL;
    }
    return Kind.BARE;
  }

  /**
   * True if the module has a default export: {@code export default ...}, or an export list (with or without
   * {@code from}) whose exported names include {@code default}, e.g. {@code export { Widget as default }}.
   */
  public static boolean hasDefaultExport(String code) {
    List<Token> t = new Lexer(code).tokens();
    for (int i = 0; i < t.size(); i++) {
      if (!isWord(t, i, "export") || isMemberAccess(t, i)) {
        continue;
      }
      if (isWord(t, i + 1, "default")) {
        return true;
      }
      ExportList list = exportList(t, i + 1);
      if (list != null && list.exported.contains("default")) {
        return true;
      }
    }
    return false;
  }

  /**
   * True if the module exports {@code manifest}: {@code export const manifest}, or an export list without
   * {@code from} whose exported names include {@code manifest} ({@code export { manifest }},
   * {@code export { m as manifest }}).
   */
  public static boolean hasManifestExport(String code) {
    List<Token> t = new Lexer(code).tokens();
    for (int i = 0; i < t.size(); i++) {
      if (!isWord(t, i, "export") || isMemberAccess(t, i)) {
        continue;
      }
      if (isWord(t, i + 1, "const") && isWord(t, i + 2, "manifest")) {
        return true;
      }
      ExportList list = exportList(t, i + 1);
      if (list != null && !isWord(t, list.end, "from") && list.exported.contains("manifest")) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Pattern matching over tokens

  private static void importAt(List<Token> t, int i, List<Specifier> out) {
    Token next = at(t, i + 1);
    if (next == null) {
      return;
    }
    if (next.isPunct("(")) {
      Token arg = at(t, i + 2);
      Token after = at(t, i + 3);
      if (arg != null
          && arg.value != null
          && (arg.type == Type.STRING || arg.type == Type.TEMPLATE)
          && after != null
          && (after.isPunct(")") || after.isPunct(","))) {
        out.add(spec(arg, Form.DYNAMIC));
      }
      return;
    }
    if (next.type == Type.STRING) {
      out.add(spec(next, Form.SIDE_EFFECT));
      return;
    }
    // Static import: an import clause made of words, '*', ',' and braces (strings allowed inside braces), then
    // 'from' and a string.
    int depth = 0;
    for (int j = i + 1; j < t.size(); j++) {
      Token k = t.get(j);
      if (k.type == Type.WORD) {
        Token s = at(t, j + 1);
        if (depth == 0 && k.text.equals("from") && j > i + 1 && s != null && s.type == Type.STRING) {
          out.add(spec(s, Form.STATIC));
          return;
        }
      } else if (k.isPunct("{")) {
        depth++;
      } else if (k.isPunct("}")) {
        if (--depth < 0) {
          return;
        }
      } else if (!(k.isPunct("*") || k.isPunct(",") || (depth > 0 && k.type == Type.STRING))) {
        return;
      }
    }
  }

  private static void exportFromAt(List<Token> t, int i, List<Specifier> out) {
    int j = i + 1;
    if (isPunct(t, j, "*")) {
      j++;
      if (isWord(t, j, "as")) {
        Token name = at(t, j + 1);
        if (name == null || !(name.type == Type.WORD || name.type == Type.STRING)) {
          return;
        }
        j += 2;
      }
    } else {
      ExportList list = exportList(t, j);
      if (list == null) {
        return;
      }
      j = list.end;
    }
    Token s = at(t, j + 1);
    if (isWord(t, j, "from") && s != null && s.type == Type.STRING) {
      out.add(spec(s, Form.EXPORT_FROM));
    }
  }

  /** An export list {@code { a, b as c, "x" as d }} starting at token {@code start}. */
  private record ExportList(Set<String> exported, int end) {}

  private static ExportList exportList(List<Token> t, int start) {
    if (!isPunct(t, start, "{")) {
      return null;
    }
    Set<String> exported = new HashSet<>();
    int j = start + 1;
    while (true) {
      Token k = at(t, j);
      if (k == null) {
        return null;
      }
      if (k.isPunct("}")) {
        return new ExportList(Set.copyOf(exported), j + 1);
      }
      if (!(k.type == Type.WORD || k.type == Type.STRING)) {
        return null;
      }
      String name = k.type == Type.WORD ? k.text : k.value;
      j++;
      if (isWord(t, j, "as")) {
        Token alias = at(t, j + 1);
        if (alias == null || !(alias.type == Type.WORD || alias.type == Type.STRING)) {
          return null;
        }
        name = alias.type == Type.WORD ? alias.text : alias.value;
        j += 2;
      }
      exported.add(name);
      if (isPunct(t, j, ",")) {
        j++;
      } else if (!isPunct(t, j, "}")) {
        return null;
      }
    }
  }

  private static Specifier spec(Token s, Form form) {
    return new Specifier(s.value, classify(s.value), form, s.line);
  }

  private static boolean isMemberAccess(List<Token> t, int i) {
    return i > 0 && t.get(i - 1).isPunct(".");
  }

  private static Token at(List<Token> t, int i) {
    return i >= 0 && i < t.size() ? t.get(i) : null;
  }

  private static boolean isWord(List<Token> t, int i, String word) {
    Token k = at(t, i);
    return k != null && k.type == Type.WORD && k.text.equals(word);
  }

  private static boolean isPunct(List<Token> t, int i, String p) {
    Token k = at(t, i);
    return k != null && k.isPunct(p);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lexer

  private enum Type {
    WORD,
    STRING,
    /** A template literal piece; {@code value} is set only for a complete template without substitutions. */
    TEMPLATE,
    NUMBER,
    REGEX,
    PUNCT
  }

  private static final class Token {
    final Type type;
    final String text;
    final String value;
    final int line;

    Token(Type type, String text, String value, int line) {
      this.type = type;
      this.text = text;
      this.value = value;
      this.line = line;
    }

    boolean isPunct(String p) {
      return type == Type.PUNCT && text.equals(p);
    }
  }

  private static final class Lexer {
    private final String s;
    private final int n;
    private int pos;
    private int line = 1;
    private final List<Token> out = new ArrayList<>();
    /** One entry per open {@code ${}: the number of unclosed '{' inside that substitution. */
    private final List<Integer> templateDepth = new ArrayList<>();

    Lexer(String code) {
      this.s = code == null ? "" : code;
      this.n = s.length();
    }

    List<Token> tokens() {
      if (s.startsWith("#!")) {
        skipLine();
      }
      while (pos < n) {
        char c = s.charAt(pos);
        if (c == '\n') {
          line++;
          pos++;
        } else if (Character.isWhitespace(c) || c == ' ' || c == '﻿') {
          pos++;
        } else if (c == '/' && peek(1) == '/') {
          skipLine();
        } else if (c == '/' && peek(1) == '*') {
          skipBlockComment();
        } else if (c == '\'' || c == '"') {
          readString(c);
        } else if (c == '`') {
          pos++;
          readTemplate(line);
        } else if (c == '/') {
          if (regexAllowed()) {
            readRegex();
          } else {
            punct("/");
          }
        } else if (c == '{') {
          if (!templateDepth.isEmpty()) {
            templateDepth.set(templateDepth.size() - 1, templateDepth.get(templateDepth.size() - 1) + 1);
          }
          punct("{");
        } else if (c == '}') {
          if (!templateDepth.isEmpty() && templateDepth.get(templateDepth.size() - 1) == 0) {
            templateDepth.remove(templateDepth.size() - 1);
            pos++;
            readTemplate(line);
          } else {
            if (!templateDepth.isEmpty()) {
              templateDepth.set(templateDepth.size() - 1, templateDepth.get(templateDepth.size() - 1) - 1);
            }
            punct("}");
          }
        } else if (Character.isJavaIdentifierStart(c)) {
          int start = pos;
          while (pos < n && Character.isJavaIdentifierPart(s.charAt(pos))) {
            pos++;
          }
          out.add(new Token(Type.WORD, s.substring(start, pos), null, line));
        } else if (c >= '0' && c <= '9') {
          int start = pos;
          while (pos < n && (Character.isLetterOrDigit(s.charAt(pos)) || s.charAt(pos) == '.' || s.charAt(pos) == '_')) {
            pos++;
          }
          out.add(new Token(Type.NUMBER, s.substring(start, pos), null, line));
        } else {
          punct(String.valueOf(c));
        }
      }
      return out;
    }

    private char peek(int ahead) {
      int p = pos + ahead;
      return p < n ? s.charAt(p) : '\0';
    }

    private void punct(String p) {
      out.add(new Token(Type.PUNCT, p, null, line));
      pos += p.length();
    }

    private void skipLine() {
      while (pos < n && s.charAt(pos) != '\n') {
        pos++;
      }
    }

    private void skipBlockComment() {
      pos += 2;
      while (pos < n && !(s.charAt(pos) == '*' && peek(1) == '/')) {
        if (s.charAt(pos) == '\n') {
          line++;
        }
        pos++;
      }
      pos = Math.min(n, pos + 2);
    }

    /** A string literal; ends at the closing quote or (unterminated) at the end of the line. */
    private void readString(char quote) {
      int startLine = line;
      pos++;
      StringBuilder v = new StringBuilder();
      while (pos < n) {
        char c = s.charAt(pos);
        if (c == quote) {
          pos++;
          break;
        }
        if (c == '\n') {
          break;
        }
        if (c == '\\') {
          pos++;
          escape(v);
        } else {
          v.append(c);
          pos++;
        }
      }
      out.add(new Token(Type.STRING, "", v.toString(), startLine));
    }

    /**
     * Reads template characters after a backtick or after the {@code }} that closes a substitution, up to the
     * closing backtick or the next {@code ${}.
     */
    private void readTemplate(int startLine) {
      boolean continuation = !out.isEmpty() && pos > 0 && s.charAt(pos - 1) == '}';
      StringBuilder v = new StringBuilder();
      while (pos < n) {
        char c = s.charAt(pos);
        if (c == '`') {
          pos++;
          out.add(new Token(Type.TEMPLATE, "`", continuation ? null : v.toString(), startLine));
          return;
        }
        if (c == '$' && peek(1) == '{') {
          pos += 2;
          templateDepth.add(0);
          out.add(new Token(Type.TEMPLATE, "${", null, startLine));
          return;
        }
        if (c == '\n') {
          line++;
        }
        if (c == '\\') {
          pos++;
          escape(v);
        } else {
          v.append(c);
          pos++;
        }
      }
      out.add(new Token(Type.TEMPLATE, "`", null, startLine));
    }

    /** Decodes one escape sequence; {@code pos} is just after the backslash. */
    private void escape(StringBuilder v) {
      if (pos >= n) {
        return;
      }
      char e = s.charAt(pos++);
      switch (e) {
        case 'n' -> v.append('\n');
        case 't' -> v.append('\t');
        case 'r' -> v.append('\r');
        case 'b' -> v.append('\b');
        case 'f' -> v.append('\f');
        case 'v' -> v.append('\u000b');
        case '0' -> v.append('\0');
        case '\r' -> {
          if (pos < n && s.charAt(pos) == '\n') {
            pos++;
          }
          line++;
        }
        case '\n' -> line++;
        case 'x' -> {
          int cp = hex(2);
          v.append(cp >= 0 ? (char) cp : 'x');
        }
        case 'u' -> {
          if (pos < n && s.charAt(pos) == '{') {
            int end = s.indexOf('}', pos);
            int cp = -1;
            if (end > pos + 1 && end - pos <= 7) {
              try {
                cp = Integer.parseInt(s.substring(pos + 1, end), 16);
              } catch (NumberFormatException ignored) {
                cp = -1;
              }
            }
            if (cp >= 0 && cp <= Character.MAX_CODE_POINT) {
              v.appendCodePoint(cp);
              pos = end + 1;
            }
          } else {
            int cp = hex(4);
            v.append(cp >= 0 ? (char) cp : 'u');
          }
        }
        default -> v.append(e);
      }
    }

    /** Reads {@code digits} hex digits; returns -1 (and reads nothing) if they are not all hex. */
    private int hex(int digits) {
      if (pos + digits > n) {
        return -1;
      }
      int value = 0;
      for (int k = 0; k < digits; k++) {
        int d = Character.digit(s.charAt(pos + k), 16);
        if (d < 0) {
          return -1;
        }
        value = value * 16 + d;
      }
      pos += digits;
      return value;
    }

    private boolean regexAllowed() {
      if (out.isEmpty()) {
        return true;
      }
      Token prev = out.get(out.size() - 1);
      return switch (prev.type) {
        case WORD -> REGEX_AFTER_WORD.contains(prev.text);
        case PUNCT -> !(prev.text.equals(")") || prev.text.equals("]") || prev.text.equals("}"));
        case TEMPLATE -> prev.text.equals("${");
        default -> false;
      };
    }

    /** A regular expression literal (body with classes, then flags); ends at the end of the line at the latest. */
    private void readRegex() {
      int startLine = line;
      int start = pos;
      pos++;
      boolean inClass = false;
      while (pos < n) {
        char c = s.charAt(pos);
        if (c == '\n') {
          break;
        }
        if (c == '\\') {
          pos += 2;
          continue;
        }
        pos++;
        if (c == '[') {
          inClass = true;
        } else if (c == ']') {
          inClass = false;
        } else if (c == '/' && !inClass) {
          while (pos < n && Character.isJavaIdentifierPart(s.charAt(pos))) {
            pos++;
          }
          break;
        }
      }
      pos = Math.min(pos, n);
      out.add(new Token(Type.REGEX, s.substring(start, pos), null, startLine));
    }
  }
}
