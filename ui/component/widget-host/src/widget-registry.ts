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

/** The widget list an app serves: manifest paths relative to the list. */
export interface WidgetIndex {
  widgets: string[];
}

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

  /** Settles when the manifests of the last {@link loadIndex} call are registered. */
  public ready: Promise<void> = Promise.resolve();

  /**
   * Reads a widget list and registers each manifest in it. A manifest that cannot be registered is logged and
   * left out.
   */
  public loadIndex(url: string | URL): Promise<void> {
    const indexUrl = new URL(url, document.baseURI);
    this.ready = (async () => {
      try {
        const response = await fetch(indexUrl);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const index: WidgetIndex = await response.json();
        const results = await Promise.allSettled(
          index.widgets.map((path) => this.addManifest(new URL(path, indexUrl)))
        );
        results
          .filter((r) => r.status === "rejected")
          .forEach((r) => console.error((r as PromiseRejectedResult).reason));
      } catch (e) {
        console.error(`Widget list ${indexUrl} could not be read`, e);
      }
    })();
    return this.ready;
  }

  /**
   * Reads and registers the manifest at the given URL. The widget's module and translations must be
   * served from the manifest's directory.
   */
  public async addManifest(url: string | URL): Promise<WidgetManifest> {
    const manifestUrl = new URL(url, document.baseURI);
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
    this.widgets.set(manifest.id, { manifest, baseUrl, modules: new Map() });
    return manifest;
  }

  public getManifest(id: string): WidgetManifest | undefined {
    return this.widgets.get(id)?.manifest;
  }

  public getManifests(): WidgetManifest[] {
    return [...this.widgets.values()].map((w) => w.manifest);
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
