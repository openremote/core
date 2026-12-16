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

/**
 * Monaco editor, loaded lazily (dynamic import from code-editor.ts) so that the shells stay small. Only the editor
 * core, the editor features and the three languages we need are bundled; the workers are bundled locally by Vite
 * (`?worker`), so the IDE works without internet access.
 */
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/css/register';
import * as monaco from 'monaco-editor/editor/editor.api';
import { cssDefaults } from 'monaco-editor/languages/features/css/register';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';
import { javascriptDefaults, ModuleKind, ScriptTarget } from 'monaco-editor/languages/features/typescript/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import CssWorker from 'monaco-editor/languages/features/css/css.worker?worker';
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker';
// The complete editor CSS as text, adopted into the editor's shadow root (document styles do not reach it).
import monacoCss from 'monaco-editor-css?inline';
import { MANIFEST_SCHEMA, MANIFEST_SCHEMA_URI } from '../core/manifest-schema.js';
import { WIDGET_TYPINGS } from './widget-typings.js';

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    switch (label) {
      case 'json': return new JsonWorker();
      case 'css': case 'scss': case 'less': return new CssWorker();
      case 'typescript': case 'javascript': return new TsWorker();
      default: return new EditorWorker();
    }
  },
};

jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: false,
  enableSchemaRequest: false,
  schemaValidation: 'error',
  schemas: [{ uri: MANIFEST_SCHEMA_URI, fileMatch: ['**/manifest.json', '*manifest.json'], schema: MANIFEST_SCHEMA }],
});

// Syntax errors are reported (the server cannot check syntax); type checking is off because widget code is
// plain JavaScript that imports uploaded libraries without type information.
javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
javascriptDefaults.setCompilerOptions({
  target: ScriptTarget.ESNext,
  module: ModuleKind.ESNext,
  allowJs: true,
  checkJs: false,
  allowNonTsExtensions: true,
});
javascriptDefaults.addExtraLib(WIDGET_TYPINGS, 'file:///node_modules/@types/view-studio/index.d.ts');
cssDefaults.setOptions({ validate: true });

let sheet: CSSStyleSheet | undefined;

/** The editor CSS as a constructable stylesheet (shared by all editor instances). */
export function editorStyleSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(monacoCss);
  }
  return sheet;
}

export { monaco };
