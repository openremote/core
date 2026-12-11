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
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { rspack } = require("@rspack/core");

const PLUGIN_NAME = "WidgetHostPlugin";
const SHARED_MODULES_GLOBAL = "__orWidgetHost";
const SHIMS_URL = "./widget-host/shared/";
const SHARED_MODULES_FILE = /[\\/]widget-host[\\/](src|build[\\/]lib)[\\/]shared-modules\.[jt]s$/;
const SHARED_MODULE_ENTRY = /^\s*"?[^":\s]+"?: \(\) =>\s+import\("([^"]+)"\),?$/gm;

/** Same rule as shimPath in @openremote/widget-host. */
function shimPath(specifier) {
  return specifier.endsWith(".js") ? specifier : specifier + ".js";
}

/**
 * Content Security Policy source that allows the import map installSharedModules adds with its default shims URL,
 * e.g. `script-src 'self' 'sha256-...'`.
 */
function importMapHash(specifiers) {
  const imports = Object.fromEntries(specifiers.map((s) => [s, SHIMS_URL + shimPath(s)]));
  return `'sha256-${crypto.createHash("sha256").update(JSON.stringify({ imports })).digest("base64")}'`;
}

function shimSource(specifier, names) {
  const named = names.filter((name) => name !== "default");
  const lines = [
    `const host = globalThis.${SHARED_MODULES_GLOBAL};`,
    `if (!host) throw new Error(${JSON.stringify(`No widget host installed to provide "${specifier}"`)});`,
    `const m = await host.import(${JSON.stringify(specifier)});`,
  ];
  if (named.length > 0) {
    lines.push(`export const { ${named.join(", ")} } = m;`);
  }
  if (names.includes("default")) {
    lines.push("export default m.default;");
  }
  return lines.join("\n") + "\n";
}

function filesIn(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((file) => fs.statSync(path.join(dir, file)).isFile());
}

/**
 * Checks a manifest against the schema in the @openremote/widget-api that `dirname` resolves, and throws an error that
 * lists what is wrong.
 */
function validateManifest(manifest, file, dirname) {
  const Ajv = require("ajv/dist/2020").default;
  const schema = require(require.resolve("@openremote/widget-api/widget.schema.json", { paths: [dirname] }));
  const validate = new Ajv({ allErrors: true }).compile(schema);
  if (!validate(manifest)) {
    const errors = validate.errors.map((e) => `  ${e.instancePath || "/"} ${e.message}`);
    throw new Error(`${file} is not a valid widget manifest:\n${errors.join("\n")}`);
  }
}

/** Directory of the package `name` as Node finds it from `context`, with symlinks resolved. */
function packageDir(name, context) {
  for (let dir = context; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      return fs.realpathSync(candidate);
    }
    if (path.dirname(dir) === dir) {
      return undefined;
    }
  }
}

/**
 * Serves widgets from an app built with rspack. The app sets `lazyCompilation: false`, because the shims need the
 * export names of the shared modules, which lazy compilation leaves unbuilt until the browser asks for them. The plugin:
 *
 * - emits a shim module per shared module to `widget-host/shared/`, with the export names rspack found in the app's
 *   own copy of that module, and the CSP source that allows the import map to `widget-host/importmap.csp`;
 * - builds each widget package that has its `rspack.config.js`, such as a workspace package, against the app's shared
 *   modules, and rebuilds it when its sources change, so the app's build and dev server cover it;
 * - takes the published `build/dist` of any other widget package, and rebuilds when that output changes;
 * - emits each widget to `widgets/<id>/` and lists them in `widgets/index.json`.
 */
class WidgetHostPlugin {
  /**
   * @param {{ widgets?: string[], context?: string }} options `widgets` are package names, resolved from `context`
   */
  constructor(options = {}) {
    this.widgets = options.widgets ?? [];
    this.context = options.context ?? process.cwd();
    /** Last output per widget built from source, with the externals it was built against. */
    this.builds = new Map();
  }

  apply(compiler) {
    const { RawSource } = compiler.webpack.sources;
    const { Compilation, WebpackError } = compiler.webpack;

    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.processAssets.tapPromise(
        { name: PLUGIN_NAME, stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        async () => {
          const shared = this.sharedModules(compilation);
          if (!shared) {
            return;
          }
          for (const [specifier, names] of shared) {
            compilation.emitAsset(
              `widget-host/shared/${shimPath(specifier)}`,
              new RawSource(shimSource(specifier, names))
            );
          }
          compilation.emitAsset("widget-host/importmap.csp", new RawSource(importMapHash([...shared.keys()])));

          const index = [];
          for (const name of this.widgets) {
            const dir = packageDir(name, this.context);
            if (!dir) {
              compilation.errors.push(new WebpackError(`${PLUGIN_NAME}: ${name} is not installed`));
              continue;
            }
            const widget = fs.existsSync(path.join(dir, "rspack.config.js"))
              ? await this.build(name, dir, [...shared.keys()], compilation)
              : this.published(name, dir, compilation);
            if (!widget) {
              continue;
            }
            for (const [file, source] of widget.files) {
              compilation.emitAsset(`widgets/${widget.id}/${file}`, new RawSource(source));
            }
            index.push(`${widget.id}/widget.json`);
          }
          compilation.emitAsset("widgets/index.json", new RawSource(JSON.stringify({ widgets: index }, null, 2)));
        }
      );
    });
  }

  /** Export names per shared module specifier, from the app's own copy of each module. */
  sharedModules(compilation) {
    const { WebpackError } = compilation.compiler.webpack;
    const { moduleGraph } = compilation;
    const list = [...compilation.modules].find((m) => m.resource && SHARED_MODULES_FILE.test(m.resource));
    if (!list) {
      compilation.errors.push(new WebpackError(`${PLUGIN_NAME}: the app does not bundle @openremote/widget-host`));
      return undefined;
    }
    const shared = new Map();
    for (const dependency of list.blocks.flatMap((block) => block.dependencies)) {
      const target = moduleGraph.getModule(dependency);
      const names = target ? moduleGraph.getProvidedExports(target) : null;
      // A CommonJS module only has its exports at runtime, so widgets import it as the default export
      if (names === true) {
        shared.set(dependency.request, ["default"]);
        continue;
      }
      if (!Array.isArray(names)) {
        compilation.errors.push(
          new WebpackError(
            `${PLUGIN_NAME}: the exports of shared module "${dependency.request}" are unknown; ` +
              "set lazyCompilation to false, rspack serve turns it on for dynamic imports"
          )
        );
        continue;
      }
      shared.set(dependency.request, names);
    }
    return shared;
  }

  /**
   * Builds a widget from its sources with its own rspack config, in the app's mode. The output is reused until the
   * app's watcher reports a change in the widget's folder, as a compiler that is not watching misses file changes.
   */
  async build(name, dir, externals, compilation) {
    const { WebpackError } = compilation.compiler.webpack;
    compilation.contextDependencies.add(path.join(dir, "src"));
    compilation.fileDependencies.add(path.join(dir, "widget.json"));
    if (fs.existsSync(path.join(dir, "locales"))) {
      compilation.contextDependencies.add(path.join(dir, "locales"));
    }

    const key = externals.join("\n");
    const { modifiedFiles, removedFiles } = compilation.compiler;
    const changed = [...(modifiedFiles ?? []), ...(removedFiles ?? [])].some((file) => file.startsWith(dir + path.sep));
    const last = this.builds.get(name);
    if (last?.key === key && !changed) {
      return last.widget;
    }

    let widgetCompiler;
    try {
      const config = require(path.join(dir, "rspack.config.js"));
      widgetCompiler = rspack(config({ sharedModules: externals }, { mode: compilation.compiler.options.mode }));
    } catch (e) {
      this.builds.delete(name);
      compilation.errors.push(new WebpackError(`${PLUGIN_NAME}: ${name} failed to build\n${e.message}`));
      return undefined;
    }
    const stats = await new Promise((resolve, reject) =>
      widgetCompiler.run((error, result) => (error ? reject(error) : resolve(result)))
    );
    await new Promise((resolve) => widgetCompiler.close(resolve));
    if (stats.hasErrors()) {
      this.builds.delete(name);
      compilation.errors.push(
        new WebpackError(`${PLUGIN_NAME}: ${name} failed to build\n${stats.toString({ all: false, errors: true })}`)
      );
      return undefined;
    }
    const assets = stats.compilation.getAssets();
    const manifest = assets.find((asset) => asset.name === "widget.json");
    const widget = {
      id: JSON.parse(manifest.source.source().toString()).id,
      files: assets.map((asset) => [asset.name, asset.source.source()]),
    };
    this.builds.set(name, { key, widget });
    return widget;
  }

  /** Reads the build output a published widget package ships. */
  published(name, dir, compilation) {
    const { WebpackError } = compilation.compiler.webpack;
    let dist;
    try {
      dist = path.dirname(require.resolve(`${name}/widget.json`, { paths: [this.context] }));
    } catch {
      compilation.errors.push(new WebpackError(`${PLUGIN_NAME}: ${name} has neither a build nor an rspack config`));
      return undefined;
    }
    compilation.contextDependencies.add(dist);
    const manifestFile = path.join(dist, "widget.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    try {
      validateManifest(manifest, manifestFile, this.context);
    } catch (e) {
      compilation.errors.push(new WebpackError(`${PLUGIN_NAME}: ${e.message}`));
      return undefined;
    }
    return {
      id: manifest.id,
      files: filesIn(dist).map((file) => [file.split(path.sep).join("/"), fs.readFileSync(path.join(dist, file))]),
    };
  }
}

/** Specifiers of the shared modules, read from the @openremote/widget-host the widget builds against. */
function getSharedModuleSpecifiers(dirname) {
  const file = require.resolve("@openremote/widget-host/shared-modules", { paths: [dirname] });
  return [...fs.readFileSync(file, "utf8").matchAll(SHARED_MODULE_ENTRY)].map((m) => m[1]);
}

/**
 * Rspack config for a widget package. Each module in `widget.json` is built from the source file of the same name
 * in `src/`, as an ES module that leaves exactly the shared modules as bare imports; `widget.json` and `locales/`
 * are copied next to it in `build/dist`, or in `env.outputPath` relative to the package, e.g. a deployment's widget
 * folder with `rspack build --env outputPath=../../deployment/manager/app/widgets/<id>`. The shared modules come from
 * `env.sharedModules` when an app builds the widget, and otherwise from the installed @openremote/widget-host.
 */
function getWidgetConfig(dirname) {
  return (env, argv) => {
    const manifestFile = path.join(dirname, "widget.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    validateManifest(manifest, manifestFile, dirname);
    const entry = {};
    for (const file of new Set([manifest.module, manifest.settingsModule].filter(Boolean))) {
      const name = path.basename(file, ".js");
      entry[name] = `./src/${name}.ts`;
    }
    const patterns = [{ from: "widget.json" }];
    if (fs.existsSync(path.join(dirname, "locales"))) {
      patterns.push({ from: "locales", to: "locales" });
    }

    return {
      mode: argv.mode ?? "production",
      context: dirname,
      entry,
      output: {
        path: path.resolve(dirname, env?.outputPath ?? "build/dist"),
        filename: "[name].js",
        module: true,
        chunkFormat: "module",
        library: { type: "module" },
        clean: true,
      },
      externalsType: "module",
      externals: env?.sharedModules ?? getSharedModuleSpecifiers(dirname),
      resolve: { extensions: [".ts", "..."] },
      module: {
        rules: [
          {
            test: /\.ts$/,
            loader: "builtin:swc-loader",
            options: {
              jsc: {
                parser: { syntax: "typescript", decorators: true },
                transform: { legacyDecorator: true, useDefineForClassFields: false },
                target: "es2022",
              },
            },
          },
        ],
      },
      plugins: [new rspack.CopyRspackPlugin({ patterns })],
      devtool: "source-map",
    };
  };
}

module.exports = {
  WidgetHostPlugin,
  getWidgetConfig,
  getSharedModuleSpecifiers,
  importMapHash,
};
