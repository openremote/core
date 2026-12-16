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
 * What the model and the validator know about the world outside the document: widget manifests by type, the view
 * parameters, the data source type descriptors, the conversion matrix and the realm.
 */
import { conversion as defaultConversion, type BaseType, type Conversion } from '../../core/base-types.js';
import type { WidgetManifest } from '../../core/types.js';
import type { ParameterDefs, SourceType } from './content.js';
import type { DependencyKnowledge } from './dependencies.js';
import { DATA_SOURCE_TYPES, type DataSourceTypeDescriptor, type KnownView } from './data-sources.js';

export interface Catalog {
  /**
   * Published widget manifests by widget type. Held by reference: a builder may add manifests to the same map or
   * object as their modules load, and documents created earlier see them.
   */
  widgets: ReadonlyMap<string, WidgetManifest> | Readonly<Record<string, WidgetManifest>>;
  /**
   * Declared view parameters. Only used when the validator is given raw content; a `ViewDocument` carries its own
   * parameters (`setParameters`), which take precedence.
   */
  parameters?: ParameterDefs;
  dataSourceTypes: Readonly<Record<SourceType, DataSourceTypeDescriptor>>;
  conversion: (from: BaseType, to: BaseType) => Conversion;
  /** Realm of the view, for the `CUSTOM_REST` path rule; optional. */
  realm?: string;
  /** The type of the view (rules 19 and 20); optional. */
  viewType?: string;
  /**
   * The realm's views by name, as far as the builder knows them (for `NAVIGATE`: target parameters, rule 18).
   * Held by reference, like `widgets`.
   */
  views?: Readonly<Record<string, KnownView>>;
  /**
   * What the realm knows for rules 22 to 24 (docs/presentation.md, "Builder warnings"), asked at every validation: text keys of
   * `default` and `system`, state definition names, theme ids and names. Absent, or a member absent: that rule is
   * silent (nothing is known yet).
   */
  presentation?: () => PresentationKnowledge | undefined;
  /** The view's own display name (may contain `[[key]]`, rule 22) and theme id (rule 24). */
  view?: { displayName?: string; themeId?: string };
  /**
   * The deep dependencies of the saved view (`GET /dependencies`, rule 25), asked at every validation. Absent: the
   * rule is silent.
   */
  dependencies?: () => DependencyKnowledge | undefined;
}

/** The realm's texts, state definitions and themes as far as the builder has read them (rules 22 to 24). */
export interface PresentationKnowledge {
  /** Keys of the `default` and `system` layers. */
  keys?: ReadonlySet<string> | readonly string[];
  stateNames?: ReadonlySet<string> | readonly string[];
  themeIds?: ReadonlySet<string> | readonly string[];
  themeNames?: ReadonlySet<string> | readonly string[];
}

export interface CatalogInput {
  widgets: Catalog['widgets'] | readonly WidgetManifest[];
  parameters?: ParameterDefs;
  dataSourceTypes?: Catalog['dataSourceTypes'];
  conversion?: Catalog['conversion'];
  realm?: string;
  viewType?: string;
  views?: Readonly<Record<string, KnownView>>;
  presentation?: Catalog['presentation'];
  view?: Catalog['view'];
  dependencies?: Catalog['dependencies'];
}

/** A catalog with the standard data source table and conversion matrix. */
export function createCatalog(input: CatalogInput): Catalog {
  const widgets = Array.isArray(input.widgets)
    ? new Map((input.widgets as readonly WidgetManifest[]).map((m) => [m.name, m]))
    : input.widgets as Catalog['widgets'];
  const catalog: Catalog = {
    widgets,
    dataSourceTypes: input.dataSourceTypes ?? DATA_SOURCE_TYPES,
    conversion: input.conversion ?? defaultConversion,
  };
  if (input.parameters !== undefined) catalog.parameters = input.parameters;
  if (input.realm !== undefined) catalog.realm = input.realm;
  if (input.viewType !== undefined) catalog.viewType = input.viewType;
  if (input.views !== undefined) catalog.views = input.views;
  if (input.presentation !== undefined) catalog.presentation = input.presentation;
  if (input.view !== undefined) catalog.view = input.view;
  if (input.dependencies !== undefined) catalog.dependencies = input.dependencies;
  return catalog;
}

/** The manifest of a widget type, or undefined when the catalog does not know it. */
export function manifestOf(catalog: Pick<Catalog, 'widgets'>, type: string): WidgetManifest | undefined {
  const w = catalog.widgets;
  if (w instanceof Map) return w.get(type);
  const rec = w as Readonly<Record<string, WidgetManifest>>;
  return Object.prototype.hasOwnProperty.call(rec, type) ? rec[type] : undefined;
}

export function sourceTypeOf(catalog: Pick<Catalog, 'dataSourceTypes'>, type: string): DataSourceTypeDescriptor | undefined {
  const t = catalog.dataSourceTypes as Readonly<Record<string, DataSourceTypeDescriptor>>;
  return Object.prototype.hasOwnProperty.call(t, type) ? t[type] : undefined;
}
