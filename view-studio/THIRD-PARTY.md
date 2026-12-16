# Third-party software used by View Studio

View Studio is licensed under the GNU Affero General Public License, version 3 or later. This file lists the
third-party software it ships, bundles, compiles against or is tested with, and the licence of each. Versions are
those of `frontend/package-lock.json` and of the OpenRemote Manager 1.36.0 JARs at the time of writing
(2026-12-16). Entries marked **verify** were taken from package metadata and should be checked against the upstream licence
file. Paths are relative to the `view-studio/` folder.

All licences below are permissive (MIT, BSD, ISC, Apache-2.0, MPL-2.0 used under its Apache-2.0 alternative,
CC-BY-4.0 for one font) and compatible with distribution under AGPL-3.0, provided their notices are kept. Apache-2.0
code may be combined into an AGPL-3.0 work (one-way compatibility). No dependency is licensed under a copyleft
licence that would conflict with AGPL-3.0. The Jakarta APIs (EPL-2.0 OR GPL-2.0 with Classpath exception) are
compiled against but never redistributed by View Studio.

## 1. Browser bundle (`npm run build` output, deployed to `/deployment/manager/app/view-studio/`)

These are production dependencies; their code ends up in `dist/`. `dist/` is not committed, but anyone who
distributes a built copy must keep these notices (Monaco's own `ThirdPartyNotices.txt` included).

| Package | Version | Licence | Notes |
|---|---|---|---|
| `lit` | 3.3.3 | BSD-3-Clause | UI components (Lit) |
| `lit-html` | 3.3.3 | BSD-3-Clause | dependency of `lit` |
| `lit-element` | 4.2.2 | BSD-3-Clause | dependency of `lit` |
| `@lit/reactive-element` | 2.1.2 | BSD-3-Clause | dependency of `lit` |
| `@lit-labs/ssr-dom-shim` | 1.6.0 | BSD-3-Clause | dependency of `lit`; server-side shim, normally not in the browser bundle |
| `monaco-editor` | 0.58.0 | MIT | code editor of the Widget Studio; loaded only by the code editor chunk |
| TypeScript language service inside `monaco-editor` | (bundled by Monaco) | Apache-2.0 | ends up in `dist/assets/ts.worker-*.js`; **verify** against Monaco's `ThirdPartyNotices.txt` |
| Codicon icon font inside `monaco-editor` | (bundled by Monaco) | CC-BY-4.0 (font), MIT (code) | ends up as `dist/assets/codicon-*.ttf`; attribution required when distributing `dist/`; **verify** |
| `marked` | 14.0.0 | MIT | dependency of `monaco-editor` (Markdown in hovers) |
| `dompurify` | 3.4.17 | MPL-2.0 OR Apache-2.0 | dependency of `monaco-editor`; used under Apache-2.0 |
| `@vscode/diff` | 0.0.2-145 | MIT (per lockfile) | dependency of `monaco-editor`; unusual pre-release version, **verify** licence file |
| `@mdi/js` | 7.4.47 | Apache-2.0 (package metadata) | Material Design Icons by Pictogrammers, SVG path data in `src/ui/icons.ts` and `src/ui/named-icons.ts`; the icon set states its own "Pictogrammers Free License" (Apache-2.0 based, brand icons excluded): **verify** wording |
| `@types/trusted-types` | 2.0.7 | MIT | type declarations only, nothing shipped |

## 2. Copies of third-party data inside View Studio sources

| Where | What | Licence | Attribution today |
|---|---|---|---|
| `backend/src/main/resources/builtin/menu-nav/widget.js`, `value-display/widget.js` and `data-table/widget.js` (block between the `@view-studio:icons` markers in each) | SVG path data of Material Design Icons (the studio's icon set of `frontend/src/ui/named-icons.ts`), generated from `@mdi/js` | Apache-2.0 (Pictogrammers) | "Material Design Icons by Pictogrammers, Apache-2.0, generated from @mdi/js" in the comment above each block |

No other copied third-party code was found: the sources were searched for "adapted from", "based on", "copied from",
"port of", "Stack Overflow" and similar markers; the only hit is an internal port (`frontend/src/core/js-lexer.ts` ports
the project's own `ImportScanner.java`).

## 3. Libraries a user uploads at run time (not part of the repository)

| Library | Licence | Used by |
|---|---|---|
| Apache ECharts 5.x (`echarts.esm.min.js`, tested with 5.5.0) | Apache-2.0 with a NOTICE file; the build contains parts of d3.js (BSD-3-Clause, listed in ECharts' `LICENSE`), ZRender (BSD-3-Clause) and tslib (0BSD) | built-in widget `echarts-chart`, which imports the package `echarts` through the realm's import map; the operator downloads the library and uploads it in the Library Manager (`docs/install.md`, "Upload ECharts"). No ECharts file is part of the repository or of the build output. ECharts' `LICENSE`, `NOTICE` and `licenses/LICENSE-d3` (copied unchanged from the npm package `echarts@5.5.0`) and ZRender's `licenses/LICENSE-zrender` (copied unchanged from the ZRender repository at tag `5.5.0`) are kept in `third-party/echarts/` for anyone who redistributes the library with View Studio, for example inside an exported bundle |

## 4. Backend: compile-time only, provided by the OpenRemote Manager at run time

The extension JAR contains only View Studio's own classes and resources (`build.sh` fails if anything else is in
it). It is compiled against the Manager's own JARs, which are **not** part of the repository (they are copied from the
`openremote/manager` image into the git-ignored `backend/lib/` by `scripts/fetch-manager-libs.sh`) and are not
redistributed.

| Library | Version | Licence | Used for |
|---|---|---|---|
| OpenRemote `openremote-model`, `openremote-container`, `openremote-manager` | 1.36.0 | AGPL-3.0 | `ContainerService`, `PersistenceService`, `TimerService`, `ManagerIdentityService`, `ManagerWebService`, `ManagerWebResource` |
| Jackson (`jackson-core`, `jackson-databind`, `jackson-annotations`) | 2.22.x | Apache-2.0 | JSON |
| Jakarta RESTful Web Services API (`jakarta.ws.rs-api`) | 4.0.0 | EPL-2.0 OR GPL-2.0-with-Classpath-exception | JAX-RS resources |
| Jakarta Annotations API (`jakarta.annotation-api`) | 3.0.0 | EPL-2.0 OR GPL-2.0-with-Classpath-exception | `@RolesAllowed` |
| Hibernate ORM (`hibernate-core`) | 7.4.13.Final | Apache-2.0 (Hibernate ORM 7 and later; older releases LGPL-2.1): **verify** | `org.hibernate.Session` to obtain a JDBC connection |
| PostgreSQL JDBC driver | 42.7.13 | BSD-2-Clause | used through `java.sql` only, at run time, via the Manager's data source |
| JDK 21 (`java.*`) | 21 | GPL-2.0 with Classpath exception (OpenJDK) | standard library |

## 5. Build and test tools (not shipped)

| Package | Version | Licence |
|---|---|---|
| `typescript` and `@typescript/typescript-<platform>` | 7.0.2 | Apache-2.0 |
| `vite` | 8.4.3 | MIT |
| `rolldown`, `@rolldown/*`, `@oxc-project/types` | 1.4.0 / 0.161.0 | MIT |
| `lightningcss` and platform packages | 1.33.0 | MPL-2.0 (build tool only, not distributed) |
| `postcss` | 8.5.35 | MIT |
| `vitest`, `@vitest/*` | 5.1.2 | MIT |
| `happy-dom` | 21.0.4 | MIT |
| `chai`, `assertion-error`, `@types/chai`, `@types/deep-eql` | 6.3.0 / 2.0.1 | MIT |
| `@types/node`, `undici-types` | 26.6.12 / 8.9.0 | MIT |
| `entities` | 7.0.1 | BSD-2-Clause |
| `source-map-js` | 1.3.0 | BSD-3-Clause |
| `picocolors` | 1.1.1 | ISC |
| `detect-libc`, `expect-type` | 2.1.2 / 1.4.0 | Apache-2.0 |
| all other packages in `package-lock.json` marked `dev` (`ws`, `nanoid`, `magic-string`, `tinyglobby`, `fdir`, `picomatch`, `std-env`, `tinybench`, `tinyexec`, `why-is-node-running`, `whatwg-mimetype`, `es-module-lexer`, `estree-walker`, `obug`, `buffer-image-size`, `@jridgewell/*`, `@types/estree`, `@types/ws`, `@types/whatwg-mimetype`, `@rolldown/pluginutils`, `napi-windows-process-start-time`, `fsevents`) | | MIT |
| Python test tools (`tests`) | Python 3.12 | standard library only |
| Node smoke tests (`backend/src/test/js`) and the test of `examples/hello-widget` | Node 22 | no npm packages |
| Backend unit tests | | own minimal runner, no test framework |

## 6. Referenced, not shipped

- OpenRemote Manager 1.36.0 (AGPL-3.0): the platform View Studio extends; its UI provides the `or-icon` element and
  the Roboto font that View Studio refers to by name.
- Keycloak (Apache-2.0): sign-in, through the Manager's public client `openremote`.
- No font file is part of the View Studio sources.
