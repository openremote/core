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
 * Pure helpers of the export and import dialogs and of the builder's Dependencies tab (docs/packaging.md): grouping by
 * kind, bundle names, the wording of the import actions, the asset mapping, and the reading of a refused import.
 * No requests, no DOM.
 */
import { ApiError, describeError } from '../core/api.js';
import type { ExportRoot, ImportAction, ImportPlan, ImportPlanItem, ImportProblem } from '../core/types.js';
import { t, type StringKey } from '../ui/i18n.js';

/** The order of the groups (the server's order of `GET /dependencies`, then the bundle kinds). */
export const KIND_ORDER: readonly string[] = ['view', 'menu', 'widget', 'library', 'theme', 'state', 'localization', 'localizationKey', 'asset'];

/** Items grouped by `kind`, groups in `KIND_ORDER` (unknown kinds last, by name), items in their own order. */
export function groupByKind<T extends { kind: string }>(items: readonly T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(item.kind, [...(groups.get(item.kind) ?? []), item]);
  const rank = (k: string): number => {
    const i = KIND_ORDER.indexOf(k);
    return i < 0 ? KIND_ORDER.length : i;
  };
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

const GROUP_KEYS: Record<string, StringKey> = {
  view: 'pk.group.view', menu: 'pk.group.menu', widget: 'pk.group.widget', library: 'pk.group.library', theme: 'pk.group.theme',
  state: 'pk.group.state', localization: 'pk.group.localization', localizationKey: 'pk.group.localizationKey', asset: 'pk.group.asset',
};

/** The heading of a group ("Views", "Text keys", ...). */
export function groupLabel(kind: string): string {
  const key = GROUP_KEYS[kind];
  return key ? t(key) : kind;
}

/** `^[a-z0-9][a-z0-9-]{0,62}$` (docs/api.md, export body `name`). */
export const BUNDLE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const DEFAULT_BUNDLE_NAME = 'view-studio-bundle';

/** The proposed bundle name: the one root's name, else the server's default. */
export function defaultBundleName(roots: readonly ExportRoot[]): string {
  return roots.length === 1 && BUNDLE_NAME_PATTERN.test(roots[0]!.name) ? roots[0]!.name : DEFAULT_BUNDLE_NAME;
}

/** `kind:name`, the key of a root in the chooser. */
export const rootKey = (r: ExportRoot): string => `${r.kind}:${r.name}`;

export function rootOfKey(key: string): ExportRoot | undefined {
  const at = key.indexOf(':');
  if (at < 1) return undefined;
  const kind = key.slice(0, at);
  const name = key.slice(at + 1);
  return (kind === 'view' || kind === 'menu' || kind === 'widget' || kind === 'theme' || kind === 'state') && name ? { kind, name } : undefined;
}

/** A size for people: bytes, KiB, MiB. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return t('pk.bytes', { n: Math.max(0, Math.round(bytes || 0)) });
  if (bytes < 1024 * 1024) return t('pk.kib', { n: (bytes / 1024).toFixed(1) });
  return t('pk.mib', { n: (bytes / (1024 * 1024)).toFixed(1) });
}

/** An OpenRemote asset id (docs/api.md, asset mapping): 22 letters and digits. */
export const ASSET_ID_PATTERN = /^[0-9A-Za-z]{22}$/;

/** How an import action is shown: a word, a sentence and a tone (the chip's colour class; the word carries the meaning). */
export interface ActionInfo { label: string; text: string; tone: 'good' | 'info' | 'muted' | 'warn' | 'bad' }

export function actionInfo(item: Pick<ImportPlanItem, 'action' | 'kind' | 'added' | 'changed' | 'kept' | 'created'>): ActionInfo {
  switch (item.action as ImportAction) {
    case 'CREATE': return { label: t('imp.action.CREATE'), text: t('imp.actionText.CREATE'), tone: 'good' };
    case 'UPDATE': return { label: t('imp.action.UPDATE'), text: t('imp.actionText.UPDATE'), tone: 'info' };
    case 'SKIP': return { label: t('imp.action.SKIP'), text: t('imp.actionText.SKIP'), tone: 'muted' };
    case 'SAME': return { label: t('imp.action.SAME'), text: t('imp.actionText.SAME'), tone: 'muted' };
    case 'MERGE': return {
      label: t('imp.action.MERGE'),
      text: t(item.created ? 'imp.actionText.MERGE_NEW' : 'imp.actionText.MERGE', { added: item.added ?? 0, changed: item.changed ?? 0, kept: item.kept ?? 0 }),
      tone: 'info',
    };
    case 'CONFLICT': return { label: t('imp.action.CONFLICT'), text: t(item.kind === 'library' ? 'imp.actionText.CONFLICT_LIBRARY' : 'imp.actionText.CONFLICT'), tone: 'bad' };
    case 'FORBIDDEN': return { label: t('imp.action.FORBIDDEN'), text: t('imp.actionText.FORBIDDEN'), tone: 'bad' };
    default: return { label: String(item.action), text: '', tone: 'muted' };
  }
}

/** The number of items per action (the result summary), in a fixed order. */
export function actionCounts(items: readonly ImportPlanItem[]): Array<[string, number]> {
  const order = ['CREATE', 'UPDATE', 'MERGE', 'SAME', 'SKIP', 'CONFLICT', 'FORBIDDEN'];
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.action, (counts.get(i.action) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => {
    const ra = order.indexOf(a);
    const rb = order.indexOf(b);
    return (ra < 0 ? order.length : ra) - (rb < 0 ? order.length : rb);
  });
}

/** True for a file the dialog accepts as a bundle: a `.zip` name or a ZIP content type (the browser never opens it). */
export function isZipFile(file: Pick<File, 'name' | 'type'>): boolean {
  return /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
}

/** What a failed import call says: a message plus the plan's lists when a refused import carries them. */
export interface ImportFailure {
  status: number;
  message: string;
  items: ImportPlanItem[];
  problems: ImportProblem[];
}

export function importFailureOf(e: unknown, phase: 'plan' | 'import'): ImportFailure {
  const status = e instanceof ApiError ? e.status : 0;
  const body = e instanceof ApiError ? e.body : undefined;
  const items = Array.isArray(body?.['items']) ? (body['items'] as unknown[]).filter(isItem) : [];
  const problems = Array.isArray(body?.['problems']) ? (body['problems'] as unknown[]).filter(isProblem) : [];
  const detail = e instanceof ApiError ? e.message : describeError(e);
  let message: string;
  switch (status) {
    case 400: message = phase === 'plan' && items.length === 0 ? t('imp.err.notBundle', { message: detail }) : t('imp.err.invalid', { message: detail }); break;
    case 403: message = t('imp.err.forbidden'); break;
    case 409: message = t('imp.err.conflict'); break;
    case 413: message = t('imp.err.tooLarge', { message: detail }); break;
    default: message = describeError(e);
  }
  return { status, message, items, problems };
}

function isItem(x: unknown): x is ImportPlanItem {
  return typeof x === 'object' && x !== null && typeof (x as ImportPlanItem).kind === 'string' && typeof (x as ImportPlanItem).name === 'string';
}

function isProblem(x: unknown): x is ImportProblem {
  return typeof x === 'object' && x !== null && typeof (x as ImportProblem).message === 'string';
}

/** The views an import wrote (links of the result summary). */
export function importedViews(plan: Pick<ImportPlan, 'items'>): string[] {
  return plan.items.filter((i) => i.kind === 'view' && (i.action === 'CREATE' || i.action === 'UPDATE')).map((i) => i.name);
}

/** The mapping of the asset table as sent: only ids of the bundle, only valid target ids. */
export function cleanMapping(mapping: Readonly<Record<string, string>>, bundleIds: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of bundleIds) {
    const to = mapping[id]?.trim();
    if (to && ASSET_ID_PATTERN.test(to)) out[id] = to;
  }
  return out;
}
