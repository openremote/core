# View Studio backend

Server side of View Studio: an OpenRemote Manager 1.36.0 extension (Java 21) that adds the REST API of
[`docs/api.md`](../docs/api.md) under `/api/{realm}/view-studio/...` and keeps its data in the PostgreSQL schema
`view_studio` of the Manager database.

## Build

```
bash view-studio/backend/build.sh              # compile, build the JAR, run the unit tests
bash view-studio/backend/build.sh --skip-tests # compile and build the JAR only
```

- Needs a JDK 21 on the PATH and the OpenRemote Manager 1.36.0 JARs (the only compile class path; no other
  dependencies, no Maven or Gradle). `build.sh` takes them from `VS_MANAGER_LIB_DIR` if set, else from `lib/` in this
  folder (git-ignored), else from `../../backend/lib`. Fill `lib/` once from the official Docker image with
  `bash view-studio/scripts/fetch-manager-libs.sh 1.36.0` (needs Docker; copies `/opt/app/lib` of
  `openremote/manager:1.36.0`), or without Docker from the running Manager container with `--from-container`
  (over SSH, with the deploy settings; see `../SETUP.md`). The JARs are only compiled against, never packaged.
- A relative `VS_MANAGER_LIB_DIR` is relative to the directory the script is run from; in Git Bash `/d/...`,
  `D:/...` and quoted paths with spaces work (every path handed to `javac`, `java` and `node` is converted with
  `cygpath -m`). The script stops before compiling when the folder has no JARs or lacks one of the Manager, Jackson,
  Jakarta, Hibernate or Micrometer JARs the sources import.
- javac runs with `-Xlint:all,-path -Werror`: any warning fails the build.
- Output: `view-studio/backend/build/view-studio-extension-0.1.0.jar`. The script checks that the JAR holds no
  test classes, that it holds `i18n/system.json` and `i18n/system.tr.json`, and that every migration (the baseline `db/V001__init.sql` and
  `db/V002__presentation.sql`) is byte identical to its documented copy in `../../docs/view-studio/contracts/` when
  that folder is present (the check is skipped otherwise).
- The unit tests use a small runner without dependencies (`src/test/java/org/viewstudio/testing`). A new test
  class extends `TestCase` (public `testXxx()` methods) and must be added to `TestRunner.TEST_CLASSES`.
- After the unit tests, `build.sh` runs `node src/test/js/builtin_smoke.mjs` when `node` is on the PATH (Node 22 or
  later, no npm packages); a failure fails the build. Without `node` it prints `Widget smoke test SKIPPED` and goes
  on. The smoke test loads each built-in widget module in Node with a small fake DOM and an `echarts` stub, and
  checks the exported manifest against `manifest.json`, mount, update, the events and services of the widget, and
  that `destroy()` removes every listener, timer and DOM node. It does not prove rendering, layout, CSS, focus
  handling of a real browser, or the behaviour of the real ECharts library. Then it runs the test of the example
  widget `../examples/hello-widget` (`node --test`), which uses the same fake DOM (`src/test/js/fake_dom.mjs`).
- The JAR check also requires `builtin/<name>/{widget.js, widget.css, manifest.json}` for the twelve built-ins.

## Layout

```
src/main/java/org/viewstudio/
  ViewStudioService.java    ContainerService entry point
  api/                      Json (strict parsing), ApiException and Problems (error body of docs/api.md)
  db/                       Db (JDBC through the Manager's PersistenceService), Migrator
  validation/               Names, Versions, ImportScanner, Manifest/Parameters/Content/Menu validators,
                            Localization/Theme/State validators
  store/                    WidgetStore, LibraryStore, ViewStore, MenuStore, LocalizationStore, ThemeStore,
                            StateStore: plain JDBC, one class per table; PackagingStore: the light
                            reads of the dependency scan
  packaging/                docs/packaging.md: DependencyScanner (pure reference extraction and closure),
                            Bundle, BundleWriter / BundleReader (ZIP in memory), ContentRewrite, ExportPlanner,
                            ImportPlanner (plan and ordered writes behind interfaces)
  web/                      JAX-RS resources (one per endpoint group) and their helpers, among them
                            DependencyResource, UsageResource, ExportResource, ImportResource, UsageScan (usage
                            and IN_USE answers), RealmCatalog (realm reads for scans and export), RealmImport
                            (import target and writer over the stores)
  builtin/                  BuiltinWidgets: loads the shipped widgets and installs them per realm
  i18n/                     SystemTexts (the read-only system layer) and Localizations (the fallback lookup)
src/main/resources/
  META-INF/services/org.openremote.model.ContainerService   registers ViewStudioService
  db/V001__init.sql                                         schema baseline, copy of the contract
  db/V002__presentation.sql                                 themes, state definitions, views.theme_id
  i18n/system.json                                          fixed English texts of the built-in widgets
  i18n/system.tr.json                                       their Turkish translation (SystemTexts.TRANSLATIONS)
  builtin/<name>/widget.js, widget.css, manifest.json       the twelve built-in widgets (docs/api.md, Built-in widgets)
src/test/java/org/viewstudio/...                             unit tests (not packaged)
src/test/js/builtin_smoke.mjs                                Node smoke test of the built-in widgets (not packaged)
src/test/js/fake_dom.mjs                                     fake DOM of the smoke test and of the example widget's test (not packaged)
src/test/js/manifest_block.mjs                               generated manifest block of the built-ins (or of given folders): check, --write (not packaged)
```

## How the extension starts

1. The Manager finds `ViewStudioService` through `META-INF/services/org.openremote.model.ContainerService`
   (the JAR goes into the Manager's extension directory, see `view-studio/deploy/README.md`).
2. `init` looks up the platform services, reads the built-in widget definitions from the JAR (a broken one is
   logged as SEVERE and left out; it never stops the Manager) and registers the ten resources with
   `ManagerWebService.addApiSingleton` (this must happen in `init`).
3. `start` runs the migrations (`Migrator`, guarded by an advisory lock, so several Manager nodes may start
   together). Until it has finished, and for good if `init` or the migration failed, every endpoint answers
   `503 UNAVAILABLE`; the Manager itself keeps running.
4. Every request: the realm comes from the path only (`getRequestRealmName()`), is checked with
   `throwIfNotRealmActiveAndAccessible`, then availability, then the role rules (`ViewStudioResource.run`).

## Built-in widgets

`builtin.BuiltinWidgets` installs the shipped widgets into a realm (one transaction per widget, under the realm
advisory lock `BUILTINS`, which is always taken before `LIBRARIES`). It runs lazily once per realm per JVM before the
first widget list, widget get or view publish, after every library upload or delete, and on
`POST /builtins/sync`. Concurrent first requests of a realm share one `CompletableFuture`; the first runs the sync,
the others wait up to 30 seconds. Failures are logged, never returned to the triggering request.

To change a built-in, edit its files. `widget.js` carries the manifest in the Widget Studio's generated block
(`// @view-studio:manifest:begin ...` / `// @view-studio:manifest:end`, format in `docs/widgets.md`, "The generated manifest block"), byte
identical to what the IDE writes for `manifest.json`, so that a clone of a built-in stays managed by the IDE. After a
change of `manifest.json` regenerate the block with `node src/test/js/manifest_block.mjs --write` (without `--write`
it only checks). `BuiltinWidgetsTest` (Java rendering of the layout), the smoke test and the frontend test
`builtin widgets` (the IDE's own code) fail on any difference. The next start updates and republishes the built-in in
every realm (any change of code, CSS or manifest changes its hash). To add one, also add its name to
`BuiltinWidgets.NAMES`, to the lists in `build.sh`, `manifest_block.mjs` and `builtin_smoke.mjs`.

## Migrations

| File | Content |
|---|---|
| `V001__init.sql` | baseline: the whole schema (the themes and state definitions tables without the columns V002 adds) |
| `V002__presentation.sql` | themes and state definitions (`docs/presentation.md`): `themes.display_name`, `description`, `is_default` with a partial unique index per realm; `state_definitions.display_name`, `description`; the foreign key `views.theme_id` to `themes(id) ON DELETE SET NULL` (dangling ids are cleared first). Additive; runs on a database that holds V001 with data |

## Adding a migration

1. Add `src/main/resources/db/V003__short_name.sql` (V001 is the baseline: it creates the whole schema, with the
   `*_json` column names, `widgets.manifest_json`, library format `UMD` and one view `content_json`). Rules of
   `Migrator`: one statement per `;` at the end of a line, `--` comments on their own lines, no `?` anywhere, no dollar-quoted bodies or string literals with a
   line ending in `;`.
2. Append `"db/V003__short_name.sql"` to `Migrator.MIGRATIONS` (versions must strictly increase), and, where the
   migrations are kept as documented copies, copy the file there and add it to the identity check of `build.sh`.
3. Never edit a migration that has been released: its checksum is recorded in `view_studio.schema_migrations`
   and a changed checksum stops the extension (503) instead of migrating.

## Notes

- Scoped package names travel as one encoded path segment (`%40scope%2Fname`). RESTEasy decodes it correctly;
  whether a reverse proxy in front of the Manager passes `%2F` unchanged has not been verified.
- JSON request bodies are read as `String` and parsed with `api.Json`; library uploads are read from an
  `InputStream` with a hard byte limit.
- The system texts (`i18n/system.json`, `docs/presentation.md`, "Layers and lookup") list every fixed text key of the built-in widgets in
  the stored token format (`{"<key>": {"value", "context"}}`). `SystemTextsTest` fails when a `widget.js` under
  `builtin/` uses a key (`ctx.t('key', ...)`, the widgets' helper `text(ctx, 'key', ...)` or any `'vs.…'` literal)
  that the file does not hold: add the key with its English text when a built-in gets a new fixed text. Every
  translation `i18n/system.<language>.json` of `SystemTexts.TRANSLATIONS` must translate every key with the same
  `{placeholders}` (`SystemTextsTest`), so a new key also needs its translations; the JAR check requires
  `i18n/system.tr.json`.
- `PATCH /localization/{locale}` uses the HTTP method `PATCH` (JAX-RS `@PATCH`); a reverse proxy in front of the
  Manager must let it through.
