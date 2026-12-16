# Architecture

This document describes how View Studio is built and how it fits into an OpenRemote Manager 1.36.0. The REST API is
specified in [api.md](api.md); the widget contract in [widgets.md](widgets.md); the view document in
[views.md](views.md).

## Principles

1. **No change to OpenRemote.** No core Java, no core table, no core migration is touched. View Studio is one
   extension JAR, one folder of static web files, and one generated `index.html` that adds a script line.
2. **Realm isolation.** Every stored row carries its realm, every query filters on it, every endpoint checks realm
   access.
3. **Code is an administrator capability.** Widget code and uploaded libraries run in the Manager's origin with the
   viewer's session. Only users with `write:admin` can author, publish or upload them.
4. **Fail safe.** If the extension cannot start, the Manager keeps running. If the Manager tabs cannot be added,
   the studio stays reachable at `/view-studio/`.

## Components

| Component | Location | Technology |
|---|---|---|
| Extension JAR | [`backend/`](../backend/) | Java 21, `ContainerService` SPI, JAX-RS, JDBC through the Manager's `PersistenceService`; package `org.viewstudio` |
| Web app | [`frontend/`](../frontend/) | TypeScript, Lit web components, ES modules, Vite; Monaco for the code editor |
| Manager boot script | [`deploy/manager-boot.js`](../deploy/manager-boot.js) | about 50 lines of plain JavaScript |
| Live API tests | [`tests/`](../tests/) | Python 3, standard library only |

```mermaid
flowchart LR
  subgraph Browser
    MUI["Manager UI<br/>(OpenRemote bundle)"]
    BOOT["manager-boot.js"]
    STUDIO["View Studio pages<br/>Widget Studio, Library Manager,<br/>View Builder, editors"]
    RUN["Run page /view-studio/#/run/&lt;view&gt;<br/>view host and View Runtime"]
    SANDBOX["Preview frame<br/>iframe sandbox=allow-scripts"]
  end
  subgraph Manager["OpenRemote Manager container"]
    API["Manager REST API<br/>/api/{realm}/asset/..."]
    WS["Event socket<br/>/websocket/events"]
    EXT["View Studio extension<br/>/api/{realm}/view-studio/..."]
    STATIC["Custom app folder<br/>/view-studio/"]
  end
  KC["Keycloak<br/>/auth"]
  DB[("PostgreSQL<br/>schema view_studio")]

  MUI --> BOOT --> STUDIO
  STUDIO -- postMessage, no token --> SANDBOX
  STUDIO -- bearer token --> EXT
  RUN -- bearer token --> EXT
  RUN -- bearer token --> API
  RUN -- token in URL --> WS
  STUDIO -. sign-in, PKCE .-> KC
  RUN -. sign-in, PKCE .-> KC
  EXT --> DB
  STATIC -. serves .-> STUDIO
  STATIC -. serves .-> RUN
```

### Extension JAR

`ViewStudioService` is registered through the `ContainerService` SPI.

- `init` registers 14 JAX-RS resources: info, widgets, libraries, import map, views, built-ins, menus,
  localization, themes, state definitions, dependencies, usage, export and import.
- `start` runs the migrator.

If any step fails, the service logs a `SEVERE` message, the Manager carries on, and every View Studio endpoint
answers `503 UNAVAILABLE` ("View Studio is unavailable: ...").

The built-in widgets (`builtin/<name>/widget.js`, `widget.css`, `manifest.json`), their texts (English in
`i18n/system.json`, translations in `i18n/system.<language>.json`) and the SQL migrations ship inside the JAR.

### Web app

The build output in `frontend/dist/` is copied to the Manager's custom app folder and served at `/view-studio/`.

| File | Purpose |
|---|---|
| `index.html` | the stand-alone shell, including the run page `#/run/<view>` |
| `view-studio.js` | pages, View Runtime, custom elements |
| `manager-shell.js` | `mountStudioPage(kind, host, {realm})`, loaded by `manager-boot.js` inside the Manager |
| `sandbox.html` | the preview frame of the Widget Studio, with its own content security policy |
| `silent-callback.html` | target of the silent sign-in frame |
| `build-id.txt` | the build id; every file with a stable name is requested with `?v=<build id>` because the Manager serves the folder without cache headers |
| `assets/` | hashed chunks; the View Builder, the Widget Studio, the editors and Monaco are loaded on first use |

Everything is bundled; nothing is loaded from a CDN.

Source layout of [`frontend/src/`](../frontend/src/):

| Folder | Content |
|---|---|
| `core/` | session, API client, module loader, widget host, manifest and base type helpers, theme tokens, state evaluation |
| `runtime/` | View Runtime: view instance, store, bindings, data sources, shared event socket, layout, view host, navigation, presentation |
| `builder/` | View Builder: a pure document model with commands, history and validator, plus the UI |
| `sandbox/` | the preview protocol, the parent side with its watchdog, and the frame runtime |
| `menus/`, `presentation/`, `packaging/`, `pages/`, `editor/`, `ui/` | the pages, editors, dialogs and shared UI pieces |
| `shell/` | the stand-alone shell and the Manager shell |

## Data model

The extension creates its own schema at start-up with `CREATE SCHEMA IF NOT EXISTS view_studio`. All statements are
schema qualified. Nothing outside `view_studio` is created, altered or read.

### Migrations

Numbered SQL resources in the JAR, applied in order:

| Version | File | Content |
|---|---|---|
| 1 | `db/V001__init.sql` | the baseline: all seven tables |
| 2 | `db/V002__presentation.sql` | theme display name, description and default flag (with a partial unique index: one default per realm); state definition display name and description; foreign key `views.theme_id` to `themes(id) ON DELETE SET NULL` |

How migrations are applied:

- Each migration is recorded in `view_studio.schema_migrations(version, name, checksum, applied_at)`.
- The migrator takes a PostgreSQL advisory lock and applies each migration in its own transaction.
- A changed checksum of an applied migration, or an applied version the JAR does not know, stops the start of the
  extension only, never the Manager's.
- `GET /info` reports the highest applied version as `schemaVersion` (currently 2).

### Tables

Common columns on every table: `id UUID`, `realm`, `revision` (optimistic lock, +1 on every update), `created_at`,
`updated_at`, `created_by`, `updated_by`.

| Table | Main columns | Unique |
|---|---|---|
| `widgets` | `name`, `display_name`, `category`, `icon`, `is_builtin`, `is_container`, `version` (0 = never published), `status` (`DRAFT`, `PUBLISHED`, `DEPRECATED`), `manifest_json` (published manifest, else draft), `draft_code`, `draft_css`, `draft_manifest_json`, `published_code`, `published_css`, `published_manifest_json`, `dependencies_json` (`package@version` list), `published_at`, `published_by` | `(realm, name)` |
| `widget_libraries` | `package_name`, `version`, `format` (`ESM`, `UMD`, `CSS`), `entry_file`, `content_type`, `sha256`, `size_bytes`, `content BYTEA` | `(realm, package_name, version)` |
| `views` | `name`, `display_name`, `description`, `view_type` (`PAGE`, `LAYOUT`, `DIALOG`), `layout_view_id` (FK, `ON DELETE SET NULL`), `use_layout_theme`, `theme_id` (FK, `ON DELETE SET NULL`), `localization_table_id`, `parameters_json`, `content_json`, `preview_png`, `version`, `status` (`DRAFT`, `PUBLISHED`) | `(realm, name)` |
| `menus` | `name`, `label`, `icon`, `allowed_roles`, `items_json` | `(realm, name)` |
| `localization_tables` | `name` (always `main`), `locale`, `tokens_json` | `(realm, name, locale)` |
| `themes` | `name`, `display_name`, `description`, `is_default`, `tokens_json` | `(realm, name)`; one default per realm |
| `state_definitions` | `name`, `display_name`, `description`, `base_type`, `rules_json` | `(realm, name)` |

Library content is stored in PostgreSQL rather than on disk. That keeps one backup (the database dump) and needs no
shared volume. List queries never read the content column. Downloads carry a strong `ETag` (the SHA-256) and
`Cache-Control: private, max-age=31536000, immutable`.

A view has one content. Saving a published view changes what readers see at once. Publishing runs the publish
checks and increments `version`.

## REST API overview

All endpoints are below `/api/{realm}/view-studio`. They take and return JSON with camelCase members, except the
view document, which keeps capitalised member names. The complete reference is [api.md](api.md).

| Area | Endpoints |
|---|---|
| Service | `GET /info` |
| Widgets | `GET/POST /widgets`, `GET /widgets/{id}`, `module.js`, `style.css`, `PUT .../draft`, `POST .../publish`, `.../deprecate`, `.../clone`, `DELETE` |
| Libraries | `GET /libraries`, `PUT /libraries/{package}/{version}/{file}`, `DELETE /libraries/{id}`, `GET /libs/...`, `GET /importmap.json` |
| Built-ins | `POST /builtins/sync` |
| Views | `GET/POST /views`, `GET/PUT/DELETE /views/{id}`, `POST .../publish`, `.../clone`, `GET /views/{id}/runtime`, `GET /views/by-name/{name}/runtime` |
| Menus | `GET/POST /menus`, `GET/PUT/DELETE /menus/{id}`, `GET /menus/by-name/{name}`, `GET /menus/{name}/effective`, `POST /menus/{id}/preview`, `POST /menus/preview` |
| Localization | `GET /localization`, `GET /localization/effective`, `GET/PUT/PATCH/DELETE /localization/{locale}` |
| Themes | `GET/POST /themes`, `GET /themes/default`, `GET /themes/by-name/{name}`, `GET/PUT/DELETE /themes/{id}` |
| State definitions | `GET/POST /states`, `GET /states/by-name/{name}`, `GET/PUT/DELETE /states/{id}` |
| Packaging | `GET /dependencies`, `GET /usage`, `POST /export/plan`, `POST /export`, `POST /import/plan`, `POST /import` |

## Roles and realms

Roles are the client roles of the `openremote` client. OpenRemote's roles are atomic (no role implies another), so
each endpoint lists the roles it accepts:

| Marker | Accepts | Used for |
|---|---|---|
| R | `read:insights`, `write:insights` or `write:admin` | reading, running views |
| W | `write:insights` or `write:admin` | views, menus, localization, themes, state definitions, export, import |
| A | `write:admin` | widget code and libraries |

Visibility:

- Without W, only `PUBLISHED` views are visible; a `DRAFT` view answers 404 like an unknown id.
- Without A, only widgets that were published at least once are visible, and without their draft.
- The stored menu documents (with their role lists) are served to W only. Readers get the effective menu, filtered
  on the server.

### The effective realm

Every request works on exactly one realm, decided once on the server before any resource code runs:

- Without a `targetRealm` query parameter it is the realm in the path. The platform validates the token against
  that realm, so a token of another realm gets 401.
- `targetRealm` must match `^[A-Za-z0-9._-]{1,255}$` and appear at most once, otherwise 400.
- If `targetRealm` names the path realm, nothing changes.
- If `targetRealm` names another realm and the caller is not a super user, the answer is 403 `FORBIDDEN` ("Only a
  super user may name a target realm"). The answer is the same whether that realm exists or not.
- If the caller is a super user (realm `master` with the realm role `admin`), the platform's realm check decides.
  The target realm then becomes the effective realm.

This is how the Manager's own pages show other realms to a super user: the token stays on `/api/master/...` and the
target realm is a parameter.

URLs that the server hands out carry `targetRealm` when the request did, so they can be used as they are. Examples
are the `Location` header, library URLs and the import map. Audit columns always record the user name from the
token.

In the browser, a super user's session is bound to the pair of sign-in realm and target realm. It follows the realm
picker of the Manager; an editor with unsaved changes asks before the page switches realm. On a target realm the
runtime refuses to run `CUSTOM_REST` sources, because their path names a realm whose API the `master` token cannot
call.

## Security

| Threat | Control |
|---|---|
| Reading or writing another realm | effective realm decided once from the verified token; realm in every `WHERE`; 404 for ids of another realm |
| Misuse of `targetRealm` | pattern check, the same 403 for every caller who is not a super user, the platform's realm check for super users, only ever bound as an SQL parameter |
| Code uploaded by an operator | widget and library writes need `write:admin`; view writes need `write:insights` |
| A broken or hostile draft widget | runs only in the sandboxed preview frame: opaque origin, no token, no network |
| A hostile published widget | admin-only authoring, publish audit columns, draft and published versions kept apart |
| SQL injection | prepared statements only; identifiers are never built from input |
| Path traversal in library file names | file name pattern, no `..`; names are stored as data, never used as file paths |
| Script injection through uploads | content type allow list (`text/javascript`, `application/javascript`, `text/css`), `X-Content-Type-Options: nosniff`, UTF-8 check, no NUL bytes |
| Storage exhaustion | size limits per file, per document and per realm, and count limits per realm |
| Lost updates | optimistic `revision`, 409 on mismatch |
| Token leak or SSRF through `CUSTOM_REST` | only relative paths below the realm's own `/api/<realm>/`; no `..`, `//`, scheme, encoded separators or white space |
| Unsafe links in menus and navigation | allow rule: `http(s)://` with a host, `mailto:`, or a path starting with `/` or `#` |
| CSS injection through themes | token names `--vs-*` / `--or-*` only; values without `;{}<>\`, control characters, `url(`, `expression(`, `@import`, `javascript:`, `image(`, `image-set(`, `src(`; applied only with `style.setProperty` |
| Malicious bundles | read in memory only, entry names checked, sizes counted uncompressed, SHA-256 of every item verified, one transaction |
| Extension failure | start-up errors disable the View Studio API only (503) |

### Sessions and tokens

The studio and the run page sign in with OpenID Connect against the realm's public `openremote` client. They use
the authorization code flow with PKCE (S256), and the Keycloak session of the Manager is reused, so there is no
second login.

- Tokens live in memory only, never in `localStorage`.
- Only the PKCE verifier and `state` are kept in `sessionStorage`, for the length of the redirect.
- Every request gets a token valid for at least 20 seconds: the client refreshes it first, then tries a silent
  sign-in, then redirects.
- The API client refuses to send a token to any origin other than the page's.
- The event socket URL carries the token, because the platform expects it there. The URL is never logged.

### Widget sandbox

The Widget Studio never runs draft code in the page:

- The preview is `<iframe sandbox="allow-scripts" src="sandbox.html">`. The frame has an opaque origin, so it gets
  no cookies, no token and no access to the parent.
- `sandbox.html` sets its own content security policy:
  `default-src 'none'; script-src 'self' blob: 'unsafe-inline'; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:`.
  It has no `connect-src`, so preview code cannot reach the network.
- The page fetches library sources with its token and sends the texts to the frame with `postMessage`. The frame
  turns them into blob URLs. Messages are validated on both sides, and the parent checks `event.source`.
- Editor changes are sent 300 ms after the last keystroke.
- A watchdog pings the frame every second. If no answer comes for 3 seconds, the frame is removed and the preview
  shows "Preview stopped".
- The frame also instruments `while` and classic `for` loops in widget code with a guard that throws after 1.5 s
  without an event-loop turn.

Published widgets run in the page, in their own open shadow root. **A shadow root is a style boundary, not a
security boundary.** A published widget can do anything the viewing user can do in the Manager. This is why
publishing needs `write:admin`.

## Runtime model

```mermaid
flowchart TB
  HOST["view host (run page)<br/>location, history, layout reuse"]
  subgraph L["layout ViewInstance"]
    LW["widget hosts<br/>(header, menu-nav, view-slot)"]
    LS["store, bindings, data sources"]
  end
  subgraph P["page ViewInstance"]
    PW["widget hosts"]
    PS["store, bindings, data sources"]
  end
  SOCK["shared event socket<br/>one per page, reference counted"]
  PRES["presentation<br/>texts, theme, state definitions"]
  HOST --> L
  HOST --> P
  P -. mounted inside .-> LW
  LS --> SOCK
  PS --> SOCK
  PRES --> L
  PRES --> P
```

- **View instance.** Each view instance owns all of one loaded view: its widget hosts, value store, data sources,
  timers, live subscriptions and an `AbortController`. Several can live on one page: a layout and its page, or the
  builder canvas. `destroy()` releases everything; nothing is global.
- **Load sequence.** A view loads in this order:
  1. read the view document;
  2. load every widget type once (widget list, import map and libraries are fetched once per page);
  3. build the widget tree top down;
  4. create the store and the data sources;
  5. register bindings and event links;
  6. apply the parameters;
  7. push the initial values;
  8. start the `AutoLoad` sources, live subscriptions and refresh timers;
  9. emit the view event `Loaded`.

  A widget type that fails to load or mount is replaced by an inline error box; the rest of the view keeps working.
- **Store and bindings.** The store holds one value per endpoint (area, id, property). Writes are collected and
  flushed once per microtask. In each pass, every binding whose source changed delivers its value: read (with an
  optional sub path), converted between base types, then written. Each widget gets one `update` per flush. A flush
  may cause further writes; after 20 passes the cycle is cut and reported.
- **Feedback loops.** A loop that leaves the store between passes (a widget writes an output in `update`, the output
  is bound back to its input, or an event handler emits the event that triggers it) starts a new flush on every
  hop, by microtask, and would keep the browser's main thread busy forever. So flushes that follow each other by
  microtask are limited to 200 per task, and so are the `update` calls of one widget. Past the limit the rest waits
  for the next task (timers, input and rendering run in between). A normal page needs far fewer: about 12 flushes
  and 32 updates per task while a page loads. If the loop is still going after three tasks, it is cut: the pending
  values and queued event handlers are dropped and one console warning names the view, the endpoints, the bindings
  and the event links. The cut is also listed under cycles in the diagnostics (`?debug=1`). Navigation and host
  steps have their own guard of 200 repeats per task.
- **Data sources.** Asset query, asset attributes, datapoints, attribute write, custom REST and navigate. They call
  the platform with the viewer's own session. The latest call wins; a source that is missing a required input stays
  idle. Details: [views.md](views.md#data-sources).
- **Event socket.** One connection per page is shared by all sources and opened on first use. There is one server
  subscription per asset and attribute set, reference counted. Live values are published at most once per animation
  frame and at most every 250 ms per source, so widgets get a steady rate whatever the event rate. Reconnects back
  off from 1 s to 30 s.
- **Events.** A link connects a widget, data source or view event to a widget or data source service. Handlers run
  after the current store flush, so values bound from the same user action are already delivered.
- **Layouts and the view slot.** The view host reads a page together with the name of its layout. If the layout is
  already shown, only the page is replaced inside the layout's `view-slot`. The layout's store, data sources, menu
  state and scroll position stay.
- **Navigation.** Each navigation is one history entry, and the latest navigation wins. If only the parameters
  change on the same view, the page is not remounted; it gets the view event `ParametersChanged`. Details:
  [navigation.md](navigation.md).
- **Presentation.** Each host has one presentation object. It loads the effective texts of the locale, the theme and
  the state definitions once. Locale and theme switches reach every widget without a remount. Details:
  [presentation.md](presentation.md).

## Manager integration

The Manager UI is one pre-built bundle with its header entries compiled in, and it has no extension point for
pages. View Studio therefore integrates in two layers, and the product never depends on the second one:

| Layer | What | On an OpenRemote upgrade |
|---|---|---|
| 1. Studio app | the static app at `/view-studio/` with its own shell and run page | nothing to do |
| 2. Manager tabs | one `<script src="/view-studio/manager-boot.js?v=<build id>"></script>` before `</head>` of the Manager's `index.html` | generate the patched `index.html` again from the new image |

How the second layer works:

- **Delivery.** [`deploy/patch-manager-index.sh`](../deploy/patch-manager-index.sh) reads the pristine
  `/opt/web/manager/index.html` from the Manager image. It inserts exactly one script line and writes the result to a
  host file, which Compose bind mounts over the original. `--remove` writes the pristine file back.
- **The boot script.** `manager-boot.js` is a classic script loaded before the Manager bundle. It wraps
  `customElements.define`. When `or-app` is defined, it extends its `doAppConfigInit` method, which runs once before
  the Manager registers its routes. There it adds two page providers, `views` and `widgets`, to `appConfig.pages`,
  and inserts two header entries after `insights` in every header menu (`superUserHeader` and each realm's
  `header.mainMenu`). Every step is wrapped: on any error the Manager starts unchanged.
- **Mounting.** When the Manager creates one of the two pages, the boot script imports
  `manager-shell.js?v=<build id>` and mounts the Views or Widgets page into the element. Inside the Manager the pages
  keep their own hash routes (`#/views/...`, `#/widgets/...`).
- **Session.** Inside the Manager, the session is the Manager's own Keycloak session. To follow the realm picker of
  a super user, the shell reads the realm the Manager displays from the `or-app` element's store.
- **Manager internals used:** `or-app`, `doAppConfigInit`, `appConfig.pages`, `superUserHeader`,
  `realms[*].header.mainMenu`, `_getConfig`, and `_store` (`state.app.realm`). If a release renames them, the two
  tabs are missing (or the studio stays on the sign-in realm), and `/view-studio/` keeps working.
- **Run page.** Run always opens the stand-alone page `/view-studio/#/run/<view>` in its own browser tab, never
  inside the Manager.

## Performance and hardening

The frontend test suite (Vitest with happy-dom and fake timers) asserts the following. The figures are counts
under the test environment, not browser timings.

- A view of 60 widgets with three data sources mounts and unmounts. Afterwards no subscription, timer, resize
  observer, `ctx` listener, widget element or window or document listener is left.
- 1000 live attribute events, on an asset attributes source and on a live asset query of 200 rows, give at most one
  publish per 250 ms and at most one widget update per publish. The last value of every attribute arrives, and the
  internal maps have the same size after 500 and after 1000 events.
- 200 navigations between two pages in a layout keep one layout mount. Every page instance is destroyed, including
  each widget's `destroy()` once, even when one of them throws. Subscriptions and listeners return to the level of
  the page shown.
- 100 locale switches and 100 theme switches remount nothing and add no listener.
- A load that is aborted at any stage settles at once, aborts its requests and mounts nothing afterwards.
- A benchmark streams 30 events per second for 60 simulated seconds into one asset of 22 attributes, shown in
  tables, a value display and a chart. It produces 236 store flushes and streamed chart updates, and creates no
  DOM element during streaming.

The backend unit tests measure the usage scan. A scan over 500 views of 100 nodes each takes about 0.25 s in the
JVM (parse and scan, without the database). Bundle import is tested with 200 views, 20 widgets and 5 libraries.
The tests also refuse ZIP bombs, path traversal, duplicate entries, wrong hashes, oversized entries and truncated or
non-ZIP bodies, and leave the database unchanged.

In a browser, `viewStudioStats()` on a run page (and `stats()` on `<or-view-host>` and `<or-view-runtime>`) returns
the counters the tests assert on. `?debug=1` on a run page shows a diagnostics panel with per-phase load timings,
data source status, live statistics and the builder validator's result for the running view.

## Limitations

- **Platform version.** Built for and tested with OpenRemote Manager 1.36.0 only.
- **Manager tabs.** The Views and Widgets tabs rely on internals of the Manager's UI bundle (listed above). The
  patched `index.html` must be generated again after every OpenRemote image update. The Manager serves the app
  folder without cache headers; a browser that keeps an old `index.html` loads the older boot script until the
  Manager page is reloaded.
- **Widget code.**
  - The server has no JavaScript engine. It checks the manifest, the exports and the imports of widget code, but not
    its syntax.
  - A published widget runs with the viewing user's session.
  - No content security policy is added to the Manager; that would need changes to the reverse proxy.
- **Views.**
  - A view has one content: saving a published view changes it for readers immediately.
  - The view type `DIALOG` is stored and validated, but there is no runtime function that opens a view as a dialog.
  - The run page always opens in its own browser tab.
- **Asset query live updates.**
  - A live asset query follows the attribute values of the assets it returned, not the set of assets. New, deleted
    or renamed assets appear on the next run of the query.
  - Above 500 assets the result is not followed live.
  - The subscriptions are sent one after another, so 500 assets need 500 round trips before every row is live.
- **Target realm.** `CUSTOM_REST` sources do not run when a super user works on a target realm.
- **Built-in widgets.**
  - The data table has no sorting.
  - After its library is deleted, a published built-in (the ECharts chart) keeps its version and its old
    dependency, and fails to load in the browser until the library is uploaded again.
- **Menus.** A menu named `effective` cannot be read through `GET /menus/by-name/{name}`: JAX-RS routes
  `/menus/by-name/effective` to the effective menu of a menu named `by-name`. Read such a menu by id.
- **Localization keys.**
  - Only literal `ctx.t('key')` calls in widget code are found by the dependency scan. Keys built at run time must
    be declared in the manifest's `localizationKeys`.
  - Localization keys are not delete protected.
- **Built-in publishing is one way.** Once the ECharts library has been uploaded or imported into a realm, the
  built-in chart is published there; deleting the library does not take that back.
- **Size limits.** JSON request bodies are read as text without a bound of their own below the platform's request
  limit. The documents inside them are limited (for example 2 MiB for a view's content).
- **Concurrency.** Deleting a widget while another user saves a view that starts to use it is not guarded; the
  view then names a missing widget and cannot be published until the widget exists again.
- **Untested.** Two Manager instances starting the migration at the same time, and the per-realm quotas on a live
  server.
