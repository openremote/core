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
 * Binding engine (docs/views.md, "Bindings"): reads the source value of every binding whose source endpoint changed
 * (`readPath` for sub paths such as `SelectedRow.id`), converts it from `SourceBaseType` to `TargetBaseType` and
 * delivers it: to a widget (collected, one `setProps` per widget per flush), to a data source parameter
 * (`Parameters.<name>`) or to a view parameter. Every delivery is also written to the store at the target endpoint,
 * so that chains of bindings propagate in the next pass (and cycles are cut by the store).
 *
 * A delivered value is the source value itself (conversions keep objects and arrays as they are, or produce a
 * primitive), so the target endpoint is compared by identity: a large DATATABLE value is never walked here. Only a write
 * into a sub path of the target (`writePath`, a new object every time) is compared structurally, so that a cycle of
 * such bindings can settle.
 */
import { convert, readPath } from '../core/base-types.js';
import type { BindingDefinition } from './document.js';
import { splitProperty } from './document.js';
import { endpointKey, type EndpointKey, type ValueStore } from './store.js';

export interface BindingTargets {
  /** Once per widget per flush with every property delivered in that flush (reserved layout properties included). */
  deliverWidget(widgetId: string, props: Record<string, unknown>): void;
  deliverData(sourceKey: string, parameter: string, value: unknown): void;
  deliverView(parameter: string, value: unknown): void;
}

export interface BindingReporter {
  conversionFailure(bindingId: string, reason: string): void;
  bindingProblem(bindingId: string, message: string): void;
  cycle(bindingIds: string[]): void;
}

interface CompiledBinding {
  def: BindingDefinition;
  sourceKey: EndpointKey;
  sourcePath: string;
  targetKey: EndpointKey;
  targetRoot: string;
  targetPath: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Immutable write of `value` at `path` inside `base` (objects are created along the way). */
export function writePath(base: unknown, path: string, value: unknown): unknown {
  const parts = path.split('.').filter(Boolean);
  if (parts.length === 0) return value;
  const [head, ...rest] = parts as [string, ...string[]];
  const obj = isRecord(base) ? base : {};
  return { ...obj, [head]: writePath(obj[head], rest.join('.'), value) };
}

export class BindingEngine {
  private bySource = new Map<EndpointKey, CompiledBinding[]>();
  private all: CompiledBinding[] = [];
  private pendingWidgets = new Map<string, Record<string, unknown>>();
  private readonly reportedFailures = new Set<string>();
  private readonly reportedProblems = new Set<string>();

  constructor(private readonly store: ValueStore, private readonly targets: BindingTargets,
    private readonly reporter: BindingReporter, private readonly viewRootId: () => string) {}

  get count(): number {
    return this.all.length;
  }

  setBindings(defs: readonly BindingDefinition[]): void {
    this.bySource = new Map();
    this.all = [];
    for (const def of defs) {
      const [sourceRoot, sourcePath] = splitProperty(def.SourceProperty);
      const [targetRoot, targetPath] = splitProperty(def.TargetProperty);
      const sourceId = def.SourceArea === 'Session' ? 'Session' : def.SourceArea === 'Location' ? 'Location' : def.SourceId;
      // The view area has one id (the root node); parameters are addressed by name only.
      const sourceKey = def.SourceArea === 'View' ? endpointKey('View', '', def.SourceProperty)
        : endpointKey(def.SourceArea, sourceId, sourceRoot);
      const targetKey = def.TargetArea === 'View' ? endpointKey('View', '', def.TargetProperty)
        : def.TargetArea === 'Data' ? endpointKey('Data', def.TargetId, def.TargetProperty)
          : endpointKey(def.TargetArea, def.TargetId, targetRoot);
      const compiled: CompiledBinding = {
        def, sourceKey, sourcePath: def.SourceArea === 'View' ? '' : sourcePath, targetKey, targetRoot, targetPath,
      };
      this.all.push(compiled);
      const list = this.bySource.get(sourceKey);
      if (list) list.push(compiled);
      else this.bySource.set(sourceKey, [compiled]);
    }
  }

  /** Marks every source endpoint that has a value, so that the next flush delivers all bound values. */
  pushAll(): void {
    for (const key of this.bySource.keys()) this.store.touch(key);
  }

  /** Bindings whose source is one of `keys` (used for reports). */
  bindingIdsFor(keys: Iterable<EndpointKey>): string[] {
    const ids = new Set<string>();
    for (const key of keys) for (const b of this.bySource.get(key) ?? []) ids.add(b.def.Id);
    return [...ids];
  }

  onPass(changed: ReadonlySet<EndpointKey>): void {
    for (const key of changed) {
      const list = this.bySource.get(key);
      if (!list) continue;
      const root = this.store.get(key);
      for (const b of list) this.deliver(b, root);
    }
  }

  onFlushEnd(): void {
    const pending = this.pendingWidgets;
    this.pendingWidgets = new Map();
    for (const [id, props] of pending) this.targets.deliverWidget(id, props);
  }

  onCycle(pending: ReadonlySet<EndpointKey>): void {
    this.reporter.cycle(this.bindingIdsFor(pending));
  }

  private problem(b: CompiledBinding, message: string): void {
    if (this.reportedProblems.has(b.def.Id)) return;
    this.reportedProblems.add(b.def.Id);
    this.reporter.bindingProblem(b.def.Id, message);
  }

  private deliver(b: CompiledBinding, root: unknown): void {
    const raw = b.sourcePath ? readPath(root, b.sourcePath) : root;
    // A missing sub path delivers null, so that the target is cleared rather than left stale.
    const source = raw === undefined ? null : raw;
    const result = convert(source, b.def.SourceBaseType, b.def.TargetBaseType);
    if (!result.ok) {
      if (!this.reportedFailures.has(b.def.Id)) {
        this.reportedFailures.add(b.def.Id);
        this.reporter.conversionFailure(b.def.Id, result.reason);
      }
      return;
    }
    const value = result.value;
    switch (b.def.TargetArea) {
      case 'UI': {
        const current = this.store.get(b.targetKey);
        const next = b.targetPath ? writePath(current, b.targetPath, value) : value;
        this.store.write(b.targetKey, next, b.targetPath ? 'deep' : 'identity');
        const props = this.pendingWidgets.get(b.def.TargetId) ?? {};
        props[b.targetRoot] = next;
        this.pendingWidgets.set(b.def.TargetId, props);
        break;
      }
      case 'Data': {
        const [root, name] = splitProperty(b.def.TargetProperty);
        if (root !== 'Parameters' || !name || name.includes('.')) {
          this.problem(b, `target "${b.def.TargetProperty}" of a data source must be Parameters.<name>`);
          return;
        }
        this.store.write(b.targetKey, value, 'identity');
        this.targets.deliverData(b.def.TargetId, name, value);
        break;
      }
      case 'View': {
        if (b.def.TargetId !== this.viewRootId()) {
          this.problem(b, `view target id "${b.def.TargetId}" is not the root node`);
          return;
        }
        this.store.write(b.targetKey, value, 'identity');
        this.targets.deliverView(b.def.TargetProperty, value);
        break;
      }
      default:
        this.problem(b, `target area ${b.def.TargetArea} cannot be written`);
    }
  }
}
