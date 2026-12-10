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
const fs = require("fs");
const path = require("path");
const { rspack } = require("@rspack/core");

const PLUGIN_NAME = "WidgetHostPlugin";
const SHARED_MODULES_GLOBAL = "__orWidgetHost";
const SHARED_MODULES_FILE = /[\\/]widget-host[\\/](src|build[\\/]lib)[\\/]shared-modules\.[jt]s$/;
const SHARED_MODULE_ENTRY = /^\s*"?[^":\s]+"?: \(\) => import\("([^"]+)"\),?$/gm;

/** Same rule as shimPath in @openremote/widget-host. */
function shimPath(specifier) {
  return specifier.endsWith(".js") ? specifier : specifier + ".js";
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
 * Serves widgets from an app built with rspack. The app sets `lazyCompilation: false`, because the shims need the
 * export names of the shared modules, which lazy compilation leaves unbuilt until the browser asks for them. The plugin:
 *
 * - emits a shim module per shared module to `widget-host/shared/`, with the export names rspack found in the app's
 *   own copy of that module;
 * - copies the build output of each widget package to `widgets/<id>/` and lists them in `widgets/index.json`, and
 *   rebuilds when that output changes, so a dev server reloads after a widget's watch build.
 */
class WidgetHostPlugin {
  /**
   * @param {{ widgets?: string[], context?: string }} options `widgets` are package names, resolved from `context`
   */
  constructor(options = {}) {
    this.widgets = options.widgets ?? [];
    this.context = options.context ?? process.cwd();
  }

  apply(compiler) {
    const { RawSource } = compiler.webpack.sources;
    const { Compilation, WebpackError } = compiler.webpack;

    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: PLUGIN_NAME, stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        () => {
          const { moduleGraph } = compilation;
          const list = [...compilation.modules].find((m) => m.resource && SHARED_MODULES_FILE.test(m.resource));
          if (!list) {
            compilation.errors.push(
              new WebpackError(`${PLUGIN_NAME}: the app does not bundle @openremote/widget-host`)
            );
            return;
          }
          for (const dependency of list.blocks.flatMap((block) => block.dependencies)) {
            const target = moduleGraph.getModule(dependency);
            const names = target ? moduleGraph.getProvidedExports(target) : null;
            if (!Array.isArray(names)) {
              compilation.errors.push(
                new WebpackError(
                  `${PLUGIN_NAME}: the exports of shared module "${dependency.request}" are unknown; ` +
                    "set lazyCompilation to false, rspack serve turns it on for dynamic imports"
                )
              );
              continue;
            }
            compilation.emitAsset(
              `widget-host/shared/${shimPath(dependency.request)}`,
              new RawSource(shimSource(dependency.request, names))
            );
          }

          const index = [];
          for (const name of this.widgets) {
            let dist;
            try {
              dist = path.dirname(require.resolve(`${name}/widget.json`, { paths: [this.context] }));
            } catch {
              compilation.warnings.push(new WebpackError(`${PLUGIN_NAME}: ${name} is not built, leaving it out`));
              continue;
            }
            const manifest = JSON.parse(fs.readFileSync(path.join(dist, "widget.json"), "utf8"));
            compilation.contextDependencies.add(dist);
            for (const file of filesIn(dist)) {
              compilation.emitAsset(
                `widgets/${manifest.id}/${file.split(path.sep).join("/")}`,
                new RawSource(fs.readFileSync(path.join(dist, file)))
              );
            }
            index.push(`${manifest.id}/widget.json`);
          }
          compilation.emitAsset("widgets/index.json", new RawSource(JSON.stringify({ widgets: index }, null, 2)));
        }
      );
    });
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
 * are copied next to it in `build/dist`.
 */
function getWidgetConfig(dirname) {
  return (env, argv) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(dirname, "widget.json"), "utf8"));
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
        path: path.join(dirname, "build/dist"),
        filename: "[name].js",
        module: true,
        chunkFormat: "module",
        library: { type: "module" },
        clean: true,
      },
      externalsType: "module",
      externals: getSharedModuleSpecifiers(dirname),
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
};
