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

// Bundles the widget as one ES module. Modules the host shares stay bare imports, resolved by the host's import map;
// everything else is bundled.
import { cp, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as esbuild from "esbuild";

const importMap = createRequire(import.meta.url).resolve("@openremote/widget-host/shared/importmap.json");
const shared = Object.keys(JSON.parse(await readFile(importMap, "utf8")).imports);

const outdir = "build/dist";

await esbuild.build({
  entryPoints: ["src/index.ts"],
  outdir,
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  external: shared,
  tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
});
await cp("widget.json", `${outdir}/widget.json`);
await cp("locales", `${outdir}/locales`, { recursive: true });
