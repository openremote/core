# Layouts, menus and navigation

This guide covers how views are framed by layouts, how menus are defined and filtered by role, and how a view
navigates to another. The REST details are in [api.md](api.md#menus).

## Layouts and the view slot

A **layout** is a view of type `LAYOUT`. It frames pages, for example with a header and a side menu, and contains
exactly one `view-slot` widget: the place where the page is shown. A **page** (`PAGE`) names its layout with
`layoutViewId` (in the builder: Page settings, "Run in layout").

A layout `app-shell` built only from built-in widgets has this tree:

```
view-root (flex-container, column)
  header (flex-container, row): title (value-display, Value bound to Location.title), back button, home button,
                                locale-select, theme-select
  body (flex-container, row, FlexGrow 1)
    menu (menu-nav, Menu "main")
    slot (view-slot, DefaultView "machine-overview", FlexGrow 1)
```

Rules:

- **No nesting.** A `LAYOUT` or `DIALOG` cannot itself have a layout.
- **Slot count.** A layout needs exactly one `view-slot`, and a page or dialog may not contain one. These are
  validator rules 19 and 20; the server checks them at publish.
- **Sizing.** A layout fills its host. The slot takes the space the layout leaves, and the page scrolls inside the
  slot. A page with `Fill: true` on its root fills the slot exactly instead of growing with its content.
- **New layouts.** A new layout created from the views list starts from a template: a header row whose label is
  bound to `Location.title`, then a row with a `menu-nav` and the `view-slot`.

### The view host

The run page (`/view-studio/#/run/<view>`) is a view host. It reads the page with
`GET /views/by-name/{name}/runtime`, which also returns the name of the page's layout. Then:

- **Same layout.** If the layout is already shown, only the page is replaced inside the slot. The layout instance,
  with its store, data sources, menu state and scroll position, stays mounted.
- **Different or no layout.** The layout is replaced.
- **Opening a layout directly** shows the page named by the slot's `DefaultView`. Without one, it shows the default
  item of the menu of the layout's first `menu-nav`, as a replace.
- **Errors.** A page that cannot be read or loaded shows its message with "Retry" inside the slot, and the layout
  stays usable. A layout that cannot be loaded leaves the page shown alone.
- **Theme.** The layout applies its theme. A page in the slot inherits it, unless the page has
  `useLayoutTheme: false`; then its own theme or the realm default is applied to the page.

### `view-slot`

| Property | Type | Default | Notes |
|---|---|---|---|
| `DefaultView` | STRING | `""` | the page shown when the layout itself is opened; `references: "view"`; not bindable |
| `Padding` | NUMBER | `0` | pixels around the page; binding target |

In the builder, the slot draws a labelled placeholder ("Page content") with the default view's name.

## Menus

A **menu** is a named tree of items stored per realm. Menus are edited in **Views > Menus** (role `write:insights`).
The menu editor offers:

- the item tree, operable entirely by keyboard (arrow keys, Alt+Up / Alt+Down to move, Alt+Right / Alt+Left to
  indent and outdent, Insert, Ctrl+D, Delete, F2), with drag and drop in addition;
- an item form, menu settings, a Problems tab, undo and redo;
- a **Preview as** tab that renders the menu for a chosen role set.

```json
{"name": "main", "label": "[[app.menu.title]]", "icon": "home", "allowedRoles": [],
 "items": [
   {"id": "monitoring", "label": "[[app.menu.monitoring]]", "icon": "view-dashboard", "linkType": "MENU",
    "items": [
      {"id": "overview", "label": "[[app.menu.overview]]", "icon": "view-dashboard", "linkType": "VIEW",
       "destination": "machine-overview", "isDefault": true},
      {"id": "report", "label": "[[app.menu.report]]", "icon": "chart-line", "linkType": "VIEW",
       "destination": "daily-report"}]},
   {"id": "sites", "label": "[[app.menu.sites]]", "icon": "map-marker", "linkType": "MENU",
    "items": [
      {"id": "site-north", "label": "[[app.menu.siteNorth]]", "icon": "map-marker", "linkType": "VIEW",
       "destination": "machine-overview", "params": {"site": "North"}}]}]}
```

(An excerpt of the example's menu.)

| `linkType` | `destination` | Other members |
|---|---|---|
| `VIEW` | a view name (the view need not exist when the menu is saved) | `params` (at most 20; string, number or boolean values; not `debug`, `realm`, `lang`, `targetRealm`), `isDefault` |
| `MENU` | the name of another menu, **or** inline `items` (exactly one of the two) | |
| `HYPERLINK` | an allowed URL: `http(s)://` with a host, `mailto:`, or a path starting with `/` or `#` | `target`: `_self` (default) or `_blank` |

Every item has an `id` (`^[A-Za-z0-9_-]{1,40}$`, unique in the menu), a `label` (may be a `[[key]]` token), an
optional `icon` and optional `allowedRoles`. Limits:

- at most 200 items;
- inline nesting at most 5 levels;
- at most one `isDefault` item, which must be a `VIEW` item;
- `allowedRoles` with at most 30 names.

### Role filtering

Readers never receive the stored menu. They receive the **effective menu** (`GET /menus/{name}/effective`),
computed on the server for the caller's roles: the client roles of `openremote` and the realm roles of the token.

- **Visible items.** An item is visible when one of these holds:
  - its own non-empty `allowedRoles` contains a role of the caller;
  - it has none, and the menu's `allowedRoles` is empty or contains a role of the caller.
- **Item lists override the menu's.** An item's own list replaces the menu's default for that item.
- **Referenced menus.** For items that come from a referenced menu, that menu's `allowedRoles` is the default.
- **Hidden sub trees.** A hidden `MENU` item hides its whole sub tree.
- **Super users** see every item.
- **No access.** A caller who is allowed by neither the menu nor any item gets an empty menu (200), never an error,
  so a layout always renders.
- **Omitted items.** `MENU` items without visible children, `VIEW` items whose view does not exist or is not
  published, and `HYPERLINK` items whose URL is not allowed.
- **No trace of hidden items.** The answer contains no `allowedRoles`, and hidden items leave no ids, labels or
  counts.
- **Referenced items.** A `MENU` item with a `destination` gets the referenced menu's visible items. Their ids are
  prefixed with the referencing item's id and `/`. Cycles and missing menus give no children.
- **Default item.** `defaultItemId` is the first visible `isDefault` item, else the first visible `VIEW` item.

The menu editor's "Preview as" calls `POST /menus/preview` with the unsaved menu and a role set, and renders the
result with the real `menu-nav`. Roles are offered from the realm's client roles when the session may list them;
otherwise they are typed as free text.

### `menu-nav`

| Property | Type | Default | Notes |
|---|---|---|---|
| `Menu` | STRING | `""` | the menu name; editor `menu` (a picker in the builder, with "Edit menu") |
| `Orientation` | STRING | `vertical` | `vertical`: nested groups that expand in place; `horizontal`: the top level in a row, groups as fly-outs that stay inside the window |
| `Collapsed` | BOOLEAN | `false` | target and source: icons only (labels stay as tooltips and for assistive technology); the collapse button writes it |
| `ShowIcons` | BOOLEAN | `true` | |
| `ActiveItem` | JSON | `null` | source: `{id, label, linkType, destination?, params?}` of the item that matches the location |

Event: `ItemSelected {item}`.

Behaviour:

- **Links.**
  - A `VIEW` item is a real `<a href>`, so middle click and "open in new tab" work. A plain click navigates in
    place.
  - A `HYPERLINK` is a link only when its URL is allowed, with `rel="noopener"` for `_blank`; otherwise it is shown
    disabled.
  - A `MENU` item is a button with `aria-expanded`.
- **Active item.** The `VIEW` item whose view equals the location's and whose params all equal the location's
  (extra location params do not matter). The item with the most matching params wins; on a tie, the first in the
  tree. Values compare as text, and an item param with an empty value means "not given". The active item gets
  `aria-current="page"`, and its groups are opened.
- **Keyboard.** One tab stop. Arrow keys move between items, Home and End go to the ends, Escape closes the open
  group, Enter or Space activate.
- **Empty states.** No menu name, loading, failed and empty menus show a quiet note, never an exception.

## Navigation

### Location and history

- **One entry per navigation.** Each navigation is one browser history entry; `replace` replaces the current entry.
  A navigation to the location already shown writes nothing. Back and Forward re-run the host with the entry's
  location.
- **Latest wins.** A navigation started while another is loading cancels the older one. A cancelled navigation never
  mounts and writes no history. The new page is mounted hidden and replaces the old one once it has settled.
- **Parameter-only changes.** If only the parameters change on the same view, the page is not remounted. Its
  parameter values are updated, the bindings propagate, and the page raises the view event `ParametersChanged`
  ([views.md](views.md#events)).
- **Empty parameters.** Parameters with empty values are dropped when navigating.

### The `NAVIGATE` data source

Navigation from a view is a data source of type `NAVIGATE`. It sends no request; it is an action with bindable
inputs, so every builder mechanism for data sources works with it. Link an event to its `Execute`.

| `Config` | Effect |
|---|---|
| `{"view": "machine-detail", "params": {"assetId": "5mH8cJq1Rz2Xb4Kd9TfWvY"}}` | open a view; `replace: true` replaces the history entry; `target: "slot"` is the only target |
| `{"url": "https://example.org", "newTab": true}` | open an allowed URL |
| `{"back": true}` | go back |

Inputs and outputs:

- **Inputs.** The parameters of the target view. Their values come from bindings, then `Parameters`, then
  `Config.params`. The builder offers the target view's parameters as inputs.
- **Outputs.** `navigatedAt` and `error`, and the event `Failed`. A refused URL writes `error` and emits `Failed`.
- **Never automatic.** It never runs on `AutoLoad` or a timer.
- **Outside a view host** (the builder canvas, the Widget Studio preview), navigation is recorded, not performed.

Publish checks:

- Exactly one destination is named.
- The `url` is allowed, and `view` matches the name pattern.
- Every parameter that the target view marks as required without a default is supplied.

A view that does not exist is only a builder warning.

A page `machine-overview` opens the page `machine-detail` (parameter `assetId`) for the machine selected in its
table:

```json
{"OpenDetail": {"Id": "ds-OpenDetail", "SourceType": "NAVIGATE", "Config": {"view": "machine-detail"},
                "Parameters": {}, "AutoLoad": false, "LiveWebSocket": false, "RefreshIntervalSec": 0}}
```

```json
{"Id": "b-24", "SourceArea": "UI", "SourceId": "machineTable", "SourceProperty": "SelectedRow.id", "SourceBaseType": "ANY",
 "TargetArea": "Data", "TargetId": "OpenDetail", "TargetProperty": "Parameters.assetId", "TargetBaseType": "STRING"}
```

```json
{"Id": "e-5", "TriggerArea": "UI", "TriggerId": "machineTable", "TriggerEvent": "RowDoubleClicked",
 "HandlerArea": "Data", "HandlerId": "OpenDetail", "HandlerService": "Execute"}
```

The layout's back and home buttons link `Clicked` to `NAVIGATE` sources with `{"back": true}` and
`{"view": "machine-overview"}`.

### Location values

Every view can bind from the `Location` area:

| Endpoint | Type | Value |
|---|---|---|
| `Location.view` | STRING | the name of the page shown |
| `Location.params` | JSON | its parameters; `Location.params.<name>` for one |
| `Location.title` | STRING | the page's display name, with `[[key]]` tokens resolved (also after a locale switch) |

In a layout they describe the page in the slot. The layout `app-shell` above shows the page title in the
`value-display` of its header:

```json
{"Id": "b-1", "SourceArea": "Location", "SourceId": "Location", "SourceProperty": "title", "SourceBaseType": "STRING",
 "TargetArea": "UI", "TargetId": "title", "TargetProperty": "Value", "TargetBaseType": "ANY"}
```

The run page also sets the document title from the page's display name.

### From widget code

Widgets use `ctx.navigation` (`navigate`, `hrefFor`, `open`, `back`, `current`, `onChange`) and `ctx.menus.effective`.
See [widgets.md](widgets.md#optional-services).
