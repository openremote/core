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

// Writes one shim module per shared module in src/shared-modules.ts, plus the import map that points
// each bare specifier at its shim. A shim re-exports the host's instance under the module's export names.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const componentDir = resolve(packageDir, "..");
const outDir = resolve(packageDir, "build/shared");
const SHARED_MODULES_GLOBAL = "__orWidgetHost";

const source = await readFile(resolve(packageDir, "src/shared-modules.ts"), "utf8");
const specifiers = [...source.matchAll(/^\s*"?([^":\s]+)"?: \(\) => import\("([^"]+)"\),$/gm)].map((m) => m[2]);

// Workspace packages resolve to their compiled output, so this works without linking them first
function entryOf(specifier) {
  const match = specifier.match(/^@openremote\/([^/]+)(\/.*)?$/);
  return match ? resolve(componentDir, match[1], "build/lib", (match[2]?.slice(1) ?? "index") + ".js") : specifier;
}

async function exportNames(specifier) {
  const result = await esbuild.build({
    entryPoints: [entryOf(specifier)],
    absWorkingDir: packageDir,
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    metafile: true,
    outdir: "out",
    logLevel: "error",
    loader: { ".css": "empty", ".woff": "empty", ".woff2": "empty", ".ttf": "empty", ".svg": "empty" },
  });
  return Object.values(result.metafile.outputs).find((output) => output.entryPoint).exports;
}

const fileOf = (specifier) => (specifier.endsWith(".js") ? specifier : specifier + ".js");
const imports = {};

for (const specifier of specifiers) {
  const names = await exportNames(specifier);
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
  const file = resolve(outDir, fileOf(specifier));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, lines.join("\n") + "\n");
  imports[specifier] = "./" + fileOf(specifier);
}

await writeFile(resolve(outDir, "importmap.json"), JSON.stringify({ imports }, null, 2) + "\n");
console.log(`Wrote ${specifiers.length} shared module shims to ${outDir}`);
