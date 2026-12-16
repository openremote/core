# Where used, delete protection, export and import

View Studio knows which objects use which, protects used objects from deletion, and moves sets of objects between
realms and servers as ZIP bundles. The REST details are in [api.md](api.md#dependencies-and-usage).

## References

Objects reference each other **by name**, which is the identity that travels between realms. Ids are local to a
realm. Libraries are referenced as `package@version`, localization keys by the key, and OpenRemote assets by their
asset id.

| From | To | Where the reference is found |
|---|---|---|
| view | widget | every node's `Properties.Type` |
| view | view (layout) | `layoutViewId` |
| view | theme | `themeId` |
| view | view (navigation) | `Config.view` of `NAVIGATE` sources; widget properties with `references: "view"` (for example `view-slot`'s `DefaultView`) |
| view | menu | widget properties with editor `menu` or `references: "menu"` (for example `menu-nav`'s `Menu`) |
| view | state | widget properties with editor `state` or `references: "state"`; the `state` member of table columns (editor `columns`) |
| view | theme (by widget) | widget properties with editor `theme` or `references: "theme"` (for example `theme-select`'s `Themes`) |
| view | localization key | every `[[key]]` in the display name, in any string property value (nested values included), and in data source `Config` strings |
| view | asset | `assetId` and `parentId` in data source `Config` and `Parameters`, when they look like an asset id (`^[0-9A-Za-z]{22}$`) |
| widget | library | the published `dependencies` |
| widget | localization key | literal first arguments of `.t('...')` calls in the code, and the manifest's `localizationKeys` (not for built-ins) |
| menu | view | `VIEW` items |
| menu | menu | `MENU` items with a `destination` |
| menu | localization key | `[[key]]` in the menu label and item labels |
| state | localization key | `[[key]]` in rule labels and the display name |
| theme | (none) | |

Which widget properties count is decided by the widget's published manifest: its `editor` and `references`
members. A widget of your own takes part in where used, delete protection and export by declaring them
([widgets.md](widgets.md#property-definitions)).

Keys in widget code:

- The scan sees `ctx.t('literal')`, but not computed keys (`ctx.t(prefix + name)`) or calls through another name.
- Declare such keys in the manifest's `localizationKeys`: an exact key, or `prefix.*` for every key of the realm or
  of `system` that starts with `prefix.`.

### Dependencies (outgoing)

`GET /dependencies?kind=view&ref=<name>&deep=true` returns the transitive closure: view → layout → their widgets →
libraries; the menus of those views → their sub menus → the views the menus name; navigation targets; themes;
states; localization keys; assets. Cycles are cut. The closure is limited to 2000 objects.

Each item says whether it is `missing`: it does not exist in the realm, or the user may not read it. Assets are not
checked; the server does not look into the asset store.

The View Builder's **Dependencies** tab shows this list for the open view, with missing objects highlighted. A
missing object is also a warning in the Problems tab (rule 25).

### Where used (incoming)

`GET /usage?kind=<kind>&ref=<name>` lists the objects that reference an object directly, with the role and the
document paths of each reference. A "Where used" panel shows it in these places:

- the widget list and the Widget Studio;
- the Library Manager;
- the views list and Page settings;
- the menu editor;
- the theme and state editors;
- the localization grid (per key, on demand).

The usage scan reads the stored documents on demand; there is no index table. In the backend tests, a scan of
500 views of 100 nodes each takes about 0.25 s, without the database.

## Delete protection

Deleting a view, widget, library, menu, theme or state definition that others use is refused with 409 `IN_USE`. The
answer lists the users (at most 50, with the total `count`). The delete dialogs show that list and offer "Delete
anyway" behind a second confirmation, which sends `force=true`.

What happens after a forced delete:

- The users keep the name of the deleted object, which then shows as missing.
- The database clears the foreign keys `layoutViewId` (a page loses its layout) and `themeId` (a view falls back to
  the realm default theme).

Exceptions:

- Built-in widgets cannot be deleted at all.
- Built-in widgets do not block the deletion of a library. A published built-in keeps its version, and fails to
  load in the browser until the library is uploaded again.
- A self reference does not block: a menu that names itself, or a view that navigates to itself.
- Localization keys are not protected. Removing a key is always allowed; the grid shows its usage on demand.

## Bundle format

A bundle is a ZIP file with the extension `.vsbundle.zip`:

```
bundle.json
views/<name>.json
menus/<name>.json
widgets/<name>/manifest.json
widgets/<name>/widget.js
widgets/<name>/widget.css
libraries/<n>/<entryFile>          (n: a running number; package and version are in bundle.json)
themes/<name>.json
states/<name>.json
localization/<locale>.json         ("default" included)
```

`bundle.json`:

```json
{"format": "view-studio-bundle", "formatVersion": 1,
 "createdAt": "2026-01-01T10:00:00Z", "generator": {"name": "view-studio", "version": "0.1.0", "schemaVersion": 2},
 "roots": [{"kind": "view", "name": "machine-overview"}, {"kind": "menu", "name": "main"}],
 "items": [
   {"kind": "view", "name": "machine-overview", "file": "views/machine-overview.json", "sha256": "…"},
   {"kind": "widget", "name": "echarts-line", "version": 4,
    "files": {"manifest": "widgets/echarts-line/manifest.json", "code": "widgets/echarts-line/widget.js",
              "css": "widgets/echarts-line/widget.css"},
    "sha256": "…"},
   {"kind": "library", "name": "echarts@5.5.0", "packageName": "echarts", "version": "5.5.0", "format": "ESM",
    "entryFile": "echarts.esm.min.js", "contentType": "text/javascript",
    "file": "libraries/1/echarts.esm.min.js", "sha256": "…"},
   {"kind": "localization", "name": "tr", "file": "localization/tr.json", "sha256": "…", "keys": 12}],
 "requires": {"builtins": [{"name": "data-table", "version": 3, "libraries": []}],
              "assets": [{"id": "4cdWlxPiQ8OcTyy3ldXzBC", "usedBy": ["machine-overview"]}],
              "roles": ["read:insights"]}}
```

What the files contain:

- **Views:** `{"name", "displayName", "description"?, "viewType", "layout"?, "useLayoutTheme", "theme"?,
  "parameters", "content", "published"}`. The layout and the theme are referenced by name.
- **Menus:** the full menu object without id, realm, revision and audit members.
- **Widgets:** the published side only (manifest, code, CSS). A widget that was never published is not exported.
  The export plan reports it as a problem.
- **Libraries:** the stored bytes, with their SHA-256.
- **Themes:** `{"name", "displayName", "description"?, "isDefault": false, "tokens"}`. `isDefault` is never
  exported as `true`.
- **States:** `{"name", "displayName", "description"?, "baseType", "rules"}`.
- **Localization:** `{"key": "text"}` per locale. The `system` layer is never exported.
- **`requires.builtins`:** the built-in widgets the bundle needs, with their version and the libraries they were
  published against in the source. Built-ins are never packed.
- **`requires.assets`:** the asset ids the documents reference. Assets themselves are not exported.
- **`requires.roles`:** the roles named by the exported menus, for information.

**A bundle carries no identity of its source.** It contains no realm name, user name, id, revision, object
timestamp, preview image or server address.

- **`CUSTOM_REST` paths.** Paths of the form `/api/<realm>/...` are written as `/api/{realm}/...`; the import puts
  the target realm in.
- **Checksums.** The `sha256` of an item is over its file, or for a widget over manifest + code + CSS.

## Export

**Export...** in the views list, or the row menu of a view or menu, opens the export dialog:

- **Roots.** Views and menus, with search and check boxes.
- **"Include dependencies"** (on by default) packs the whole closure. Off, only the roots are packed.
- **Localization.** `used` (default): the keys the packed objects use, in every locale that has them. `all`: every
  key of the realm.
- **Plan.** The dialog shows the plan (`POST /export/plan`) as a grouped tree with sizes. It marks built-ins as
  "not packed", lists problems, and lists asset references with their names where the user may read the asset.
- **Download** saves `<name>.vsbundle.zip`.

Draft views can be exported (`"published": false`). A bundle is at most 64 MiB uncompressed and 5000 entries.

## Import

**Import...** opens the import dialog, which takes a file picker or a drop. Nothing is written until **Import** is
clicked.

1. The bundle is sent to `POST /import/plan`. The dialog shows the plan grouped by kind, with the action for each
   item.
2. Choose the mode, whether to publish imported views, and the asset mapping. The plan is recomputed on each change.
3. **Import** (`POST /import`) writes everything in **one database transaction**. Any failure rolls all of it back.
4. A summary links to the imported views.

### Mode and actions

| Mode | An object of the same name exists and differs |
|---|---|
| `skip` (default) | it is left as it is (`SKIP`) |
| `overwrite` | it is replaced (`UPDATE`) |
| `fail` | the import is refused (`CONFLICT`) |

Other actions:

- **`CREATE`** for new objects.
- **`SAME`** for identical objects, which are never written.
- **`MERGE`** for localization.
- **`FORBIDDEN`** for a widget or library to create or change when the user lacks `write:admin`. The whole import
  then needs `write:admin`; the plan still shows why.

### Rules

1. **Validation first.** Every item passes the same validation as its normal write: names, manifest, widget publish
   checks (against the realm's import map plus the bundle's libraries), library rules, content, parameters, menu,
   theme, state and localization rules, and size and count limits. Any error makes the plan non-importable.
2. **Order.** Libraries, widgets, themes, states, localization, views (layouts first), menus. Names are resolved to
   the ids of the target realm as the import goes.
3. **Missing references.** A layout, theme or widget that is neither in the bundle nor in the realm is an
   **error**. A missing navigation target, menu, state or key is a **warning**.
4. **Widgets arrive published** at version 1, or with their version incremented on `UPDATE`. A name that belongs to
   a built-in in the target realm is never written.
5. **Libraries are immutable.** The same `package@version` with the same bytes is `SAME`; with different bytes it
   is an error in every mode. An import never deletes or replaces a library.
6. **Built-ins.** When the import creates a library, the built-in widgets of the realm are synced inside the import
   transaction, as after an upload. The views are then checked and published against the built-ins as the sync
   leaves them. The plan predicts this per built-in: present now, present after the import, which libraries it will
   use, and which imports stay missing.
   - If the realm already has a higher version of the package, the built-in keeps using that one, and the plan
     warns.
7. **Publishing.** With `publish=true` (the default), a view that was published in the source is published when its
   publish checks pass after the import. Otherwise it stays a draft, with a warning that says why.
8. **Assets.** `asset=<bundleId>:<targetId>` (at most 200) rewrites asset ids in the imported documents. The dialog
   offers an asset picker of the target realm per referenced id, and pre-maps ids that exist in the realm.
9. **Themes and localization.** Themes never become the realm default by import. Localization merges per key:
   `skip` adds missing keys only, `overwrite` also replaces differing texts, and keys absent from the bundle are
   never removed.
10. **Idempotent.** Importing the same bundle twice gives only `SAME` (and `MERGE` with zero changes).
11. **Audit.** The importing user is recorded. Nothing else in the target realm changes.

### Safety and limits

- The ZIP is read in memory, never unpacked to disk. Only entries named in `bundle.json` are read.
- These entry names are refused: names with `..`, a leading `/`, a backslash, a drive prefix or a control
  character, and duplicate names.
- Sizes are counted on the uncompressed bytes while reading, so a ZIP bomb stops early:
  - request body: 64 MiB;
  - bundle: 64 MiB uncompressed and 5000 entries;
  - `bundle.json` and each view, menu, theme or state file: 4 MiB;
  - each localization file: 8 MiB.
- The SHA-256 of every item is verified.
- These are refused: a body that is not a ZIP, a truncated ZIP, an unknown `formatVersion`, and a bundle written by
  a newer database schema than the server's.

The backend tests import a bundle of 200 views, 20 widgets and 5 libraries. They check that each refusal above
leaves the database unchanged, and that a failure in the last step rolls back the first.
