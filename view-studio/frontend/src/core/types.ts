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

/** JSON shapes of the View Studio REST API (docs/api.md). */

export type BaseType = 'STRING' | 'NUMBER' | 'BOOLEAN' | 'DATETIME' | 'DATATABLE' | 'JSON' | 'ANY';
export const BASE_TYPES: readonly BaseType[] = ['STRING', 'NUMBER', 'BOOLEAN', 'DATETIME', 'DATATABLE', 'JSON', 'ANY'];

/**
 * `columns`: the column editor of the View Builder for a JSON list of table columns; `menu` (STRING only): a picker
 * of the realm's menus, a text box when the session may not list them (docs/widgets.md).
 */
export type PropertyEditor = 'text' | 'number' | 'toggle' | 'color' | 'select' | 'code' | 'columns' | 'menu' | 'state' | 'theme';
/**
 * `state` (STRING only): a state definition name; `theme` (STRING only): a theme name (docs/presentation.md; the
 * View Builder shows a picker for each).
 */
export const PROPERTY_EDITORS: readonly PropertyEditor[] = ['text', 'number', 'toggle', 'color', 'select', 'code', 'columns', 'menu', 'state', 'theme'];

export interface PropertyDefinition {
  baseType: BaseType;
  isBindingTarget?: boolean;
  isBindingSource?: boolean;
  defaultValue?: unknown;
  localizable?: boolean;
  editor?: PropertyEditor;
  options?: unknown[];
  /**
   * Every string of the value (at any depth of a JSON value) names an object of this kind (STRING or JSON only;
   * docs/packaging.md, "References"): it is a dependency, packed by export and checked by the builder (states, themes).
   */
  references?: PropertyReferenceKind;
}

export type PropertyReferenceKind = 'view' | 'menu' | 'theme' | 'state';
export const PROPERTY_REFERENCE_KINDS: readonly PropertyReferenceKind[] = ['view', 'menu', 'theme', 'state'];

export interface WidgetManifest {
  name: string;
  displayName: string;
  category: string;
  icon?: string;
  isContainer?: boolean;
  isFlexContainer?: boolean;
  defaultSize?: { width: number; height: number };
  properties: Record<string, PropertyDefinition>;
  events: string[];
  services: string[];
  /**
   * Localization keys the widget's code builds at run time (exact keys, or `prefix.*` for every key starting with
   * `prefix.`); keys passed as literals to `ctx.t('...')` are found without it (docs/packaging.md, "References").
   */
  localizationKeys?: string[];
}

export type WidgetStatus = 'DRAFT' | 'PUBLISHED' | 'DEPRECATED';

export interface WidgetSummary {
  id: string;
  realm: string;
  name: string;
  displayName: string;
  category?: string;
  icon?: string;
  isBuiltin: boolean;
  isContainer: boolean;
  version: number;
  status: WidgetStatus;
  dependencies: string[];
  revision: number;
  hasDraft: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
  publishedAt?: string;
  publishedBy?: string;
}

export interface WidgetSources {
  code: string;
  css: string;
  /** The server stores and returns the manifest as JSON; its shape is checked by the server, not trusted here. */
  manifest: unknown;
}

export interface Widget extends WidgetSummary {
  published?: WidgetSources;
  draft?: WidgetSources;
}

export interface NewWidget {
  name: string;
  displayName: string;
  category?: string;
  icon?: string;
  code: string;
  css?: string;
  manifest: unknown;
}

export interface DraftChange {
  revision: number;
  displayName?: string;
  category?: string;
  icon?: string;
  code?: string;
  css?: string;
  manifest?: unknown;
}

export type LibraryFormat = 'ESM' | 'UMD' | 'CSS';

export interface Library {
  id: string;
  realm: string;
  packageName: string;
  version: string;
  format: LibraryFormat;
  entryFile: string;
  contentType: string;
  sha256: string;
  sizeBytes: number;
  url: string;
  usedByWidgets: string[];
  createdAt: string;
  createdBy?: string;
}

export interface ImportMap {
  imports: Record<string, string>;
  styles: Record<string, string>;
  scripts: Record<string, string>;
}

export interface InfoLimits {
  widgetCodeBytes: number;
  widgetCssBytes: number;
  manifestBytes: number;
  viewContentBytes: number;
  libraryFileBytes: number;
  libraryRealmBytes: number;
  widgetsPerRealm: number;
  viewsPerRealm: number;
}

export interface Info {
  name: string;
  version: string;
  schemaVersion: number;
  realm: string;
  limits: InfoLimits;
  permissions: { read: boolean; writeViews: boolean; writeWidgets: boolean };
}

export type ViewType = 'PAGE' | 'LAYOUT' | 'DIALOG';

export interface ViewSummary {
  id: string;
  realm: string;
  name: string;
  displayName: string;
  description?: string;
  viewType: ViewType;
  layoutViewId?: string;
  /** A page in a layout inherits the layout's theme (default true; docs/presentation.md, "How a theme is chosen"). */
  useLayoutTheme?: boolean;
  /** The view's own theme (docs/presentation.md, "Themes"). */
  themeId?: string;
  version: number;
  status: 'DRAFT' | 'PUBLISHED';
  revision: number;
  hasPreview: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
  publishedAt?: string;
  publishedBy?: string;
}

/** A declared view parameter (docs/api.md, Views, Parameters). */
export interface ViewParameterDefinition {
  baseType: BaseType;
  default?: unknown;
  required?: boolean;
}

/** Full view object: summary plus `parameters` and `content` (the content shape is checked by the runtime). */
export interface ViewDetail extends ViewSummary {
  parameters: Record<string, ViewParameterDefinition>;
  content: unknown;
}

/** `POST /views` (docs/api.md, Views). */
export interface NewView {
  name: string;
  displayName: string;
  description?: string;
  viewType?: ViewType;
  parameters?: Record<string, ViewParameterDefinition>;
  content?: unknown;
}

/** `PUT /views/{id}`: absent members stay unchanged. */
export interface ViewChange {
  revision: number;
  displayName?: string;
  description?: string;
  viewType?: ViewType;
  parameters?: Record<string, ViewParameterDefinition>;
  content?: unknown;
  /** The layout of a page; `""` removes it (docs/api.md, Views). */
  layoutViewId?: string;
  /** The view's own theme (docs/presentation.md, "Themes"); `""` clears it. */
  themeId?: string;
  /** A page in a layout inherits the layout's theme (docs/presentation.md, "How a theme is chosen"). */
  useLayoutTheme?: boolean;
}

/**
 * The runtime read of a view (`GET /views/by-name/{name}/runtime`, docs/navigation.md, "Layouts and the view slot"): the full view plus, when it
 * names a layout, the layout's id and name.
 */
export interface RuntimeViewDetail extends ViewDetail {
  layout?: { id: string; name: string };
  /** The view's own theme in the short form (docs/presentation.md, "Themes"), when it has `themeId`. */
  theme?: ThemeRef;
}

/** A theme in the short form of the runtime reads (`GET /themes/default`, the runtime view read). */
export interface ThemeRef {
  id: string;
  name: string;
  revision?: number;
  tokens: Record<string, string>;
}

/** An entry of `GET /themes` (docs/presentation.md, "Themes"; no tokens). */
export interface ThemeSummary {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
  tokenCount?: number;
  usedBy?: number;
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
}

/** `GET /themes/{id}`, `GET /themes/by-name/{name}`: the full theme (docs/api.md, Themes). */
export interface ThemeDetail extends ThemeSummary {
  revision: number;
  tokens: Record<string, string>;
}

/** `POST /themes`. */
export interface NewTheme {
  name: string;
  displayName: string;
  description?: string;
  tokens?: Record<string, string>;
  isDefault?: boolean;
}

/** `PUT /themes/{id}`: absent members stay unchanged; `tokens` replaces the whole map, `description: ""` clears it. */
export interface ThemeChange {
  revision: number;
  displayName?: string;
  description?: string;
  tokens?: Record<string, string>;
  isDefault?: boolean;
}

/** A view that uses a theme (the `usedBy` list of a 409 `IN_USE` answer). */
export interface ThemeUser {
  id: string;
  name: string;
  displayName: string;
}

/** An entry of `GET /states` without `full` (docs/presentation.md, "State definitions"): no rules, a rule count. */
export interface StateSummary {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  baseType: 'NUMBER' | 'STRING' | 'BOOLEAN';
  ruleCount?: number;
  /** The number of views that use the definition (list only, not with `full=true`). */
  usedBy?: number;
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
}

/** The full stored state definition (the rules' shape is checked by `src/presentation/state-model.ts`). */
export interface StateDetail extends StateSummary {
  revision: number;
  rules: unknown[];
}

/** `POST /states`. */
export interface NewState {
  name: string;
  displayName: string;
  description?: string;
  baseType: 'NUMBER' | 'STRING' | 'BOOLEAN';
  rules: unknown[];
}

/** `PUT /states/{id}`: absent members stay unchanged. */
export interface StateChange {
  revision: number;
  displayName?: string;
  description?: string;
  baseType?: 'NUMBER' | 'STRING' | 'BOOLEAN';
  rules?: unknown[];
}

/** One stored text (docs/presentation.md, "Layers and lookup"): the value and an optional note for translators. */
export interface LocaleEntry {
  value: string;
  context?: string;
}

/** An entry of `GET /localization`. */
export interface LocaleInfo {
  locale: string;
  keys: number;
  revision: number;
  updatedAt?: string;
  updatedBy?: string;
  readOnly: boolean;
}

/** `GET /localization/{locale}`, and the answer of `PUT` and `PATCH`. */
export interface LocaleDetail {
  locale: string;
  revision: number;
  readOnly: boolean;
  tokens: Record<string, LocaleEntry>;
  /** `system` only: the locale whose lookup the layer is for (`default`: the English texts). */
  requested?: string;
  /** `system` only: the languages with a shipped translation of the system texts. */
  translations?: string[];
}

/** `PATCH /localization/{locale}`: `remove` is applied first, then `set`; revision 0 creates the row. */
export interface LocalePatch {
  revision: number;
  set?: Record<string, LocaleEntry>;
  remove?: string[];
}

/** `GET /localization/effective` (docs/presentation.md, "Layers and lookup"). */
export interface EffectiveLocalization {
  requested: string;
  resolved: string;
  tokens: Record<string, string>;
  locales: string[];
}

export type MenuLinkType = 'VIEW' | 'MENU' | 'HYPERLINK';

/** One item of an effective menu (docs/navigation.md, "Role filtering"); `allowedRoles` never appears in it. */
export interface EffectiveMenuItem {
  id: string;
  label: string;
  icon?: string;
  linkType: MenuLinkType;
  destination?: string;
  params?: Record<string, string | number | boolean>;
  isDefault?: boolean;
  target?: '_self' | '_blank';
  items?: EffectiveMenuItem[];
}

/** `GET /menus/{name}/effective`: the menu as the caller may see it (docs/navigation.md, "Role filtering"). */
export interface EffectiveMenu {
  name: string;
  label?: string;
  icon?: string;
  defaultItemId?: string;
  items: EffectiveMenuItem[];
}

/** `GET /menus` list item (docs/navigation.md, "Menus"): the stored menu without `items` (so without an item count). */
export interface MenuSummary {
  id: string;
  realm?: string;
  name: string;
  label?: string;
  icon?: string;
  allowedRoles?: string[];
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
  /** Items at every depth (list only). */
  itemCount?: number;
  /** The number of views and menus that reference the menu (list only). */
  usedBy?: number;
}

/** `GET /menus/{id}` (W): the stored menu with its items (docs/api.md, Menus, Full object). */
export interface MenuDetail extends MenuSummary {
  allowedRoles: string[];
  revision: number;
  /** Stored items as sent (shape checked by the editor's model, `src/menus/model.ts`). */
  items: unknown[];
}

/** `POST /menus`. */
export interface NewMenu {
  name: string;
  label?: string;
  icon?: string;
  allowedRoles?: string[];
  items?: unknown[];
}

/** `PUT /menus/{id}`: absent members stay unchanged, `""` clears `label` / `icon`; the name cannot change. */
export interface MenuChange {
  revision: number;
  label?: string;
  icon?: string;
  allowedRoles?: string[];
  items?: unknown[];
}

/** A client role of the realm (`GET /api/{realm}/user/{realm}/openremote/roles`, verified on 1.36.0). */
export interface RoleInfo {
  id?: string;
  name: string;
  description?: string;
  composite?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Packaging (docs/packaging.md, docs/api.md "Dependencies and usage", "Export and import")

/** The object kinds of the reference model (docs/packaging.md, "References"). */
export type ObjectKind = 'view' | 'widget' | 'library' | 'menu' | 'theme' | 'state' | 'localizationKey' | 'asset';

/** One object of the closure that references an item, with where (at most 20 paths). */
export interface DependencyVia {
  kind: string;
  name: string;
  paths?: string[];
}

/** An item of `GET /dependencies`. `missing` is absent for assets. */
export interface DependencyItem {
  kind: string;
  ref: string;
  displayName?: string;
  viewType?: string;
  status?: string;
  version?: number;
  builtin?: boolean;
  format?: string;
  locales?: string[];
  missing?: boolean;
  role?: string;
  via: DependencyVia[];
}

/** `GET /dependencies?kind=&ref=&deep=` (R). */
export interface DependencyAnswer {
  root: { kind: string; name: string };
  items: DependencyItem[];
  missingCount: number;
}

/** A user of an object (`GET /usage`, and the `usedBy` of a 409 `IN_USE`). */
export interface UsageUser {
  kind: string;
  id?: string;
  name: string;
  displayName?: string;
  viewType?: string;
  status?: string;
  builtin?: boolean;
  role?: string;
  paths?: string[];
}

/** `GET /usage?kind=&ref=` (R). */
export interface UsageAnswer {
  target: { kind: string; ref: string; exists?: boolean };
  usedBy: UsageUser[];
  count: number;
}

/** A root of an export (`roots` of `POST /export`). */
export interface ExportRoot {
  kind: 'view' | 'menu' | 'widget' | 'theme' | 'state';
  name: string;
}

/** The body of `POST /export/plan` and `POST /export` (W). */
export interface ExportRequest {
  roots: ExportRoot[];
  includeDependencies?: boolean;
  localization?: 'used' | 'all';
  name?: string;
}

export interface ExportPlanItem {
  kind: string;
  name: string;
  sizeBytes: number;
  builtin?: boolean;
}

/** A built-in widget a bundle needs (never packed; its libraries are packed as `library` items). */
export interface ExportBuiltin {
  name: string;
  version?: number;
  libraries?: string[];
}

/** `requires.builtins[]` of an import plan: now, and after this import. */
export interface ImportBuiltin extends ExportBuiltin {
  /** Published in this realm now. */
  present?: boolean;
  presentVersion?: number | null;
  /** Published after this import (the import's built-in sync, predicted). */
  presentAfterImport?: boolean;
  /** The `package@version` list it is (or will be) published against after the import. */
  librariesAfterImport?: string[];
  /** Its bare imports that still do not resolve after the import (`["echarts"]`). */
  missingAfterImport?: string[];
}

/** `POST /export/plan` (W). */
export interface ExportPlan {
  items: ExportPlanItem[];
  /** `builtins[].libraries`: the `package@version` list the built-in is published against in the source. */
  requires: { builtins: ExportBuiltin[]; assets: Array<{ id: string; usedBy?: string[] }>; roles: string[] };
  problems: Array<{ kind: string; ref: string; message: string }>;
  totalBytes: number;
}

export type ImportMode = 'skip' | 'overwrite' | 'fail';
export type ImportAction = 'CREATE' | 'UPDATE' | 'SKIP' | 'SAME' | 'MERGE' | 'CONFLICT' | 'FORBIDDEN';

/** The query of `POST /import/plan` and `POST /import`: `asset` maps a bundle asset id to an asset of this realm. */
export interface ImportOptions {
  mode?: ImportMode;
  publish?: boolean;
  /** Bundle asset id to target asset id (sent as repeated `asset=<bundleId>:<targetId>`). */
  assets?: Record<string, string>;
}

export interface ImportPlanItem {
  kind: string;
  name: string;
  action: ImportAction | string;
  existing?: { id: string; revision: number };
  /** Views: whether the import publishes the view. */
  publish?: boolean;
  /** Localization items. */
  added?: number;
  changed?: number;
  same?: number;
  kept?: number;
  created?: boolean;
}

export interface ImportProblem {
  severity: 'error' | 'warning' | string;
  kind?: string;
  ref?: string;
  path?: string;
  message: string;
}

/** `POST /import/plan` (W); the answer of `POST /import` adds `imported: true`. */
export interface ImportPlan {
  bundle?: { formatVersion?: number; createdAt?: string; generator?: { name?: string; version?: string; schemaVersion?: number } };
  items: ImportPlanItem[];
  requires: {
    builtins: ImportBuiltin[];
    assets: Array<{ id: string; mappedTo?: string; usedBy?: string[] }>;
    roles: string[];
  };
  problems: ImportProblem[];
  canImport: boolean;
  imported?: boolean;
}

/** An OpenRemote asset as the asset pickers show it (`POST /api/{realm}/asset/query`). */
export interface AssetInfo {
  id: string;
  name: string;
  type?: string;
}

/** Defaults used until `/info` has answered (the values of docs/api.md). */
export const DEFAULT_LIMITS: InfoLimits = {
  widgetCodeBytes: 1048576,
  widgetCssBytes: 262144,
  manifestBytes: 65536,
  viewContentBytes: 2097152,
  libraryFileBytes: 10485760,
  libraryRealmBytes: 209715200,
  widgetsPerRealm: 2000,
  viewsPerRealm: 5000,
};

export const NAME_PATTERN = /^[a-z][a-z0-9-]{2,62}$/;
export const PROPERTY_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,62}$/;
export const EVENT_NAME_PATTERN = /^[A-Z][A-Za-z0-9]{0,62}$/;
export const ICON_PATTERN = /^[a-z0-9-]{1,60}$/;
