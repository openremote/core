# REST API reference

All endpoints are relative to `/api/{realm}/view-studio` on the Manager. They need a bearer token issued by the
Keycloak realm in the path (the public client `openremote` is what the studio itself uses). This page lists every
endpoint with its role, request, response and errors.

- [Conventions](#conventions)
- [Roles](#roles)
- [The effective realm](#the-effective-realm)
- [Errors](#errors)
- [Limits](#limits)
- [Service info](#service-info)
- [Widgets](#widgets)
- [Built-in widgets](#built-in-widgets)
- [Libraries and the import map](#libraries-and-the-import-map)
- [Views](#views)
- [Menus](#menus)
- [Localization](#localization)
- [Themes](#themes)
- [State definitions](#state-definitions)
- [Dependencies and usage](#dependencies-and-usage)
- [Delete protection](#delete-protection)
- [Export and import](#export-and-import)

## Conventions

- **JSON.** Requests and responses are JSON with camelCase member names. The exception is the view document
  (`content`), which keeps capitalised member names (`UI`, `Properties`, `DataBindings`, ...).
- **Timestamps and ids.** Timestamps are ISO-8601 strings in UTC. Ids are UUID strings.
- **Request bodies.** Bodies are read as text. Malformed JSON, or a missing body where one is required, gives
  400 `VALIDATION_FAILED`.
- **Unknown members.** Unknown members in a request body are rejected with 400 `VALIDATION_FAILED`.
- **Null and absent.** In requests, `null` and an absent member mean the same. Responses omit members that do not
  apply, rather than sending `null`. Arrays such as `dependencies`, `usedByWidgets` and `details` are never omitted;
  they are `[]` when empty.
- **Ids in paths.** A path id that is not a canonical UUID (8-4-4-4-12 hex) gives 404 `NOT_FOUND`. An id that belongs
  to another realm gives exactly the same 404 as an unknown id.
- **Filters.** `q` in list endpoints is a literal, case-insensitive substring: `%`, `_` and `\` have no wildcard
  meaning.
- **Names.** Widgets, views, menus, themes, state definitions and widget manifests use names that match
  `^[a-z][a-z0-9-]{2,62}$`. Names are unique per realm and kind, and some are reserved because the frontend addresses
  objects by name in its routes:
  - view names `menus`, `run`, `new`, `localization`, `themes` and `states`;
  - menu, theme and state definition name `new`.

  A reserved name is refused on create and clone with 400, path `name`, message "is reserved ...".
- **Optimistic locking.** Every object has a `revision`. Every write that names an existing object (`PUT`,
  `publish`, `deprecate`, and some deletes) carries the `revision` the caller last read. A stale revision gives
  409 `CONFLICT`. A successful write increments `revision`.
- **Scoped package names.** A scoped package name (`@scope/name`) is sent URL encoded as one path segment
  (`%40scope%2Fname`).

## Roles

Roles are client roles of the `openremote` client. They are atomic in OpenRemote (no role implies another), so the
extension lists the accepted roles per endpoint:

| Marker | Accepts |
|---|---|
| R | `read:insights`, `write:insights` or `write:admin` |
| W | `write:insights` or `write:admin` |
| A | `write:admin` only |

Platform behaviour that the extension cannot change:

- A caller without the endpoint's role is refused by the platform with 403 and the platform's own body.
- A request without a token to a protected endpoint gets 403. An invalid token gets 401.
- The realm in the path selects the Keycloak realm that validates the token, so a token of another realm gets 401.
  This also applies to a super user of `master`.
- A super user (realm `master` with the realm role `admin`) passes the platform's realm check for every active realm,
  and has R, W and A on the effective realm.

## The effective realm

Each request works on exactly one realm. It is the realm in the path unless the query parameter `targetRealm` names
another realm:

| `targetRealm` | Result |
|---|---|
| absent | the path realm |
| given more than once, or not matching `^[A-Za-z0-9._-]{1,255}$` | 400 `VALIDATION_FAILED`, path `targetRealm` |
| equal to the path realm | the path realm |
| another realm, caller is not a super user | 403 `FORBIDDEN` with the error body, message "Only a super user may name a target realm"; the same whether that realm exists or not |
| another realm, caller is a super user | the platform's realm check decides (an unknown or disabled realm is 403 from the platform); otherwise that realm |

Everything this page says about "the realm" means the effective realm. That covers ids, names, limits, lists, the
import map, built-in sync, export, import, usage, dependencies, menus, localization, themes, states, and the `realm`
of `GET /info`.

URLs the server returns (`Location`, a library's `url`, the URLs of the import map) are on the path realm. When the
request named a target realm, they also carry `targetRealm=<realm>`. Audit members (`createdBy`, `updatedBy`,
`publishedBy`) record the user name of the token.

## Errors

Every 4xx and 503 answer produced by the extension has this body (`Content-Type: application/json`):

```json
{"error": "VALIDATION_FAILED", "message": "Manifest is invalid", "details": [{"path": "manifest.properties.title.baseType", "message": "unknown base type TEXT"}]}
```

| HTTP | `error` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | invalid request, name, manifest, parameters, content, library file, or enum value |
| 403 | `FORBIDDEN` | a refused `targetRealm`; an import that needs `write:admin` |
| 404 | `NOT_FOUND` | id unknown in this realm, malformed id, or object not visible to the caller |
| 409 | `CONFLICT` | duplicate name, stale `revision`, change or delete of a built-in widget, deprecate before the first publish, an import in mode `fail` whose objects exist and differ |
| 409 | `IN_USE` | delete of an object that others use, without `force=true` ([Delete protection](#delete-protection)); the body also has `usedBy` and `count` |
| 413 | `TOO_LARGE` | a size limit or a per-realm count limit is exceeded |
| 503 | `UNAVAILABLE` | the extension could not start (for example a failed migration); every endpoint answers this |

401 and other 403 answers come from the platform and have no body contract.

`details` lists every problem found, not only the first. Detail paths:

- **Manifest problems:** `manifest.<...>`, for example `manifest.properties.title.defaultValue` or
  `manifest.services[1]`.
- **View parameters:** `parameters.<name>.<...>`, for example `parameters.assetId.baseType`.
- **View document:** `content.<...>`, for example `content.UI.Widgets[1].Properties.Id`,
  `content.Data.Machines.SourceType` or `content.Events[0].HandlerService`.
- **Simple fields:** the request member, for example `name`, `displayName`, `revision` or `layoutViewId`.
- **Widget publish checks:** `code`.
- **Library uploads:** `package`, `version`, `file`, `format`, `Content-Type` or `body`.
- **`IN_USE`:** the name of each user.
- **Refused imports:** `<kind>:<name>`, followed by `:<path>` when the problem has one, for example
  `view:machine-overview:content.UI.Properties.Type`.

## Limits

| Limit | Value | Answer |
|---|---|---|
| widget code | 1 MiB | 413 |
| widget CSS | 256 KiB | 413 |
| widget manifest | 64 KiB | 413 |
| view content (compact UTF-8 JSON) | 2 MiB | 413 |
| library file | 10 MiB | 413 |
| libraries per realm | 200 MiB in total | 413 |
| widgets per realm | 2000 (built-ins do not count) | 413 |
| views per realm | 5000 | 413 |
| themes per realm | 500 | 413 |
| state definitions per realm | 1000 | 413 |
| localization request body | 1 MiB | 413 |
| keys per locale | 5000 | 400 |
| locales per realm | 200 | 413 |
| menu items and roles (compact JSON) | 2 MiB | 413 |
| dependency closure | 2000 objects | 400 |
| bundle | 64 MiB uncompressed, 5000 entries; `bundle.json` and each view, menu, theme or state file 4 MiB; each localization file 8 MiB | 413 |
| export roots / import asset mappings | 200 each | 400 |

The first eight limits are reported by `GET /info`.

## Service info

### `GET /info` (R)

```json
{"name": "view-studio", "version": "0.1.0", "schemaVersion": 2, "realm": "master",
 "limits": {"widgetCodeBytes": 1048576, "widgetCssBytes": 262144, "manifestBytes": 65536,
            "viewContentBytes": 2097152, "libraryFileBytes": 10485760, "libraryRealmBytes": 209715200,
            "widgetsPerRealm": 2000, "viewsPerRealm": 5000},
 "permissions": {"read": true, "writeViews": true, "writeWidgets": false}}
```

- `schemaVersion` is the highest applied database migration.
- `permissions` describes the caller: `read` is R, `writeViews` is W, `writeWidgets` is A.

## Widgets

Summary object (list items, and the base of the full object):

```json
{"id": "…", "realm": "master", "name": "echarts-line", "displayName": "ECharts Line Chart", "category": "Charts",
 "icon": "chart-line", "isBuiltin": false, "isContainer": false, "version": 0, "status": "DRAFT",
 "dependencies": ["echarts@5.5.0"], "revision": 1, "hasDraft": true,
 "createdAt": "…", "updatedAt": "…", "createdBy": "alice", "updatedBy": "alice",
 "publishedAt": "…", "publishedBy": "alice"}
```

- **Full object.** The summary plus `published: {"code", "css", "manifest"}` (only when `version > 0`), plus, for
  callers with A only, `draft: {"code", "css", "manifest"}`.
- **`status`** is `DRAFT` (never published), `PUBLISHED` or `DEPRECATED`.
- **`hasDraft`** is true whenever draft code is stored; it stays true after a publish.
- **`isContainer`** follows the published manifest once there is one, the draft manifest before that.

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /widgets?status=&category=&q=` | R | `q` matches name or display name | 200, array of summaries ordered by `name`. Callers without A only see widgets with `version > 0` |
| `POST /widgets` | A | `{"name", "displayName", "category"?, "icon"?, "code", "css"?, "manifest"}`; `code` (may be `""`) and `manifest` are required, `css` defaults to `""` | 201 full object, `Location` header. 409 on a duplicate name |
| `GET /widgets/{id}` | R | | 200 full object. Without A: 404 if `version` is 0 |
| `GET /widgets/{id}/module.js` | R | | 200 `text/javascript; charset=utf-8`, the published code, `ETag: "<id>-<version>"`, 304 on a matching `If-None-Match`. 404 if never published |
| `GET /widgets/{id}/style.css` | R | | the same for the published CSS (`text/css; charset=utf-8`); empty body if none |
| `PUT /widgets/{id}/draft` | A | `{"revision", "displayName"?, "category"?, "icon"?, "code"?, "css"?, "manifest"?}`; absent members stay unchanged | 200 full object. 409 for a built-in |
| `POST /widgets/{id}/publish` | A | `{"revision"}` | 200 full object: `version + 1`, `status` `PUBLISHED`, published side = draft, `dependencies` recomputed. 400 with details if the checks fail. 409 for a built-in |
| `POST /widgets/{id}/deprecate` | A | `{"revision"}` | 200 full object, status `DEPRECATED`. 409 if never published, or for a built-in |
| `POST /widgets/{id}/clone` | A | `{"name", "displayName"?}` | 201 new widget (`version` 0, not built-in). It gets the draft (or, without a draft, the published) code, CSS and manifest. The manifest `name` is rewritten to the new name, and the manifest `displayName` to the given display name |
| `DELETE /widgets/{id}?force=` | A | `force` `true` or `false` (default) | 204. 409 `CONFLICT` for a built-in, also with `force`. 409 `IN_USE` if any view (draft or published) has a node of this type, unless `force=true` |

Further rules:

- A `DEPRECATED` widget stays listed and its `module.js` stays served, so existing views keep working. A view that
  uses it cannot be published. Publishing the widget again makes it `PUBLISHED`.
- The server treats the `manifest` member as authoritative. It does not execute code and does not compare the
  member with the manifest the code exports; the Widget Studio keeps the two in sync.

### Manifest

```json
{"name": "echarts-line", "displayName": "ECharts Line Chart", "category": "Charts", "icon": "chart-line",
 "isContainer": false, "isFlexContainer": false, "defaultSize": {"width": 480, "height": 300},
 "properties": {
   "Data": {"baseType": "DATATABLE", "isBindingTarget": true, "defaultValue": []},
   "Title": {"baseType": "STRING", "isBindingTarget": true, "defaultValue": "[[chart.title]]", "localizable": true},
   "SelectedPoint": {"baseType": "JSON", "isBindingSource": true}
 },
 "events": ["PointClicked"],
 "services": ["Resize", "ResetZoom"],
 "localizationKeys": ["chart.empty"]}
```

Unknown members are rejected at the top level, in `defaultSize` and in every property definition.

| Member | Type | Rule |
|---|---|---|
| `name` | string | required, the name pattern, equal to the widget name |
| `displayName` | string | required, 1 to 120 characters, not blank |
| `category` | string | required, 1 to 60 characters, not blank |
| `icon` | string | optional, `^[a-z0-9-]{1,60}$` |
| `isContainer` | boolean | optional, default `false` |
| `isFlexContainer` | boolean | optional, default `false`; `true` only together with `isContainer: true` |
| `defaultSize` | object | optional, `{"width", "height"}`, integers 16 to 4000 |
| `properties` | object | required, at most 200 entries, keys `^[a-zA-Z][a-zA-Z0-9]{0,62}$` |
| `properties.*.baseType` | string | required, a base type (below) |
| `properties.*.isBindingTarget` | boolean | optional, default `false` |
| `properties.*.isBindingSource` | boolean | optional, default `false` |
| `properties.*.defaultValue` | any | optional, must match `baseType`; `null` always matches |
| `properties.*.localizable` | boolean | only with base type `STRING` |
| `properties.*.editor` | string | optional: `text`, `number`, `toggle`, `color`, `select`, `code`, `columns` (base type `JSON` only), `menu`, `state`, `theme` (base type `STRING` only) |
| `properties.*.options` | array | required with editor `select` (non-empty, distinct values of the base type), not allowed otherwise |
| `properties.*.references` | string | optional, base type `STRING` or `JSON` only: `view`, `menu`, `theme` or `state`. Every string in the value that is a valid name counts as a reference of that kind (at any depth of a JSON value; member names excluded) |
| `events` | array of strings | required, at most 50, each `^[A-Z][A-Za-z0-9]{0,62}$`, no duplicates |
| `services` | array of strings | required, at most 50, same pattern, no duplicates |
| `localizationKeys` | array of strings | optional, at most 200, no duplicates. Each entry is a key (`^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`) or a prefix form `<key>.*` that stands for every key starting with `<key>.` |

**Base types:**

| Base type | Values |
|---|---|
| `STRING`, `NUMBER`, `BOOLEAN` | plain JSON values |
| `DATETIME` | an ISO-8601 string or epoch milliseconds |
| `DATATABLE` | an array of row objects, or the object form `{"columns": [{"name": "a", "baseType": "NUMBER"}], "rows": [{"a": 1}]}` (exactly `columns` and `rows`) |
| `JSON` | any JSON value |
| `ANY` | any value |

### Draft save and publish checks

**Draft save** (400 or 413) checks:

- the name pattern;
- the manifest schema;
- that `manifest.name` equals the widget name;
- the size limits.

Draft code is not checked, so work in progress can be saved.

**Publish** (400; path `code` except for manifest problems) checks everything above, plus:

- the code is not blank;
- the code contains `export default`;
- the code exports `manifest` (`export const manifest` or `export { manifest }`);
- every bare import specifier resolves to an `ESM` library in `imports` of the realm import map. This covers static
  `import ... from 'x'`, `import 'x'`, `export ... from 'x'` and dynamic `import('x')` with a string literal. A
  package that exists only as `UMD` or `CSS` does not resolve;
- there are no relative (`./`, `../`), absolute (`/`) or URL (`http:`, `https:`, `data:`, `blob:`) specifiers. A
  widget is a single module.

After a successful publish, `dependencies` is the sorted list of `package@version` actually used. A bare name
resolves to the highest version at publish time.

## Built-in widgets

Twelve widgets ship in the JAR: `flex-container`, `grid-container`, `absolute-container`, `value-display`,
`button`, `text-input`, `data-table`, `echarts-chart`, `view-slot`, `menu-nav`, `locale-select`, `theme-select`.

- **Installation.** They are installed into each realm as ordinary widget rows with `isBuiltin: true` and
  `createdBy` / `publishedBy` `view-studio`, and served like any other widget.
- **Read only.** Draft save, publish, deprecate and delete answer 409 `CONFLICT` ("Built-in widgets are read only;
  clone it"). This check comes before validation and before the revision check. Clone works and gives an editable
  copy.
- **Reference.** Their properties, events and services are listed in
  [widgets.md](widgets.md#built-in-widgets).

### `POST /builtins/sync` (A)

Forces the sync of the realm. A request body, if any, is ignored. 200:

```json
{"installed": ["flex-container"], "updated": [], "published": ["flex-container"],
 "pending": [{"name": "echarts-chart", "missing": ["echarts"]}], "skipped": [], "failed": []}
```

| Member | Meaning |
|---|---|
| `installed` | no row of that name existed; a built-in row was inserted |
| `updated` | the stored draft differed from the shipped files and was replaced |
| `published` | published by this sync: new, never published, changed, or the resolved `dependencies` changed |
| `pending` | built-ins whose imports do not resolve in the realm now, with the missing specifiers. Not an error: one that was never published stays `DRAFT`; a published one keeps its version and its old `dependencies` |
| `skipped` | a user widget of that name exists; it is not touched |
| `failed` | could not be loaded from the JAR, or its transaction failed (logged); normally empty |

All six arrays are always present. The call never answers 409.

When the sync runs:

- lazily, at most once per realm per Manager start, before the first `GET /widgets`, `GET /widgets/{id}` or
  `POST /views/{id}/publish` of that realm;
- after every library upload and delete;
- on this call;
- inside an import that creates a library.

A failed lazy sync is logged and does not fail the request that triggered it.

How the sync works:

- **Change detection.** It compares a SHA-256 over code, CSS and the canonical manifest. A new View Studio JAR with
  changed built-in files therefore updates and republishes them in each realm at the first sync after the start.
- **Locking.** Each built-in is handled in its own transaction under a realm advisory lock, which also serialises
  with library uploads and deletes.

## Libraries and the import map

Library object:

```json
{"id": "…", "realm": "master", "packageName": "echarts", "version": "5.5.0", "format": "ESM",
 "entryFile": "echarts.esm.min.js", "contentType": "text/javascript", "sha256": "…64 hex…", "sizeBytes": 1032134,
 "url": "/api/master/view-studio/libs/echarts/5.5.0/echarts.esm.min.js",
 "usedByWidgets": ["echarts-line"], "createdAt": "…", "createdBy": "alice"}
```

`format` is one of:

- `ESM`: an ES module, imported by widgets;
- `UMD`: a classic script, run once per page;
- `CSS`: a stylesheet, adopted with `ctx.useStyle`.

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /libraries` | R | | 200 array ordered by `packageName`, then version descending. Never contains content |
| `PUT /libraries/{package}/{version}/{file}?format=` | A | raw body; `Content-Type` `text/javascript`, `application/javascript` or `text/css` (parameters such as `; charset=utf-8` allowed); optional `format` `ESM`, `UMD` or `CSS` | 201 object, then the built-ins of the realm are synced. 409 if `package@version` exists (versions are immutable). 400 for a bad package, version or file name, a bad `Content-Type` or `format`, or an empty body, a body that is not UTF-8, or one that contains a NUL byte. 413 over the file or realm limit |
| `GET /libs/{package}/{version}/{file}` | R | | 200 content with the stored content type plus `; charset=utf-8`, `ETag: "<sha256>"`, `Cache-Control: private, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`; 304 on a matching `If-None-Match`. 404 if the file is not the stored `entryFile` |
| `DELETE /libraries/{id}?force=` | A | `force` `true` or `false` | 204. 409 `IN_USE` if a widget that is not built-in lists `package@version` in its `dependencies`, unless `force=true`. Built-ins never block the delete |

Upload rules:

- **Format.** Without `format`, a JavaScript content type stores `ESM` and `text/css` stores `CSS`. `format=UMD`
  needs a JavaScript content type. `format=ESM` and `format=CSS` are accepted when they agree with the content type.
- **File extension.** `.js` or `.mjs` for `ESM`, `.js` for `UMD`, `.css` for `CSS`.
- **Patterns.**
  - package: `^(@[a-z0-9][a-z0-9._-]{0,63}/)?[a-z0-9][a-z0-9._-]{0,127}$`;
  - version: `^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$` (at most 64 characters);
  - file: `^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$`, without `..`.

### `GET /importmap.json` (R)

```json
{"imports": {"echarts": "/api/master/view-studio/libs/echarts/5.5.0/echarts.esm.min.js",
             "echarts@5.5.0": "/api/master/view-studio/libs/echarts/5.5.0/echarts.esm.min.js"},
 "styles":  {"leaflet": "/api/master/view-studio/libs/leaflet/1.9.4/leaflet.css",
             "leaflet@1.9.4": "/api/master/view-studio/libs/leaflet/1.9.4/leaflet.css"},
 "scripts": {"chartjs": "/api/master/view-studio/libs/chartjs/4.4.0/chart.umd.js",
             "chartjs@4.4.0": "/api/master/view-studio/libs/chartjs/4.4.0/chart.umd.js"}}
```

- `imports` holds `ESM` libraries, `styles` holds `CSS` libraries and `scripts` holds `UMD` libraries. All three are
  always present.
- Each has one key per `name@version` and one bare `name` key for the highest version. Versions compare numerically
  by major, minor and patch, and a pre-release is lower than the same version without one.
- The `ETag` is derived from the realm's library set.

## Views

Summary object:

```json
{"id": "…", "realm": "master", "name": "machine-overview", "displayName": "Machine overview", "description": "…",
 "viewType": "PAGE", "layoutViewId": "…", "useLayoutTheme": true, "themeId": "…",
 "version": 0, "status": "DRAFT", "revision": 1, "hasPreview": false,
 "createdAt": "…", "updatedAt": "…", "createdBy": "alice", "updatedBy": "alice",
 "publishedAt": "…", "publishedBy": "alice"}
```

- **Optional members.** `layoutViewId`, `themeId`, `localizationTableId`, `description`, `publishedAt` and
  `publishedBy` are omitted when not set.
- **`viewType`** is `PAGE` (the default), `LAYOUT` or `DIALOG`.
- **Full object.** The summary plus `parameters` (`{}` when none) and `content`.

A view has one content:

- `POST /views` stores it as `DRAFT`, version 0.
- `PUT /views/{id}` replaces it after a structural check. Status and version do not change: a published view stays
  published, and readers see the new content at once.
- `POST /views/{id}/publish` runs the publish checks, sets `PUBLISHED` and increments `version`.

Callers without W only see `PUBLISHED` views. A `DRAFT` view is missing from their list, and reading it answers 404.

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /views?type=&status=&q=` | R | `type` `PAGE`, `LAYOUT` or `DIALOG`; `status` `DRAFT` or `PUBLISHED`; `q` matches name or display name | 200 array of summaries ordered by `name` |
| `POST /views` | W | `{"name", "displayName", "description"?, "viewType"?, "layoutViewId"?, "useLayoutTheme"?, "themeId"?, "parameters"?, "content"?}` | 201 full object, `Location` header. 409 on a duplicate name |
| `GET /views/{id}` | R | | 200 full object. Without W: 404 for a `DRAFT` |
| `GET /views/by-name/{name}/runtime` | R | | 200 full object, plus `layout: {"id", "name"}` when the view has a layout and `theme: {"id", "name", "revision", "tokens"}` when it has a theme. Without W: 404 for a `DRAFT`. 404 for an unknown name or a name off the pattern. No `ETag` |
| `GET /views/{id}/runtime` | R | | the same body and visibility, by id |
| `PUT /views/{id}` | W | `{"revision", "displayName"?, "description"?, "viewType"?, "layoutViewId"?, "useLayoutTheme"?, "themeId"?, "parameters"?, "content"?}`; absent members stay unchanged; `"layoutViewId": ""` and `"themeId": ""` clear them | 200 full object |
| `POST /views/{id}/publish` | W | `{"revision"}` | 200 full object, `version + 1`, `PUBLISHED`. 400 with details if the checks fail |
| `POST /views/{id}/clone` | W | `{"name", "displayName"?}` | 201 new `DRAFT` view (version 0) with a copy of the parameters, the content and the theme |
| `DELETE /views/{id}?force=` | W | `force` `true` or `false` | 204. 409 `IN_USE` if another view uses it as its layout, navigates to it (a `NAVIGATE` source's `Config.view`, a `view-slot`'s `DefaultView`, or a property with `references: "view"`), or a menu has a `VIEW` item for it, unless `force=true`. A forced delete clears `layoutViewId` of the views that used it as a layout |

Rules for the members:

- **`displayName`** is 1 to 120 characters and may contain `[[key]]` tokens; the server does not check the keys.
  **`description`** is at most 2000 characters.
- **`layoutViewId`** must be a view of the same realm with type `LAYOUT`, not the view itself, and not a view whose
  own layout chain leads back to it. Otherwise 400, path `layoutViewId`.
- **Layouts do not nest.** A view of type `LAYOUT` or `DIALOG` cannot have a `layoutViewId`. Create, update and
  publish answer 400, path `layoutViewId`, "a view of type LAYOUT cannot have a layout". On update the stored type and
  layout after the change count, so changing a page with a layout to `LAYOUT` must send `"layoutViewId": ""` in the
  same request.
- **`themeId`** must be a theme of the same realm, otherwise 400, path `themeId`. When the theme is deleted with
  `force=true`, the view loses it without a revision change.
- **Default content.** A create without `content` stores:

  ```json
  {"schemaVersion": 1,
   "UI": {"Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View"}, "Widgets": []},
   "Data": {}, "DataBindings": [], "Events": []}
  ```

### Parameters

`parameters` is an object: `{"<name>": {"baseType": "STRING", "default": "…", "required": false}}`.

- Names match `^[a-zA-Z][a-zA-Z0-9]{0,62}$`; at most 50 parameters.
- `baseType` is required and is one of the seven base types.
- `default` must match the base type; `null` always matches.
- `required` is a boolean. Unknown members are rejected.

Parameters are the properties of the `View` area of the document.

### Content checks

The document format is described in [views.md](views.md). The server checks the following on create and update,
together with the parameters, and again on publish. Problems are reported with `content.<...>` paths (400), and
content over 2 MiB is 413.

- **Document.** `schemaVersion` is the integer 1. Allowed members are `schemaVersion` and `UI` (both required),
  `Data` (object), `DataBindings` and `Events` (arrays).
- **Widget node.** Exactly `{"Properties": {...}, "Widgets": [...]}`. Required in `Properties`:
  - `Id`: `^[a-zA-Z][a-zA-Z0-9_-]{0,62}$`, unique in the document;
  - `Type`: a widget name;
  - `Area`: `View` for the root, `UI` for every other node.

  Other members of `Properties` are property values and are not checked by the server. The tree is at most 20
  levels deep (the root counts) and has at most 500 nodes.
- **Data sources.** Keys of `Data` match `^[a-zA-Z][a-zA-Z0-9_]{0,62}$`. Each source has:
  - `Id`: required, node id pattern, unique among sources;
  - `SourceType`: required, one of `ASSET_QUERY`, `ASSET_ATTRIBUTES`, `ASSET_DATAPOINTS`, `ATTRIBUTE_WRITE`,
    `CUSTOM_REST`, `NAVIGATE`;
  - `Config`: required object;
  - `AutoLoad`, `LiveWebSocket`: booleans, default `false`;
  - `RefreshIntervalSec`: integer 0 to 86400;
  - `Parameters`: object.

  Type-specific checks:
  - **`CUSTOM_REST`.** `Config.path` is required and must start with `/api/<realm>/` (the effective realm). It may
    not contain `..`, `//`, a backslash, a scheme, a percent-encoded dot, slash or backslash, or white space.
    `Config.method` is `GET` (default), `POST`, `PUT` or `DELETE`.
  - **`NAVIGATE`.** `Config` may only contain `view` (string), `replace` (boolean), `target` (`slot`), `params`,
    `url` (string), `newTab` (boolean) and `back` (boolean). `params` is an object of at most 20 entries. Its keys
    match `^[a-zA-Z][a-zA-Z0-9]{0,62}$`, except the reserved `debug`, `realm`, `lang` and `targetRealm`, and its
    values are strings, numbers or booleans.
  - **Other types.** Their `Config` is not checked by the server.
- **Areas and ids.**

  | Area | Id | Property |
  |---|---|---|
  | `UI` | a node `Properties.Id`, the root included | a property path |
  | `Data` | a data source key | a property path |
  | `View` | the root node's `Id` | a declared parameter |
  | `Session` | `Session` | `username`, `realm`, `roles` or `locale` |
  | `Location` | `Location` | `view`, `title`, `params`, or `params.<name>` |
- **`DataBindings`.**
  - All nine members are required: `Id`, `SourceArea`, `SourceId`, `SourceProperty`, `SourceBaseType`,
    `TargetArea`, `TargetId`, `TargetProperty`, `TargetBaseType`.
  - `Id` is unique among bindings and events together.
  - Source areas: `Data`, `UI`, `View`, `Session`, `Location`. Target areas: `Data`, `UI`, `View`. Ids must exist.
  - Property paths are non-empty, at most 255 characters, and match
    `^[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*(\.[A-Za-z0-9_-]+(\[[0-9]{1,9}\])*)*$`.
  - The base types must be convertible ([views.md](views.md#type-conversion)).
  - Source and target must differ.
- **`Events`.**
  - All seven members are required: `Id`, `TriggerArea`, `TriggerId`, `TriggerEvent`, `HandlerArea`, `HandlerId`,
    `HandlerService`.
  - Trigger and handler areas: `UI`, `Data`, `View`. Ids must exist.
  - Event and service names match `^[A-Z][A-Za-z0-9]{0,62}$`.
  - The same trigger and handler pair must not appear twice.

Additional checks at publish only:

- Every `Type` is a widget of the realm that has been published and is not `DEPRECATED`.
- Only widgets whose published manifest has `isContainer: true` have children.
- Every required data source input has a value (path `content.Data.<key>.Parameters.<name>`):
  - `ASSET_ATTRIBUTES`: `assetId`;
  - `ASSET_DATAPOINTS` and `ATTRIBUTE_WRITE`: `assetId` and `attributeName`;
  - `CUSTOM_REST`: every `{name}` placeholder of `Config.path`.

  A value comes from the `Config` member of the same name (not for placeholders), from the `Parameters` default, or
  from a binding to `Parameters.<name>`. `null`, a blank string and an empty array are no value.
- Layout slots: a `LAYOUT` has exactly one `view-slot`, and a `PAGE` or `DIALOG` has none.
- Every `NAVIGATE` source names exactly one destination: a non-blank `view`, a non-empty `url`, or `back: true`. The
  `url` passes the [URL rule](#url-rule), and `view` matches the name pattern. Whether that view exists is not
  checked.
- If the target view of a `NAVIGATE` source exists and declares a required parameter without a default, the source
  must supply it in `Config.params` or through a binding to `Parameters.<name>`.

## Menus

Menus are named trees of items, stored per realm. The stored documents (with their role lists) are served to W
only; readers use the effective menu.

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /menus?q=` | W | `q` matches name or label | 200 array of summaries ordered by `name`, each with `itemCount` (items at every depth) and `usedBy` (number of views and menus that reference it) |
| `POST /menus` | W | `{"name", "label"?, "icon"?, "allowedRoles"?, "items"?}` | 201 full object, `Location` header. 409 on a duplicate name |
| `GET /menus/{id}` | W | | 200 full object |
| `GET /menus/by-name/{name}` | W | | 200 full object. 404 for an unknown name. A menu named `effective` cannot be read this way (the path is routed to the effective menu of a menu named `by-name`); read it by id |
| `PUT /menus/{id}` | W | `{"revision", "label"?, "icon"?, "allowedRoles"?, "items"?}`; absent members stay unchanged, `""` clears `label` or `icon`; the name cannot change | 200 full object. 409 for a stale revision |
| `DELETE /menus/{id}?force=` | W | `force` `true` or `false` | 204. 409 `IN_USE` if another menu has a `MENU` item that references it, or a view shows it (a widget property with editor `menu` or `references: "menu"`), unless `force=true`. A menu that references itself does not block |
| `GET /menus/{name}/effective` | R | | 200 effective menu, strong `ETag`, `Cache-Control: private, no-cache`; 304 on a matching `If-None-Match`. 404 for an unknown name |
| `POST /menus/{id}/preview` | W | `{"roles"?: [...], "superUser"?: false}` (a body is required; `{}` is enough) | 200 the effective menu of the stored menu for that role set |
| `POST /menus/preview` | W | `{"menu": {...}, "roles"?: [...], "superUser"?: false}` | 200 the effective menu of an unsaved menu. `menu` is a full menu object; `id`, `realm`, `revision`, the audit members, `itemCount` and `usedBy` are ignored, and `name` is optional. It is validated like a save (paths `menu.<...>`); referenced menus are the stored ones |

Full object:

```json
{"id": "…", "realm": "master", "name": "main", "label": "Main menu", "icon": "menu",
 "allowedRoles": ["read:assets"], "revision": 3, "createdAt": "…", "updatedAt": "…",
 "createdBy": "alice", "updatedBy": "bob",
 "items": [
   {"id": "i1", "label": "Overview", "icon": "view-dashboard", "linkType": "VIEW",
    "destination": "machine-overview", "params": {"site": "North"}, "isDefault": true, "allowedRoles": []},
   {"id": "i2", "label": "Reports", "linkType": "MENU", "items": [
     {"id": "i2a", "label": "Daily", "linkType": "VIEW", "destination": "daily-report"}]},
   {"id": "i3", "label": "Other menu", "linkType": "MENU", "destination": "reports-menu"},
   {"id": "i4", "label": "Docs", "linkType": "HYPERLINK", "destination": "https://example.org/docs",
    "target": "_blank"}]}
```

Validation (400, all problems listed):

| Path | Rule |
|---|---|
| `name` | required on create, the name pattern, not `new` |
| `label` | optional, not blank, at most 120 characters, may contain `[[key]]` tokens |
| `icon` | optional, `^[a-z0-9-]{1,60}$` |
| `allowedRoles` | at most 30 role names, each non-blank and at most 100 characters |
| `items` | at most 200 items in the whole menu; inline nesting at most 5 levels |
| `items[i]` | only `id`, `label`, `icon`, `linkType`, `destination`, `params`, `target`, `isDefault`, `allowedRoles`, `items` |
| `items[i].id` | required, `^[A-Za-z0-9_-]{1,40}$`, unique in the menu at every depth |
| `items[i].label` | required, not blank, at most 120 characters |
| `items[i].linkType` | required: `VIEW`, `MENU` or `HYPERLINK` |
| `items[i].destination` | `VIEW`: required, a view name (the view need not exist). `MENU`: a menu name, and exactly one of `destination` and `items`. `HYPERLINK`: required, the URL rule |
| `items[i].params` | `VIEW` only: at most 20 entries, keys `^[a-zA-Z][a-zA-Z0-9]{0,62}$` except `debug`, `realm`, `lang`, `targetRealm`; values string, number or boolean |
| `items[i].target` | `HYPERLINK` only: `_self` (default) or `_blank` |
| `items[i].isDefault` | `true` only on a `VIEW` item, and on at most one item of the menu |
| `items[i].allowedRoles` | as `allowedRoles` |

### URL rule

The URL rule applies to menu hyperlinks and `NAVIGATE` sources, and is the same on the server and in the browser. A
URL is allowed when it is one of:

- an absolute `http://` or `https://` URL with a host;
- a `mailto:` URL with an address;
- a path starting with `/` (but not `//`) or `#`.

Schemes are compared case-insensitively. The URL may not contain white space, control characters, Unicode
separators, a byte order mark or a backslash, and is at most 2000 characters. Anything else is refused, for example
`javascript:...`, `data:...`, `//host` or `ftp://...`.

### Effective menu

```json
{"name": "main", "label": "Main menu", "icon": "menu", "defaultItemId": "i1",
 "items": [
   {"id": "i1", "label": "Overview", "icon": "view-dashboard", "linkType": "VIEW",
    "destination": "machine-overview", "params": {"site": "North"}, "isDefault": true},
   {"id": "i2", "label": "Reports", "linkType": "MENU", "items": [
     {"id": "i2a", "label": "Daily", "linkType": "VIEW", "destination": "daily-report"}]},
   {"id": "i3", "label": "Other menu", "linkType": "MENU", "items": [
     {"id": "i3/r1", "label": "Weekly", "linkType": "VIEW", "destination": "weekly-report"}]},
   {"id": "i4", "label": "Docs", "linkType": "HYPERLINK", "destination": "https://example.org/docs",
    "target": "_blank"}]}
```

- **Roles.** The caller's roles are the client roles of `openremote` and the realm roles of the token. A super user
  sees every item. For `preview`, the body's `roles` and `superUser` replace the caller's.
- **Visibility.** An item is visible when one of these holds:
  - it has its own non-empty `allowedRoles` and the caller has one of them;
  - it has none, and its governing menu's `allowedRoles` is empty or the caller has one of them.

  The governing menu is the stored menu the item comes from. A hidden `MENU` item hides its sub tree.
- **No access.** A caller who is allowed by neither the menu nor any item gets 200 with `"items": []`, never 403.
- **Referenced menus.** A `MENU` item with `destination` gets the referenced menu's visible items. Their ids are
  prefixed with the referencing item's id and `/` (`i3/r1`). A cycle or a missing menu gives no children.
- **Size caps.** Depth after resolution is at most 8, at most 1000 items per answer, and at most 64 referenced menus
  are loaded.
- **Omitted items.** `MENU` items without visible children; `VIEW` items whose view does not exist or is `DRAFT`;
  `HYPERLINK` items whose URL fails the URL rule.
- **No trace of hidden items.** `allowedRoles` never appears, and hidden items leave no ids, labels or counts.
- **`defaultItemId`.** The first visible item (depth first) with `isDefault`, else the first visible `VIEW` item,
  else absent.

## Localization

There is one table per realm, with one row per locale. The layers, from lowest to highest:

1. `system`: read only, shipped in the JAR. It holds the English texts of the built-in widgets, and translations of
   them for some languages (currently Turkish, `tr`).
2. `default`: the realm's fallback language.
3. the language rows (`en`, `tr`, `pt-BR`, ...).

A requested `xx-YY` is looked up in row `xx-YY`, then `xx`, then `default`, then `system`. An id with a script falls
back one subtag at a time (`zh-Hant-TW`, `zh-Hant`, `zh`, `default`, `system`). The `system` layer of a request is
the English texts with the shipped translations of the chain's languages over them (for `tr-TR`: the `tr`
translation), so a realm row always wins over it. `GET /localization/system` returns the English texts;
`GET /localization/system?locale=<locale>` returns the `system` layer of that locale's lookup.

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /localization` | R | | 200 `{"locales": [{"locale", "keys", "revision", "updatedAt"?, "updatedBy"?, "readOnly"}]}`: `system` first (revision 0, `readOnly: true`), then `default` (revision 0 and 0 keys while its row does not exist), then the languages by id |
| `GET /localization/{locale}` | R | | 200 `{"locale", "revision", "readOnly", "tokens": {key: {"value", "context"?}}}`. `system` and `default` always answer; another missing row is 404 |
| `GET /localization/system?locale=` | R | `locale` optional (absent or blank: `default`) | 200 as `GET /localization/{locale}`, plus `"requested"` (the locale) and `"translations"` (the languages with a shipped translation, e.g. `["tr"]`). `tokens` is the `system` layer as the lookup of `locale` uses it: the English texts with the translations of its chain over them (`context` stays the English one). `locale=system`, or an id off the rule, is 400 (path `locale`). Other locales ignore `locale` |
| `PUT /localization/{locale}` | W | `{"revision", "tokens"}`, both required | 200 as GET. Replaces the whole map. `revision` 0 creates the row |
| `PATCH /localization/{locale}` | W | `{"revision", "set"?: {key: {"value", "context"?}}, "remove"?: [key]}` | 200 as GET. `remove` is applied first, then `set`. `revision` 0 creates the row |
| `DELETE /localization/{locale}?revision=` | W | `revision` required | 204. 404 for a missing row; 400 for `system` and `default` |
| `GET /localization/effective?locale=` | R | `locale` optional (absent or blank: `default`) | 200 `{"requested", "resolved", "tokens": {key: "value"}, "locales": ["default", ...]}` |

Rules:

- **Locale ids.** `default`, or `^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$` (`tr`, `pt-BR`, `zh-Hant-TW`). A write to
  `system` or to an id off the rule is 400; a read of an id off the rule is 404.
- **Keys and entries.**
  - Keys match `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`.
  - An entry has exactly `value` (required, at most 2000 characters, may be empty) and `context` (optional, at most
    500 characters, a note for translators).
  - Detail paths: `tokens.<key>`, `tokens.<key>.value`, `set.<key>.context`, `remove[i]`.
- **Size.** At most 5000 keys per locale (400) and 200 locales per realm (413); request body at most 1 MiB (413).
- **`set` and `remove`.** A key may not be in both, and `remove` may not repeat a key.
- **Revisions.** A mismatch is 409 `CONFLICT` with the current revision in the message. Revision 0 on an existing
  row, and any other revision on a missing row, are mismatches. Writes of a realm are serialised.
- **`effective`.**
  - `resolved` is the most specific existing row of the chain, else `default`.
  - `tokens` are the merged values, with keys sorted.
  - `locales` lists `default` and then every language row (never `system`).
  - `locale=system`, or an id off the rule, is 400.
  - The answer has a strong `ETag` and `Cache-Control: private, no-cache`; 304 on a matching `If-None-Match`.

## Themes

```json
{"id": "…", "realm": "master", "name": "night-shift", "displayName": "Night shift", "description": "…",
 "isDefault": false, "tokens": {"--vs-surface": "#12181f", "--or-app-color4": "#4d9d2a"},
 "revision": 3, "createdAt": "…", "updatedAt": "…", "createdBy": "alice", "updatedBy": "bob"}
```

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /themes?q=` | R | `q` matches name or display name | 200 `{"items": [...]}` ordered by name, without `tokens`, with `tokenCount` and `usedBy` (number of views whose `themeId` is the theme) |
| `GET /themes/default` | R | | 200 `{"id", "name", "revision", "tokens"}` of the realm's default theme; 204 when there is none |
| `GET /themes/{id}`, `GET /themes/by-name/{name}` | R | | 200 full object |
| `POST /themes` | W | `{"name", "displayName", "description"?, "tokens"?, "isDefault"?}` | 201 full object, `Location` header. 409 on a duplicate name; 413 over 500 themes |
| `PUT /themes/{id}` | W | `{"revision", "displayName"?, "description"?, "tokens"?, "isDefault"?}`; `"description": ""` clears it; `tokens` replaces the whole map | 200 full object. 409 for a stale revision |
| `DELETE /themes/{id}?revision=&force=` | W | `revision` required | 204. 409 `CONFLICT` for a stale revision. 409 `IN_USE` if views use it (`themeId`, a property with editor `theme`, or `references: "theme"` such as `theme-select`'s `Themes`), unless `force=true` |

Rules:

- **`name` and text members.** `name` follows the name rule; `new` is reserved. `displayName` is 1 to 120
  characters; `description` is at most 2000.
- **`tokens`.**
  - At most 200 entries.
  - Names match `^--(vs|or)-[a-z0-9]+(-[a-z0-9]+)*$`, at most 64 characters.
  - Values are 1 to 200 characters, without leading or trailing white space, line breaks or control characters.
  - Values may not contain `;`, `{`, `}`, `<`, `>`, `\`, `url(`, `expression(`, `@import`, `javascript:`, `image(`,
    `image-set(` or `src(`, compared case-insensitively.
  - The server knows no token catalogue: any well-formed name is stored. The catalogue is in
    [presentation.md](presentation.md#token-catalogue).
- **`isDefault`.** At most one theme per realm. Setting it clears it on the other themes in the same transaction,
  and each of them gets a new revision.
- **Forced delete.** The views lose their `themeId` and fall back to the realm default at run time. Theme names in
  widget properties stay as they are.

## State definitions

```json
{"id": "…", "realm": "master", "name": "pressure-levels", "displayName": "Pressure levels", "description": "…",
 "baseType": "NUMBER",
 "rules": [
   {"op": "lt", "value": 6, "label": "Normal", "style": {"color": "#1b5e20", "background": "#e8f5e9"}},
   {"op": "between", "value": 6, "value2": 8, "label": "[[state.high]]", "style": {"tone": "warning"}},
   {"op": "default", "label": "Too high", "style": {"tone": "critical", "icon": "alert", "badge": true}}],
 "revision": 1, "createdAt": "…", "updatedAt": "…", "createdBy": "alice", "updatedBy": "alice"}
```

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /states?q=&full=` | R | `full` `true` or `false` | 200 `{"items": [...]}` ordered by name. Without `full`: no `rules`, with `ruleCount` and `usedBy`. With `full=true`: full objects, strong `ETag`, `Cache-Control: private, no-cache`, 304 on a matching `If-None-Match` |
| `GET /states/{id}`, `GET /states/by-name/{name}` | R | | 200 full object |
| `POST /states` | W | `{"name", "displayName", "description"?, "baseType", "rules"}` | 201 full object, `Location` header. 409 on a duplicate name; 413 over 1000 per realm |
| `PUT /states/{id}` | W | `{"revision", "displayName"?, "description"?, "baseType"?, "rules"?}` | 200 full object; the rules are checked against the base type that will be stored |
| `DELETE /states/{id}?revision=&force=` | W | `revision` required | 204. 409 `CONFLICT` for a stale revision (checked first). 409 `IN_USE` if views use it (a property with editor `state` or `references: "state"`, or a table column's `state`), unless `force=true`; afterwards the views keep the name |

Validation (400, paths `rules`, `rules[i].<member>`, `rules[i].style.<member>`):

| Path | Rule |
|---|---|
| `baseType` | required on create: `NUMBER`, `STRING` or `BOOLEAN` |
| `rules` | 1 to 50 rules, evaluated in order, the first match wins |
| `rules[i]` | only `op`, `value`, `value2`, `ignoreCase`, `label`, `style` |
| `rules[i].op` | `NUMBER`: `lt`, `lte`, `gt`, `gte`, `eq`, `ne`, `between`. `STRING`: `eq`, `ne`, `contains`, `startsWith`, `in`. `BOOLEAN`: `eq`. `default` for every type, at most once and only last |
| `rules[i].value` | required except for `default` (refused there); of the base type; for `in` an array of 1 to 50 strings; strings at most 500 characters |
| `rules[i].value2` | `between` only, required there: a number greater than `value` (`value <= x < value2`) |
| `rules[i].ignoreCase` | boolean, `STRING` only, not on `default` |
| `rules[i].label` | optional, at most 120 characters, may be a `[[key]]` token |
| `rules[i].style` | only `tone` (`good`, `warning`, `critical`, `info`, `neutral`), `color`, `background`, `icon` (`^[a-z0-9-]{1,40}$`), `badge` (boolean), `bold` (boolean) |
| `rules[i].style.color`, `.background` | `#rgb`, `#rrggbb`, `#rrggbbaa`; `rgb()`, `rgba()`, `hsl()`, `hsla()` with numbers only; or `var(--vs-...)` / `var(--or-...)` with a token name and no fallback; at most 100 characters |

The server stores the rules and never evaluates them; the runtime does
([presentation.md](presentation.md#state-definitions)). A publish never fails because of an unknown `[[key]]`,
theme or state name.

## Dependencies and usage

The scan reads the stored documents of the realm on demand; there is no index table. What counts as a reference is
described in [packaging.md](packaging.md#references).

| Call | Role | Request | Response |
|---|---|---|---|
| `GET /dependencies?kind=&ref=&deep=` | R | `kind` `view`, `menu`, `widget` or `state`; `ref` a name; `deep` `true` or `false` | 200, below. 404 for an unknown root or one the caller may not read (a `DRAFT` view without W, an unpublished widget without A, any menu without W). 400 beyond 2000 objects |
| `GET /usage?kind=&ref=` | R | `kind` `widget`, `library`, `view`, `menu`, `theme`, `state`, `localizationKey` or `asset`; `ref` the name, `package@version`, key or asset id | 200, below. 400 for an unknown kind or a `ref` off its pattern |

`GET /dependencies` answer:

```json
{"root": {"kind": "view", "name": "machine-overview"},
 "items": [
   {"kind": "widget", "ref": "data-table", "displayName": "Data Table", "builtin": true, "status": "PUBLISHED",
    "version": 3, "missing": false, "role": "widget",
    "via": [{"kind": "view", "name": "machine-overview", "paths": ["content.UI.Widgets[2].Properties.Type"]}]},
   {"kind": "library", "ref": "echarts@5.5.0", "format": "ESM", "missing": false, "role": "dependency",
    "via": [{"kind": "widget", "name": "echarts-chart", "paths": ["dependencies[0]"]}]},
   {"kind": "localizationKey", "ref": "demo.title", "locales": ["system", "default", "tr"], "missing": false,
    "role": "text", "via": [{"kind": "view", "name": "machine-overview", "paths": ["displayName"]}]},
   {"kind": "asset", "ref": "4cdWlxPiQ8OcTyy3ldXzBC", "role": "asset",
    "via": [{"kind": "view", "name": "machine-overview", "paths": ["content.Data.Machine.Config.assetId"]}]}],
 "missingCount": 0}
```

- **Order.** Items are ordered by kind (`widget`, `library`, `view`, `menu`, `theme`, `state`, `localizationKey`,
  `asset`), then by `ref`. The root is never an item.
- **`via`.** Lists every object that references the item, each with at most 20 `paths`. `deep=false` gives the
  direct references only.
- **Attributes by kind:**
  - view: `displayName`, `viewType`, `status`, `version`;
  - widget: `displayName`, `builtin`, `status`, `version`;
  - library: `format`;
  - menu, theme and state: `displayName`;
  - localization key: `locales`.
- **`missing`.** True when the object does not exist in the realm or the caller may not see it. A key is missing
  when neither a realm locale nor `system` has it. Assets have no `missing` member, and `missingCount` counts the
  missing items.
- **`role`.** One of `widget`, `layout`, `navigation`, `theme`, `menu`, `state`, `text`, `asset`, `dependency`.

`GET /usage` answer:

```json
{"target": {"kind": "theme", "ref": "night-shift", "exists": true},
 "usedBy": [{"kind": "view", "id": "…", "name": "machine-detail", "displayName": "Machine detail",
             "viewType": "PAGE", "status": "PUBLISHED", "role": "theme", "paths": ["themeId"]}],
 "count": 1}
```

- **`usedBy`** lists the objects that reference the target directly, ordered by kind and name. For a library these
  are the widgets that list it, with `builtin: true` for built-ins. For a localization key they include user
  widgets whose code or `localizationKeys` name it.
- **Hidden users.** Without W, `DRAFT` views are not listed; without A, unpublished widgets are not listed.
- **`target.exists`** is absent for assets.

## Delete protection

`DELETE` of a view, widget, library, menu, theme or state definition answers 409 `IN_USE` when `GET /usage` would
list a user, unless `force=true`. For a library, only widgets that are not built-in count. `force` must be `true` or
`false` (400 otherwise). Where the endpoint takes a `revision`, a stale one is reported first. Built-in widgets
cannot be deleted at all.

```json
{"error": "IN_USE", "message": "Menu is used",
 "details": [{"path": "app-shell", "message": "shows this menu"}],
 "usedBy": [{"kind": "view", "id": "…", "name": "app-shell", "displayName": "App shell", "viewType": "LAYOUT",
             "status": "PUBLISHED", "role": "menu", "paths": ["content.UI.Widgets[0].Properties.Menu"]}],
 "count": 1}
```

- **`message`** is `<Kind> is used`, with Kind `View`, `Widget`, `Library`, `Menu`, `Theme` or `State definition`.
- **Sizes.** `details` has one entry per user (at most 200), `usedBy` at most 50 entries, and `count` is the number
  of users.
- **After a forced delete** the users keep the name. The database clears `layoutViewId` and `themeId`.
- **Localization keys** are not protected.

## Export and import

The bundle format and the import rules are described in [packaging.md](packaging.md).

| Call | Role | Request | Response |
|---|---|---|---|
| `POST /export/plan` | W | `{"roots": [{"kind", "name"}], "includeDependencies"?: true, "localization"?: "used", "name"?: "..."}` | 200 the plan. 400 for an invalid body or an unknown root (path `roots[i]`); 413 over 64 MiB |
| `POST /export` | W | the same body | 200 `application/zip`, `Content-Disposition: attachment; filename="<name>.vsbundle.zip"`, `Cache-Control: no-store` |
| `POST /import/plan?mode=&publish=&asset=` | W | the raw ZIP (any `Content-Type`; `application/zip` recommended) | 200 the import plan; nothing is written |
| `POST /import?mode=&publish=&asset=` | W | the raw ZIP | 200 the plan of what was done plus `"imported": true`, written in one transaction. 400, 403 or 409 when the plan cannot be imported; nothing is written |

Export body:

- `roots`: 1 to 200 entries. `kind` is `view`, `menu`, `widget`, `theme` or `state`.
- `includeDependencies`: default `true`.
- `localization`: `used` (default) or `all`.
- `name`: `^[a-z0-9][a-z0-9-]{0,62}$`, default `view-studio-bundle`.

Export plan:

```json
{"items": [{"kind": "widget", "name": "data-table", "sizeBytes": 0, "builtin": true},
           {"kind": "widget", "name": "echarts-chart", "sizeBytes": 0, "builtin": true},
           {"kind": "library", "name": "echarts@5.5.0", "sizeBytes": 1032134},
           {"kind": "view", "name": "machine-overview", "sizeBytes": 5120},
           {"kind": "localization", "name": "tr", "sizeBytes": 412}],
 "requires": {"builtins": [{"name": "data-table", "version": 3, "libraries": []},
                           {"name": "echarts-chart", "version": 8, "libraries": ["echarts@5.5.0"]}],
              "assets": [{"id": "4cdWlxPiQ8OcTyy3ldXzBC", "usedBy": ["machine-overview"]}],
              "roles": ["read:insights"]},
 "problems": [{"kind": "widget", "ref": "draft-only", "message": "was never published; not packed"}],
 "totalBytes": 1037666}
```

Import query parameters:

| Parameter | Values |
|---|---|
| `mode` | `skip` (default), `overwrite` or `fail` |
| `publish` | `true` (default) or `false` |
| `asset` | `<bundleAssetId>:<targetAssetId>`, repeatable, at most 200; both ids `^[0-9A-Za-z]{22}$`; each bundle id once |

The body is at most 64 MiB (413).

Import plan:

```json
{"bundle": {"formatVersion": 1, "createdAt": "…", "generator": {"name": "view-studio", "version": "0.1.0", "schemaVersion": 2}},
 "items": [{"kind": "library", "name": "echarts@5.5.0", "action": "CREATE"},
           {"kind": "theme", "name": "night-shift", "action": "UPDATE", "existing": {"id": "…", "revision": 4}},
           {"kind": "localization", "name": "tr", "action": "MERGE", "added": 10, "changed": 2, "same": 0},
           {"kind": "view", "name": "machine-overview", "action": "CREATE", "publish": true}],
 "requires": {"builtins": [{"name": "echarts-chart", "version": 8, "libraries": ["echarts@5.5.0"], "present": false,
                            "presentVersion": null, "presentAfterImport": true,
                            "librariesAfterImport": ["echarts@5.5.0"], "missingAfterImport": []}],
              "assets": [{"id": "…", "mappedTo": "…", "usedBy": ["machine-overview"]}],
              "roles": ["read:insights"]},
 "problems": [{"severity": "warning", "kind": "view", "ref": "machine-overview", "path": "content.…", "message": "…"}],
 "canImport": true}
```

- **Order.** Items appear in write order: libraries, widgets, themes, states, localization, views (layouts first),
  menus.
- **Actions.**

  | Action | Meaning |
  |---|---|
  | `CREATE` | the object does not exist in the realm |
  | `UPDATE` | exists and differs, mode `overwrite` |
  | `SKIP` | exists and differs, mode `skip` |
  | `SAME` | exists and is identical; never written |
  | `MERGE` | localization |
  | `CONFLICT` | mode `fail`, or a library whose bytes differ |
  | `FORBIDDEN` | a widget or library to create or change without A |

  Localization items also carry `kept` and, for a new locale, `created: true`.
- **`canImport`** is false when there is an `error` problem, a `FORBIDDEN` item or a `CONFLICT` item. `POST /import`
  then answers:
  - 400 `VALIDATION_FAILED` for errors, with `details` paths `<kind>:<name>[:<path>]`;
  - else 403 `FORBIDDEN`;
  - else 409 `CONFLICT`.

  Each of these bodies is extended with the plan's `items` and `problems`.
- **`requires.builtins`:**
  - `present` / `presentVersion`: published in this realm now;
  - `presentAfterImport`: published after this import;
  - `librariesAfterImport`: the libraries it is (or will be) published against;
  - `missingAfterImport`: imports that still do not resolve.
