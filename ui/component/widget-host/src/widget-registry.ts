/*
 * Copyright 2026, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import manager from "@openremote/core";
import { WIDGET_API_VERSION, type WidgetManifest } from "@openremote/widget-api";
import { i18next } from "@openremote/or-translate";
import type { InitOptions } from "i18next";

/** Why a widget type cannot be shown. */
export enum WidgetLoadErrorCode {
  NOT_INSTALLED = "notInstalled",
  INVALID_MANIFEST = "invalidManifest",
  INCOMPATIBLE = "incompatible",
  LOAD_FAILED = "loadFailed",
}

export class WidgetLoadError extends Error {
  constructor(
    public readonly code: WidgetLoadErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "WidgetLoadError";
  }
}

interface RegisteredWidget {
  manifest: WidgetManifest;
  baseUrl: URL;
  modules: Map<string, Promise<void>>;
}

/** A widget list: manifest paths, relative to the list. */
export interface WidgetIndex {
  widgets: string[];
}

/** Decides whether a widget type can be shown, for example in the realm the app shows. */
export type WidgetFilter = (manifest: WidgetManifest) => boolean;

/**
 * Checks a caret range such as `^0.1.0` against a version, following npm's rules for 0.x versions.
 * Other range forms are rejected.
 */
export function satisfiesCaretRange(version: string, range: string): boolean {
  const parse = (v: string) => v.split("-")[0].split(".").map(Number);
  if (!range.startsWith("^")) {
    return false;
  }
  const [maj, min, pat] = parse(version);
  const [rMaj, rMin, rPat] = parse(range.substring(1));
  if ([maj, min, pat, rMaj, rMin, rPat].some((n) => Number.isNaN(n))) {
    return false;
  }
  if (maj !== rMaj) {
    return false;
  }
  if (rMaj === 0 && min !== rMin) {
    return false;
  }
  return min > rMin || (min === rMin && pat >= rPat);
}

/**
 * Keeps the widget types a host can show. Manifests are read up front; a widget's module is loaded
 * the first time the widget is shown.
 */
export class WidgetRegistry {
  protected widgets = new Map<string, RegisteredWidget>();

  /** Settles when the manifests of every {@link loadIndex} call so far are registered. */
  public ready: Promise<void> = Promise.resolve();

  /** Picks the widget types an editor offers for new widgets; dashboards keep showing the others. */
  public filter?: WidgetFilter;

  /**
   * Reads a widget list and registers each manifest in it. Lists are registered in the order of the calls, so a
   * later list replaces a widget type of an earlier one with the same id. A manifest that cannot be registered is
   * logged and left out, and so is a list that cannot be read.
   */
  public loadIndex(url: string | URL): Promise<void> {
    const indexUrl = new URL(url, document.baseURI);
    const manifests = this.readIndex(indexUrl);
    const previous = this.ready;
    this.ready = (async () => {
      const results = await manifests;
      await previous;
      results.forEach((result) => {
        try {
          this.register(result);
        } catch (e) {
          console.error(e);
        }
      });
    })();
    return this.ready;
  }

  /**
   * Reads and registers the manifest at the given URL. The widget's module and translations must be
   * served from the manifest's directory.
   */
  public async addManifest(url: string | URL): Promise<WidgetManifest> {
    const widget = await this.readManifest(new URL(url, document.baseURI));
    this.register(widget);
    return widget.manifest;
  }

  public getManifest(id: string): WidgetManifest | undefined {
    return this.widgets.get(id)?.manifest;
  }

  public getManifests(): WidgetManifest[] {
    return [...this.widgets.values()].map((w) => w.manifest);
  }

  /** Whether an editor offers the widget type for new widgets, as the {@link filter} decides. */
  public isOffered(id: string): boolean {
    const manifest = this.getManifest(id);
    return !!manifest && (this.filter?.(manifest) ?? true);
  }

  /** Loads the widget's module and translations once, and resolves to its manifest when its element is defined. */
  public async load(id: string): Promise<WidgetManifest> {
    const widget = this.get(id);
    await this.importModule(widget, widget.manifest.module, widget.manifest.element);
    return widget.manifest;
  }

  /** Loads the module that defines the widget's settings element, for an editor. */
  public async loadSettings(id: string): Promise<WidgetManifest> {
    const widget = this.get(id);
    const { settingsModule, module, settingsElement } = widget.manifest;
    if (settingsElement) {
      await this.importModule(widget, settingsModule ?? module, settingsElement);
    }
    return widget.manifest;
  }

  protected async readIndex(indexUrl: URL): Promise<RegisteredWidget[]> {
    let index: WidgetIndex;
    try {
      const response = await fetch(indexUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      index = await response.json();
    } catch (e) {
      console.error(`Widget list ${indexUrl} could not be read`, e);
      return [];
    }
    const results = await Promise.allSettled(index.widgets.map((path) => this.readManifest(new URL(path, indexUrl))));
    return results.flatMap((result) => {
      if (result.status === "rejected") {
        console.error(result.reason);
        return [];
      }
      return [result.value];
    });
  }

  protected async readManifest(manifestUrl: URL): Promise<RegisteredWidget> {
    let manifest: WidgetManifest;
    try {
      const response = await fetch(manifestUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      manifest = await response.json();
    } catch (e) {
      throw new WidgetLoadError(WidgetLoadErrorCode.NOT_INSTALLED, `Widget manifest ${manifestUrl} could not be read`, {
        cause: e,
      });
    }
    const baseUrl = new URL(".", manifestUrl);
    this.validate(manifest, baseUrl);
    return { manifest, baseUrl, modules: new Map() };
  }

  /** Registers a widget type, replacing one with the same id; another type that uses one of its tags is an error. */
  protected register(widget: RegisteredWidget) {
    const { id, element, settingsElement } = widget.manifest;
    const tags = [element, settingsElement].filter(Boolean);
    const clash = [...this.widgets.values()].find(
      ({ manifest }) =>
        manifest.id !== id && [manifest.element, manifest.settingsElement].some((tag) => tag && tags.includes(tag))
    );
    if (clash) {
      throw new WidgetLoadError(
        WidgetLoadErrorCode.INVALID_MANIFEST,
        `Widget "${id}" uses an element tag of widget "${clash.manifest.id}"`
      );
    }
    const replaced = this.widgets.get(id);
    if (replaced) {
      console.warn(`Widget "${id}" from ${widget.baseUrl} replaces the one from ${replaced.baseUrl}`);
    }
    this.widgets.set(id, widget);
  }

  protected get(id: string): RegisteredWidget {
    const widget = this.widgets.get(id);
    if (!widget) {
      throw new WidgetLoadError(WidgetLoadErrorCode.NOT_INSTALLED, `Widget type "${id}" is not installed`);
    }
    return widget;
  }

  protected async importModule(widget: RegisteredWidget, path: string, tag: string) {
    const { manifest, baseUrl, modules } = widget;
    if (!modules.has(path)) {
      const url = this.resolve(baseUrl, path).href;
      modules.set(
        path,
        Promise.all([import(/* webpackIgnore: true */ url), i18next.loadNamespaces(manifest.id)]).then()
      );
    }
    try {
      await modules.get(path);
    } catch (e) {
      throw new WidgetLoadError(WidgetLoadErrorCode.LOAD_FAILED, `Widget "${manifest.id}" failed to load`, {
        cause: e,
      });
    }
    if (!customElements.get(tag)) {
      throw new WidgetLoadError(
        WidgetLoadErrorCode.LOAD_FAILED,
        `Widget "${manifest.id}" did not define element <${tag}>`
      );
    }
  }

  /**
   * The URL of a widget's translations for a language, or `""` when the widget ships none for it. Returns
   * `undefined` when no widget has that id.
   */
  public getTranslationsUrl(id: string, lng: string): string | undefined {
    const widget = this.widgets.get(id);
    if (!widget) {
      return undefined;
    }
    const file = widget.manifest.translations?.[lng];
    return file ? this.resolve(widget.baseUrl, file).href : "";
  }

  /** Resolves a path from a manifest, which must stay inside the manifest's directory. */
  protected resolve(baseUrl: URL, path: string): URL {
    const url = new URL(path, baseUrl);
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(baseUrl.pathname)) {
      throw new WidgetLoadError(WidgetLoadErrorCode.INVALID_MANIFEST, `Path "${path}" is outside ${baseUrl}`);
    }
    return url;
  }

  protected validate(manifest: WidgetManifest, baseUrl: URL) {
    const required: (keyof WidgetManifest)[] = ["id", "version", "api", "module", "element", "displayName"];
    const missing = required.filter((key) => typeof manifest?.[key] !== "string" || !manifest[key]);
    if (missing.length > 0) {
      throw new WidgetLoadError(
        WidgetLoadErrorCode.INVALID_MANIFEST,
        `Widget manifest in ${baseUrl} misses ${missing.join(", ")}`
      );
    }
    [
      manifest.module,
      manifest.settingsModule ?? manifest.module,
      ...Object.values(manifest.translations ?? {}),
    ].forEach((path) => this.resolve(baseUrl, path));
    if (!satisfiesCaretRange(WIDGET_API_VERSION, manifest.api)) {
      throw new WidgetLoadError(
        WidgetLoadErrorCode.INCOMPATIBLE,
        `Widget "${manifest.id}" needs widget API ${manifest.api}, this app provides ${WIDGET_API_VERSION}`
      );
    }
  }
}

export const widgetRegistry = new WidgetRegistry();

/**
 * A {@link WidgetFilter} that shows the widget types the realm the app shows lists under `widgets` in the app config,
 * or else those the `default` realm lists. Without a list, every type is shown.
 */
export function realmWidgetFilter(realms?: Record<string, { widgets?: string[] }>): WidgetFilter {
  return (manifest) => {
    const ids = realms?.[manager.displayRealm]?.widgets ?? realms?.default?.widgets;
    return !ids || ids.includes(manifest.id);
  };
}

/** i18next-http-backend's default. */
const DEFAULT_LOAD_PATH = "/locales/{{lng}}/{{ns}}.json";

type LoadPath = string | ((lngs: string[], namespaces: string[]) => string | Promise<string>);

/**
 * Lets the app's i18next backend load each widget's translations as the namespace named after the widget's id, so a
 * language change loads them before `languageChanged` fires. Pass it as `configureTranslationsOptions` to
 * `manager.init`.
 */
export function configureWidgetTranslations(
  options: InitOptions<{ loadPath?: LoadPath }>,
  registry: WidgetRegistry = widgetRegistry
) {
  const appLoadPath = options.backend?.loadPath;
  options.backend = {
    ...options.backend,
    loadPath: (lngs, namespaces) =>
      registry.getTranslationsUrl(namespaces[0], lngs[0]) ??
      (typeof appLoadPath === "function" ? appLoadPath(lngs, namespaces) : (appLoadPath ?? DEFAULT_LOAD_PATH)),
  };
}
