# Building views

A **view** is a page document: a tree of widgets, a set of data sources, bindings that move values between them,
and event links that call services. Views are edited in the **View Builder** (Views tab, role `write:insights`) and
run on the stand-alone run page.

Contents:

- [View types](#view-types)
- [The document](#the-document)
- [Areas and endpoints](#areas-and-endpoints)
- [Bindings](#bindings)
- [Type conversion](#type-conversion)
- [Data sources](#data-sources)
- [Events](#events)
- [Parameters](#parameters)
- [Layout](#layout)
- [Validator rules](#validator-rules)
- [Run page addresses](#run-page-addresses)
- [The View Builder](#the-view-builder)

## View types

| `viewType` | Purpose |
|---|---|
| `PAGE` | a page; it may name a layout (`layoutViewId`) to run in |
| `LAYOUT` | a frame for pages (header, menu) with exactly one `view-slot`; see [navigation.md](navigation.md) |
| `DIALOG` | stored and validated like a page, without a view slot. There is currently no runtime function that opens a view as a dialog |

A view is `DRAFT` until its first publish and `PUBLISHED` afterwards. Readers (`read:insights` only) see published
views only. A view has one content: saving a published view changes it for readers immediately.

## The document

```json
{
  "schemaVersion": 1,
  "UI": {
    "Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View", "Direction": "column", "Gap": 12},
    "Widgets": [
      {"Properties": {"Id": "toolbar", "Type": "flex-container", "Area": "UI", "Direction": "row", "AlignItems": "center"},
       "Widgets": [
         {"Properties": {"Id": "machineCount", "Type": "value-display", "Area": "UI", "Label": "[[app.machines]]",
                         "Decimals": 0, "FlexGrow": 1}, "Widgets": []},
         {"Properties": {"Id": "refresh", "Type": "button", "Area": "UI", "Label": "[[app.refresh]]"}, "Widgets": []}
       ]},
      {"Properties": {"Id": "machineTable", "Type": "data-table", "Area": "UI", "FlexGrow": 1,
                      "Columns": ["name", "status", "pressure"]}, "Widgets": []},
      {"Properties": {"Id": "pressureChart", "Type": "echarts-chart", "Area": "UI", "Height": 240,
                      "ChartType": "bar", "XField": "name", "YFields": "pressure", "Title": "[[app.pressure]]"},
       "Widgets": []}
    ]
  },
  "Data": {
    "Machines": {
      "Id": "ds-Machines", "SourceType": "ASSET_QUERY",
      "Config": {"assetTypes": ["ThingAsset"], "orderBy": "name", "attributes": ["status", "pressure"]},
      "AutoLoad": true, "LiveWebSocket": false, "RefreshIntervalSec": 0, "Parameters": {}
    }
  },
  "DataBindings": [
    {"Id": "b-1",
     "SourceArea": "Data", "SourceId": "Machines", "SourceProperty": "rows", "SourceBaseType": "DATATABLE",
     "TargetArea": "UI", "TargetId": "machineTable", "TargetProperty": "Data", "TargetBaseType": "DATATABLE"},
    {"Id": "b-2",
     "SourceArea": "Data", "SourceId": "Machines", "SourceProperty": "rows", "SourceBaseType": "DATATABLE",
     "TargetArea": "UI", "TargetId": "pressureChart", "TargetProperty": "Data", "TargetBaseType": "DATATABLE"},
    {"Id": "b-3",
     "SourceArea": "Data", "SourceId": "Machines", "SourceProperty": "count", "SourceBaseType": "NUMBER",
     "TargetArea": "UI", "TargetId": "machineCount", "TargetProperty": "Value", "TargetBaseType": "ANY"}
  ],
  "Events": [
    {"Id": "e-1",
     "TriggerArea": "UI", "TriggerId": "refresh", "TriggerEvent": "Clicked",
     "HandlerArea": "Data", "HandlerId": "Machines", "HandlerService": "Execute"}
  ]
}
```

This page, `machine-overview`, lists the assets of type `ThingAsset` with their attributes `status` and `pressure`
in a table, shows their number above it and their pressure as a bar chart below it (the chart needs the ECharts
library, see [install.md](install.md#7-upload-echarts-optional)); the button runs the query again.

- **`UI`** is the widget tree. Each node is `{"Properties": {...}, "Widgets": [...]}`.
  - `Properties.Id` is unique in the document (`^[a-zA-Z][a-zA-Z0-9_-]{0,62}$`).
  - `Properties.Type` is a widget name.
  - `Properties.Area` is `View` for the root and `UI` for every other node.
  - `Properties.DisplayLabel` (optional) is the name the builder shows; the runtime ignores it.
  - All other members are property values of the widget, or layout properties ([Layout](#layout)).
  - Only containers have children. At most 20 levels and 500 nodes.
- **`Data`** maps a data source key (`^[a-zA-Z][a-zA-Z0-9_]{0,62}$`) to its definition ([Data sources](#data-sources)).
- **`DataBindings`** and **`Events`** are described below. Their `Id`s are unique across both lists.

The full server-side rules are in [api.md](api.md#content-checks).

## Areas and endpoints

Every binding and event link names an endpoint as (area, id, property or event).

| Area | Id | Property | Direction |
|---|---|---|---|
| `UI` | a widget node `Id` (the root included) | a manifest property, optionally with a sub path: `SelectedRow.id`, `rows[0].name` | source and target, as the manifest allows |
| `Data` | a data source key | an output (`rows`, `values.temperature`, ...) as source; `Parameters.<name>` as target | source and target |
| `View` | the root node's `Id` | a declared view parameter | source and target |
| `Session` | `Session` | `username`, `realm`, `roles`, `locale` | source only |
| `Location` | `Location` | `view` (STRING), `title` (STRING, the page's display name), `params` (JSON), `params.<name>` | source only |

`Location` is written by the view host. In a layout it describes the page shown in the slot, so a header can show
the page's title ([navigation.md](navigation.md#location-values)).

## Bindings

```json
{"Id": "b-22",
 "SourceArea": "UI", "SourceId": "machineTable", "SourceProperty": "SelectedRow.id", "SourceBaseType": "ANY",
 "TargetArea": "Data", "TargetId": "WriteSetpoint", "TargetProperty": "Parameters.assetId", "TargetBaseType": "STRING"}
```

How bindings are propagated:

- The store holds one value per endpoint. A write that does not change the value is ignored. Values written by
  widgets, parameters and the session are compared structurally; data source outputs are compared by reference.
  Sources hand out a new array or object only when something changed.
- Writes are collected and flushed once per microtask. For each binding whose source changed, the source value is
  read (following the sub path), converted from `SourceBaseType` to `TargetBaseType`, and delivered. Each widget
  receives one `update` per flush.
- A flush may cause further writes. After 20 passes the cycle is cut and reported with the binding ids involved.
- A sub path that does not exist in the source delivers `null`, so the target is cleared rather than left stale.
- A failed conversion delivers nothing and is reported once per binding, in the console and in the diagnostics.
- A target has at most one source.
- A sub path binding records `SourceBaseType` `ANY`; the runtime type of the field decides the conversion.
- For a target of type `ANY`, `TargetBaseType` may name a narrower type ("deliver as"). The runtime then converts to
  it, for example the text of an input written as a `NUMBER` attribute value.

## Type conversion

Source type (rows) to target type (columns); "no" is an invalid binding.

| from \ to | STRING | NUMBER | BOOLEAN | DATETIME | DATATABLE | JSON | ANY |
|---|---|---|---|---|---|---|---|
| STRING | yes | parse | parse | parse ISO | no | yes | yes |
| NUMBER | yes | yes | `!= 0` | epoch ms | no | yes | yes |
| BOOLEAN | yes | 0/1 | yes | no | no | yes | yes |
| DATETIME | ISO | epoch ms | no | yes | no | yes | yes |
| DATATABLE | no | no | no | no | yes | yes | yes |
| JSON | stringify | no | no | no | if shape matches | yes | yes |
| ANY | yes | yes | yes | yes | yes | yes | yes |

Conversion rules:

- **`null` and `undefined`** pass through unchanged.
- **STRING to NUMBER:** trimmed, then `Number()`; a value that is not finite fails.
- **STRING to BOOLEAN:** `true`, `false`, `1`, `0`, `yes`, `no`, `on`, `off`, case-insensitive; anything else fails.
- **STRING to DATETIME:** ISO-8601, giving epoch milliseconds.
- **Empty or blank text** converted to NUMBER, BOOLEAN or DATETIME gives `null`: an empty input means "nothing
  entered".
- **JSON to DATATABLE:** only an array of objects, or the `{columns, rows}` form.

## Data sources

```json
{"Machines": {
   "Id": "ds-Machines", "SourceType": "ASSET_QUERY",
   "Config": {"assetTypes": ["ThingAsset"], "parentId": "4cdWlxPiQ8OcTyy3ldXzBC", "nameMatch": "startsWith",
              "orderBy": "name", "attributes": ["site", "status", "pressure"], "live": true},
   "Parameters": {}, "AutoLoad": true, "LiveWebSocket": false, "RefreshIntervalSec": 0
 }}
```

| Member | Meaning |
|---|---|
| `Id` | unique among the sources |
| `SourceType` | one of the six types below |
| `Config` | type-specific settings |
| `Parameters` | default values of the inputs |
| `AutoLoad` | run once after the view has loaded |
| `LiveWebSocket` | `ASSET_ATTRIBUTES`: follow attribute events |
| `RefreshIntervalSec` | 0 to 86400; above 0 the source runs again on a timer (skipped while a call is running or the tab is hidden) |

Rules that apply to every type:

- **Service and events.** Every type has the service `Execute` and the events `Loaded {source}` and
  `Failed {source, error}`.
- **Common outputs.** `loading` (BOOLEAN), `error` (STRING, empty when fine) and `loadedAt` (DATETIME).
- **Inputs.** An input is read at call time from, in order: the value last delivered by a binding, the `Parameters`
  default, the `Config` member of the same name.
- **Missing inputs.** A source whose required input has no value does not call the server. It clears its outputs and
  stays idle, without an error.
- **Latest call wins.** A new call aborts the one in flight. On failure the previous data is kept.
- **Bound inputs do not run the source.** Use an event link, `AutoLoad` or the refresh timer. The exception is
  `ASSET_ATTRIBUTES` with `LiveWebSocket`, which reloads when its `assetId` changes.
- **Session.** Every call uses the viewer's own session, relative to `/api/{realm}`.

| Type | Config | Inputs | Outputs | Platform call |
|---|---|---|---|---|
| `ASSET_QUERY` | `assetTypes`, `parentId`, `recursive`, `namePattern`, `nameMatch` (`contains` default, `exact`, `startsWith`), `attributes` (the attribute columns), `orderBy` (`name`, `createdOn`), `orderDescending`, `limit`, `where`, `live` (default `true`) | `parentId`, `assetType`, `namePattern` | `rows` (DATATABLE: `id`, `name`, `type`, `parentId`, `createdOn`, plus one column per attribute), `count` | `POST /asset/query` |
| `ASSET_ATTRIBUTES` | `assetId`, `attributes` (empty: all), `bufferSize` (300), `liveIntervalMs` (250, at least 50) | `assetId` (required) | `asset` (`{id, name, type}`), `values` (attribute name to value; bind `values.temperature`), `rows` (`name`, `value`, `timestamp`, `type`), `live` (rolling buffer), `lastEvent` | `GET /asset/{assetId}` plus attribute events |
| `ASSET_DATAPOINTS` | `assetId`, `attributeName`, `lastMinutes` (60) or `from` / `to`, `maxPoints` | `assetId`, `attributeName` (both required), `from`, `to` | `rows` (`timestamp`, `value`, oldest first), `count` | `POST /asset/datapoint/{assetId}/{attributeName}` |
| `ATTRIBUTE_WRITE` | `assetId`, `attributeName` | `assetId`, `attributeName` (both required), `value` (ANY) | `result`, `writtenAt` | `PUT /asset/{assetId}/attribute/{attributeName}` |
| `CUSTOM_REST` | `path` (below `/api/<realm>/`, may contain `{name}` placeholders), `method` (`GET`, `POST`, `PUT`, `DELETE`), `query`, `body` | any name: fills the path placeholder of that name, else the query entry, else `body.<name>` | `result`, `rows` (when the result, or its `rows` or `items` member, is an array of objects), `status` | the configured path of the same realm |
| `NAVIGATE` | `view`, `replace`, `target` (`slot`), `params`; or `url`, `newTab`; or `back: true` | the parameters of the target view | `navigatedAt`, `error` only | none; see [navigation.md](navigation.md#the-navigate-data-source) |

Type-specific behaviour:

- **`ASSET_QUERY` filters and order.**
  - Input `assetType` overrides `Config.assetTypes`. `parentId` becomes the query's parent, and `namePattern` a name
    predicate whose `nameMatch` maps to `CONTAINS`, `EXACT` or `BEGIN` (always case-insensitive).
  - `orderBy` lets the platform sort. Together with `limit` it picks the first or last assets.
  - On a super user's target realm the query carries that realm.
- **`ASSET_QUERY` `where`.** A condition `{attribute, op, value}`, or a list of them that must all hold, applied in
  the browser to the rows of the result.
  - `op`: `eq`, `ne`, `lt`, `lte`, `gt`, `gte` (numbers compare as numbers, numeric texts count), or `contains`
    (text, case-insensitive).
  - A missing cell matches only `ne`.
  - `limit` cuts on the server first, so a `where` can return fewer rows than `limit`.
  - Use `where` for small results; filters the platform can apply belong in the query.
- **`ASSET_DATAPOINTS`.** With `maxPoints` the platform downsamples (LTTB); without it, all points are returned.
- **`ATTRIBUTE_WRITE`.** Runs only through an event link, never on `AutoLoad` or a timer. An undefined or empty
  `value` makes no call; `null` is written. An answer with a `failure` member counts as `Failed`.
- **`CUSTOM_REST`.** Does not run when a super user works on another realm through `targetRealm`.

### Live values

`ASSET_ATTRIBUTES` with `LiveWebSocket: true` follows the asset's attribute events:

- **Connection.** One shared event connection per page, opened on first use and closed when the last subscriber
  leaves. There is one server subscription per asset and attribute set, shared and reference counted.
- **Rate.** Events are applied at once but published to the store at most once per animation frame and not more
  often than `liveIntervalMs` (default 250 ms). Bound widgets therefore get at most four updates per second by
  default, whatever the event rate. A hidden tab publishes nothing and catches up once when shown again.
- **What a publish writes.** `values` (a new object only when a value changed), `rows` (only the changed rows are
  new objects), one new `live` row, and `lastEvent`.
- **The `live` buffer.** At most `bufferSize` rows of `{timestamp, <attribute>: value, ...}`, newest last. The
  columns are `Config.attributes`, or else the attributes whose value is a number or a boolean. It exists for charts
  and sparklines; `echarts-chart` streams appended rows without a full redraw.
- **Reconnects.** Subscriptions are restored and the sources reload once. After the tab was hidden for more than
  five minutes the connection is closed, and restored on return.
- **Refresh timer.** A live `ASSET_ATTRIBUTES` source ignores `RefreshIntervalSec`.

`ASSET_QUERY` with `Config.live` (the default) follows the **attribute values** of the rows it returned:

- **Subscriptions.** Each asset of the result is subscribed on the shared connection. Rows whose values changed are
  replaced in a new `rows` array at most every 250 ms; the other rows keep their identity, so a table keeps its
  selection, page and scroll position.
- **The row set is not followed.** New, deleted, renamed or moved assets appear on the next call (`Execute`,
  `AutoLoad` or `RefreshIntervalSec`, which a live query keeps).
- **Size limit.** A result of more than 500 assets is loaded but not followed live; the diagnostics and the console
  show a warning. The subscriptions are sent one after another, so 500 assets need 500 round trips before every row
  is live.
- **No loops.** A live patch never runs the query again. A binding or event link from the table back to the query
  therefore does not loop.

## Events

```json
{"Id": "e-2",
 "TriggerArea": "View", "TriggerId": "view-root", "TriggerEvent": "ParametersChanged",
 "HandlerArea": "Data", "HandlerId": "Machines", "HandlerService": "Execute"}
```

An event link connects a trigger to a handler:

- **Triggers:** a widget event (`UI`), a data source event (`Data`: `Loaded`, `Failed`), or a view event (`View`).
- **Handlers:** a widget service (`UI`) or a data source service (`Data`: `Execute`).

How links run:

- The event payload is passed to the service as its arguments.
- Handlers run after the current store flush, so values bound from the same user action are already delivered.
- Handlers of one trigger run in the order of `Events`.
- The same trigger and handler pair may appear only once.

View events (`TriggerArea: "View"`, `TriggerId`: the root node's `Id`):

| Event | Payload | When |
|---|---|---|
| `Loaded` | `{view}` | once, after the view has loaded |
| `ParametersChanged` | `{view, parameters, changed}` | after a navigation to the same view gave it other parameter values (the page is not remounted). `parameters` holds all current values, `changed` the names that changed. Not raised on load, for a navigation to the same location, or when a binding writes a parameter |

Typical use: link `ParametersChanged` to `Execute` of a source whose input is bound from the parameter. For example,
a page `machine-overview` binds its parameter `site` to the `namePattern` of the asset query `Machines` above (the
machine names start with their site), so `?site=North` and `?site=South` show different machines without a remount.

The `View` area has no services; navigation is the data source type `NAVIGATE`.

## Parameters

```json
{"site": {"baseType": "STRING", "default": "North", "required": false}}
```

- Parameters are the properties of the `View` area. Values come from the run page address, from a menu item, or from
  a `NAVIGATE` source.
- Address values are text and are converted to the declared base type. The address wins over the declared default.
- Unknown parameters are passed through as text and listed in the diagnostics.
- A binding may write a parameter; for example a table selection can set `assetId`.
- At most 50 parameters. Names match `^[a-zA-Z][a-zA-Z0-9]{0,62}$`.
- `required: true` without a default makes the parameter mandatory for `NAVIGATE` sources that open this view
  (checked at publish).

## Layout

Containers place their children; the child's own node carries the layout properties. They are applied by the
runtime to the child's host element and are not passed to the widget:

| Property | Applies when the parent is | Effect |
|---|---|---|
| `Width`, `Height` | any | CSS size: a number is pixels, a string is used as is (`50%`, `auto`). Without them, absolute parents use the manifest's `defaultSize`; elsewhere the widget's own `:host` rule decides |
| `FlexGrow`, `FlexShrink`, `AlignSelf` | `flex-container` | flex item properties. Without `FlexShrink`, a child with a size on the main axis does not shrink. `AlignSelf: stretch` in a row also sets `height: auto` |
| `GridColumn`, `GridRow`, `GridColumnSpan`, `GridRowSpan` | `grid-container` | `grid-column: <c> / span <n>`, `grid-row: <r> / span <n>` |
| `Left`, `Top`, `ZIndex` | `absolute-container` | `position: absolute` with these offsets |
| `Visible` | any | `false` hides the widget (`display: none`); bindable |
| `Fill` | the root only | `true`: the page fills its host (the window, or a layout's slot) instead of growing with its content |

String values of layout properties are used only when they are at most 60 characters and contain none of
`; { } < >`.

Sizing rules:

- **Without `Fill`**, the root grows with its content, so a tall view makes the run page scroll.
- **With `Fill: true`** (the builder's "Fill the window"), heights inside the page are definite. A child with
  `FlexGrow` takes the remaining height, a percent `Height` resolves, and a container whose content does not fit
  scrolls inside itself while the page does not.
- **A `LAYOUT`** always fills its host.

## Validator rules

The View Builder validates the document after every edit. **Errors block publishing; warnings do not. Saving is
always possible.**

The server column says where the server checks the same rule:

- "save": on every save, so the builder can never store it;
- "publish": refused at publish;
- "no": builder only.

| # | Code | Severity | Server | Rule |
|---|---|---|---|---|
| 1 | `endpoint-kind` | error | save | the area of an endpoint is unknown |
| 2 | `widget-not-found` | error | save | a binding or link names a widget node that does not exist |
| 3 | `source-not-found` | error | save | a binding or link names a data source that does not exist |
| 4 | `property-undeclared` | error | no | the property is not declared in the widget's manifest |
| 5 | `property-direction` | error | no | the property is not bindable in this direction (`isBindingSource` / `isBindingTarget`) |
| 6 | `type-mismatch` | error (stale recorded types: warning) | save | the base types cannot be converted ([Type conversion](#type-conversion)) |
| 7 | `target-has-source` | error | no | the target already has another source |
| 8 | `self-binding` | error | save | a binding from an endpoint to itself |
| 9 | `target-read-only` | error | save | a `Session` or `Location` value used as a target |
| 10 | `parameter-undeclared` | error | save | a `View` endpoint names a parameter the view does not declare |
| 11 | `session-field-unknown` | error | no | an unknown `Session` or `Location` field |
| 12 | `source-input-unknown` | error | no | a data source input that its type does not have |
| 13 | `source-output-unknown` | error | no | a data source output that its type does not have |
| 14 | `trigger-event-unknown` | error | no | the trigger event is not declared by the widget, or not emitted by the data source type |
| 15 | `handler-service-unknown` | error | no | the service is not declared by the widget, or not offered by the data source type |
| 16 | `duplicate-event` | error | save | the same trigger and handler pair twice |
| 17 | `binding-cycle` | warning | no | a cycle in the binding graph, reported with its path |
| 18 | `required-input-missing` | error | publish | a required data source input has no value: `ASSET_ATTRIBUTES` `assetId`; `ASSET_DATAPOINTS` and `ATTRIBUTE_WRITE` `assetId` and `attributeName`; `CUSTOM_REST` path placeholders; `NAVIGATE` target parameters that the target view marks as required without a default. A value comes from `Config`, a `Parameters` default or a binding; `null`, a blank text and an empty array do not count |
| 19 | `layout-slot-count` | error | publish | a `LAYOUT` needs exactly one `view-slot` |
| 20 | `slot-outside-layout` | error | publish | a `PAGE` or `DIALOG` must not contain a `view-slot` |
| 21 | `navigate-config` | error (unknown target view: warning) | publish | a `NAVIGATE` source names exactly one destination: a view name, an allowed URL, or `back: true` |
| 22 | `localization-key-unknown` | warning | no | a `[[key]]` that is in neither the realm's `default` texts nor `system` |
| 23 | `state-unknown` | warning | no | a state definition name that does not exist |
| 24 | `theme-unknown` | warning | no | the view's theme, or a theme named in a property with editor `theme`, does not exist |
| 25 | `dependency-missing` | warning | no | an object in the view's dependency list is missing in the realm or not visible to the user (references through the layout, menus, widgets, libraries and navigation targets) |
| 26 | `column-invalid` | warning | no | a table column member the table cannot use (`align`, `display`, `format`, `marker`) |

Structure checks and reminders:

| Code | Severity | Server | Check |
|---|---|---|---|
| `widget-type-unknown` | warning | publish | the widget type is not published in the realm, is deprecated or was deleted |
| `not-a-container` | error | publish | children under a widget that is not a container |
| `source-never-loaded` | warning (reminder) | no | a data source that nothing runs: no `AutoLoad`, no timer and no event link |

The server also checks the structure of the document on every save ([api.md](api.md#content-checks)). Its problems
are mapped onto the nodes in the builder.

## Run page addresses

```
/view-studio/#/run/<view name>?<parameter>=<value>&...
/view-studio/?realm=<realm>#/run/<view name>?<parameter>=<value>
```

- `?realm=` before the hash selects the sign-in realm (default `master`).
- The query after the hash carries the view parameters, plus these reserved keys, which are never parameters:

| Key | Meaning |
|---|---|
| `debug=1` | shows the diagnostics panel: load timings per phase, data source status, live statistics, the validator's result, unknown parameters, locale and theme |
| `lang=<locale>` | the first locale of the page (not stored) |
| `realm` | reserved |
| `targetRealm=<realm>` | a super user signed in to `master` runs a view of that realm |
| `vs.*` | reserved prefix |

Examples:

- `/view-studio/#/run/machine-overview`
- `/view-studio/#/run/machine-overview?site=North`
- `/view-studio/#/run/machine-detail?assetId=5mH8cJq1Rz2Xb4Kd9TfWvY`
- `/view-studio/#/run/machine-overview?lang=tr&debug=1`

The run page reuses the browser's Keycloak session; there is no second sign-in. The builder's **Run** button saves
first and opens this page in a tab of its own per view (`vs-run-<name>`), which **Run** reuses.

In the studio, views are addressed by name: `#/views` (list) and `#/views/<name>/edit` (builder).

## The View Builder

| Area | Content |
|---|---|
| Top bar | Save (Ctrl+S, with revision conflict handling), Publish, Undo and Redo (Ctrl+Z, Ctrl+Y, at least 50 steps), Run, canvas size, parameters, Page settings (layout, theme), preview language and theme |
| Left | **Widgets** (palette by category, searchable; drag to add, or Enter or Space to add to the selected container) and **Explorer** (the tree: select, reorder, rename the display label, move with Alt+Up / Alt+Down) |
| Canvas | the real view rendered by the runtime. Data sources run only on "Test" (once) or with "Live data"; "Interact" lets the pointer reach the widgets |
| Right | **Properties** (generated from the manifest, plus the layout properties that apply under the parent), **Data** (add and configure data sources, "Test", drag outputs and events), **Bindings**, **Problems**, **Dependencies** |

Editing:

- **Drag and drop.** Drop positions follow the container: insert lines in flex containers, cells in grid
  containers, coordinates (with optional 8 px snap) in absolute containers. Resize handles write `Width` and
  `Height`. Arrow keys nudge absolute children by 1 px, or 8 px with Shift.
- **Drag to bind.** Drag a data output, a parameter, a session or location field, or a widget output onto the
  canvas. The widgets with a compatible target are highlighted, and a popover lists their properties and the known
  fields of a table output. "Configure bindings" offers the same choices from two keyboard-operable lists.
- **Copy and paste.** Delete, Ctrl+C, Ctrl+V and Ctrl+D copy, paste and duplicate. Bindings and event links inside
  the copied set are copied with new ids.
- **Localized texts.** A localizable property field has a token button: pick a key, or "Create key from this text".
- **Leaving with unsaved changes.** The builder asks "Save and leave", "Leave without saving" or "Stay".
