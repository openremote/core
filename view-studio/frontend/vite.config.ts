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

/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Inputs of the build id: everything that ends up in dist/, plus manager-boot.js, which deploy-frontend.sh ships in
 * the same folder (a change of it must change the id as well).
 */
const BUILD_ID_INPUTS = ['src', 'public', 'index.html', 'sandbox.html', 'package-lock.json', 'vite.config.ts',
  '../deploy/manager-boot.js'];
const BUILD_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).sort().flatMap((name) => filesUnder(`${path}/${name}`));
}

/**
 * The build id (docs/architecture.md, "Manager integration"): the first 12 hex digits of a SHA-256 over the inputs (path and content of
 * every file), so the same sources give the same id; `VS_BUILD_ID` overrides it. Written to dist/build-id.txt and
 * compiled into the bundles as `__VS_BUILD_ID__`.
 */
function computeBuildId(): string {
  const given = process.env['VS_BUILD_ID'];
  if (given !== undefined && given !== '') {
    if (!BUILD_ID_PATTERN.test(given)) throw new Error(`VS_BUILD_ID must match ${BUILD_ID_PATTERN}`);
    return given;
  }
  const hash = createHash('sha256');
  for (const input of BUILD_ID_INPUTS) {
    for (const file of filesUnder(`${root}${input}`)) {
      hash.update(file.substring(root.length)).update('\0').update(readFileSync(file)).update('\0');
    }
  }
  return hash.digest('hex').substring(0, 12);
}

const BUILD_ID = computeBuildId();
const PLACEHOLDER = '<!-- view-studio:sandbox-runtime -->';
/** Entries loaded by a fixed URL (the Manager shell); they must keep their names. */
const STABLE_ENTRIES = new Set(['view-studio', 'manager-shell']);

/** Bundles src/sandbox/frame.ts into one classic (IIFE) script. */
async function bundleFrameRuntime(minify: boolean): Promise<string> {
  const result = await build({
    configFile: false,
    root,
    logLevel: 'warn',
    publicDir: false,
    build: {
      write: false,
      emptyOutDir: false,
      minify,
      target: 'es2022',
      lib: { entry: `${root}src/sandbox/frame.ts`, formats: ['iife'], name: 'ViewStudioSandbox', fileName: () => 'sandbox.js' },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const out of outputs) {
    if ('output' in out) {
      const chunk = out.output.find((o) => o.type === 'chunk');
      if (chunk && chunk.type === 'chunk') return chunk.code;
    }
  }
  throw new Error('sandbox runtime bundle not produced');
}

/** sandbox.html with the frame runtime inlined (no external script: the frame has an opaque origin). */
async function renderSandbox(minify: boolean): Promise<string> {
  const template = await readFile(`${root}sandbox.html`, 'utf8');
  if (!template.includes(PLACEHOLDER)) throw new Error('sandbox.html has no runtime placeholder');
  // "</script" inside the code would end the element; "<\/" means the same in JavaScript strings and regexes.
  const code = (await bundleFrameRuntime(minify)).replace(/<\/script/gi, '<\\/script');
  return template.replace(PLACEHOLDER, () => `<script>\n${code}</script>`);
}

/**
 * Serves `/sandbox.html` in development (before Vite's own HTML handling, so no dev client is injected into the
 * sandbox) and emits it in the build.
 */
function sandboxPlugin(): Plugin {
  return {
    name: 'view-studio-sandbox',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0] ?? '';
        if (!path.endsWith('/sandbox.html')) return next();
        renderSandbox(false).then((html) => {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(html);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sandbox.html', source: await renderSandbox(true) });
      // Read by deploy-frontend.sh and patch-manager-index.sh.
      this.emitFile({ type: 'asset', fileName: 'build-id.txt', source: `${BUILD_ID}\n` });
    },
  };
}

export default defineConfig(() => {
  // Optional development proxy to a Manager (see README): VS_DEV_TARGET=https://host npm run dev
  const target = process.env['VS_DEV_TARGET'];
  return {
    base: './',
    plugins: [sandboxPlugin()],
    define: { __VS_BUILD_ID__: JSON.stringify(BUILD_ID) },
    resolve: {
      alias: [
        // The complete Monaco CSS (one file) for the editor's shadow root; not reachable through the package exports.
        { find: /^monaco-editor-css(\?.*)?$/, replacement: `${root}node_modules/monaco-editor/min/vs/editor/editor.main.css$1` },
      ],
    },
    worker: { format: 'es' as const },
    server: target ? {
      proxy: {
        '/api': { target, changeOrigin: true, secure: false },
        '/auth': { target, changeOrigin: true, secure: false },
      },
    } : {},
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2022',
      // Monaco's TypeScript worker alone is several MB; it is loaded only when the editor opens.
      chunkSizeWarningLimit: 8000,
      rolldownOptions: {
        input: {
          index: `${root}index.html`,
          'view-studio': `${root}src/view-studio.ts`,
          'manager-shell': `${root}src/shell/manager-shell.ts`,
        },
        preserveEntrySignatures: 'exports-only' as const,
        // Timing statistics are informational only; they made every build log look like a warning.
        checks: { pluginTimings: false },
        output: {
          entryFileNames: (chunk: { name: string }) => (STABLE_ENTRIES.has(chunk.name) ? '[name].js' : 'assets/[name]-[hash].js'),
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
    test: {
      environment: 'happy-dom',
      include: ['test/**/*.test.ts'],
      // The built-in widgets' CSS is read as text by the layout tests (`?raw`); other CSS stays unprocessed.
      css: { include: [/builtin\/[\w-]+\/widget\.css/] },
    },
  };
});
