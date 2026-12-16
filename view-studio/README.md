# View Studio for OpenRemote

View Studio adds a page builder and an in-browser widget editor to the [OpenRemote](https://openremote.io)
Manager 1.36.0. Pages, called **views**, are assembled from widgets in the browser, bound to asset data without
code, and run on their own page next to the Manager. Widgets are single ES modules that are written, previewed and
published in the browser as well. View Studio is an extension: one JAR for the Manager, one folder of static web
files and one script line in the Manager's `index.html`. It does not change OpenRemote's code, its database schema
or its migrations, and it can be removed again.

It is a personal project, shared as a showcase. It has been built and tested against OpenRemote Manager 1.36.0
only.

The screenshots below show an example application built with View Studio; that application is not included in this
repository.

## Features

### Widget Studio

- Write a widget (JavaScript module, CSS and manifest) in a code editor and see it in a live preview. The preview
  runs in a sandboxed frame without network access and without the session token; a widget that stops responding is
  stopped after 3 seconds.
- The manifest describes the widget's properties (value type, binding direction, editor hint), events and
  services. The editor keeps a generated copy of it in the module.
- Draft and published versions, clone, deprecate, a test console for properties, events and services, preview
  language and preview theme.
- Twelve built-in widgets: flex, grid and absolute containers, value display, button, text input, data table,
  ECharts chart, view slot, menu, language select and theme select.

![Widget Studio: code editor, Manifest tab and live preview](docs/img/widget-studio.png)

### Library Manager

- Upload JavaScript (ES module or UMD) and CSS libraries per realm, for example Apache ECharts, and import them in
  widget code by their package name through an import map.
- Versions are immutable; "Used by" shows which widgets depend on a library.

![Library Manager with an uploaded ECharts library](docs/img/library-manager.png)

### View Builder

- Drag widgets onto a page and arrange them in flex, grid or absolute containers; undo and redo, copy and paste,
  keyboard alternatives for adding widgets and for drag to bind.
- Data sources: asset query, asset attributes (with live values over the Manager's event connection), datapoint
  history, attribute write, calls to the realm's own REST API, and navigation.
- Bind by drag and drop or from a keyboard operable dialog: data source outputs to widget properties, widget outputs
  to data source parameters, widget and data source events to services.
- A validator lists problems while you edit; errors block publishing, warnings do not.

![View Builder: palette, canvas, Explorer and Properties](docs/img/view-builder.png)
![Binding a data source output to a widget property](docs/img/builder-bindings.png)

### Runtime and stand-alone run page

- Published views run on a stand-alone page, `/view-studio/#/run/<view name>`, with view parameters in the
  address. The page reuses the Manager's sign-in.
- One shared event connection per page; live values are coalesced, so widgets get a steady update rate whatever the
  event rate.

![A page of an application built with View Studio, on the stand-alone run page, dark theme](docs/img/run-lines-dark.png)
![Another page of the same application, with charts, dark theme](docs/img/run-oee-dark.png)

### Layouts, menus and navigation

- A **layout** is a view that frames pages with a header and a menu; pages are switched inside its view slot while
  the layout stays mounted.
- Menus are stored per realm; items are shown according to the user's OpenRemote roles, filtered on the server.
- Navigation with parameters, browser Back and Forward, links that work with middle click.

![Menu editor with "Preview as"](docs/img/menu-editor.png)

### Localization, themes and state formatting

- Texts are `[[key]]` tokens, looked up in the user's language, then in the realm's `default` texts, then in the
  built-in texts (English, with a Turkish translation). A grid editor with CSV and JSON import and export.
- Themes are sets of design tokens (CSS custom properties) with a contrast check and a live preview; users can switch
  theme and language at run time without a reload.
- State definitions map values to colours, icons and labels; the value display and the data table columns use them.

![Localization editor with English and Turkish](docs/img/localization-editor.png)
![Theme editor with the contrast list and the live preview](docs/img/theme-editor.png)
![State definition editor with the test field](docs/img/state-editor.png)
![The same application with a light theme, in Turkish](docs/img/run-lines-light-tr.png)

### Where used, delete protection, export and import

- "Where used" for every object, and a dependency list per view.
- Deleting an object that others use is refused with the list of users, unless the deletion is confirmed twice.
- Export views, menus, widgets, themes and state definitions with their dependencies as one ZIP bundle, and import
  it into another realm or server; the import shows a plan before anything is written and runs in one transaction.

![Export dialog with the dependency plan](docs/img/export-dialog.png)
![The Dependencies tab of the View Builder](docs/img/dependencies-tab.png)

### Multi-realm and roles

- Every object belongs to one realm; every query filters on it.
- Access follows OpenRemote's client roles: `read:insights` to view, `write:insights` to edit views, menus, texts,
  themes and state definitions, `write:admin` to write widget code and upload libraries.
- A super user of the `master` realm works on the realm the Manager's realm picker shows.

## How it integrates with OpenRemote

| Part | Where it goes | What it does |
|---|---|---|
| Extension JAR `view-studio-extension-<version>.jar` | `/deployment/manager/extensions/` in the Manager container | A `ContainerService` that registers the REST API under `/api/{realm}/view-studio` and keeps its data in its own PostgreSQL schema `view_studio`, with its own numbered migrations |
| Static web app | `/deployment/manager/app/view-studio/` (the Manager's custom app folder) | The Manager serves it at `/view-studio/`: the studio pages, the View Runtime and the stand-alone run page |
| One `<script>` line | the Manager's `index.html` | Loads `manager-boot.js`, which adds the **Views** and **Widgets** tabs after **Insights** |

- No OpenRemote source file, table or migration is changed. Nothing outside the schema `view_studio` is created,
  altered or read by the extension. If the extension cannot start (for example a failed migration), the Manager keeps
  running and the View Studio API answers 503.
- The Manager's `index.html` is part of the Manager image. View Studio regenerates a patched copy from the image's
  own file and mounts it over the original. After an OpenRemote image update that copy must be generated again.
- The tabs rely on a few names inside the Manager's UI bundle. If a future release renames them, the tabs are missing
  and the studio is still reachable at `/view-studio/`.

See [docs/architecture.md](docs/architecture.md) and [docs/install.md](docs/install.md).

## Requirements

- OpenRemote Manager **1.36.0** running with Docker Compose, and shell access to its Docker host (locally, or over
  SSH with key authentication).
- To build: JDK 21, Node.js 22 or later with npm, bash (Linux, macOS, or Git Bash on Windows), and the Manager
  1.36.0 JARs to compile against.
- Python 3.12 for the API tests (standard library only).
- A current desktop browser.

## Quick start

The steps below are a summary. [SETUP.md](SETUP.md) takes a fresh clone to a working build: the settings files
from their templates, the Manager JARs, `npm ci`, and the test fixtures. [docs/install.md](docs/install.md) has the
details of the installation itself.

1. **Build** (first prepare the clone as in [SETUP.md](SETUP.md)):

   ```sh
   bash view-studio/scripts/fetch-manager-libs.sh 1.36.0   # Manager JARs to compile against, from the Manager image
   # (without Docker on this machine: add --from-container to copy them from the running Manager over SSH)
   bash view-studio/backend/build.sh                       # extension JAR and unit tests
   cd view-studio/frontend && npm ci && npm test && npm run build
   ```

2. **Configure the deploy scripts** with the Docker host, the SSH user and the host folder that is mounted into the
   Manager container as `/deployment` (or `VS_DEPLOY_MODE=local` on the Docker host itself). Put them in
   `deploy/deploy.local.env`, created from its template as described in [SETUP.md](SETUP.md), or export them:

   ```sh
   export VS_DEPLOY_HOST=<docker host> VS_DEPLOY_USER=<ssh user> VS_DEPLOY_ROOT=<host folder mounted as /deployment>
   ```

3. **Mount three paths** into the Manager container (once, in your `compose.override.yaml`): the extensions folder,
   the custom app folder, and the patched `index.html` over `/opt/web/manager/index.html`. Create the patched file
   with `bash view-studio/deploy/patch-manager-index.sh` before you recreate the container with the override.
4. **Deploy:**

   ```sh
   bash view-studio/deploy/deploy.sh             # copies the JAR, restarts the Manager container, waits until healthy
   bash view-studio/deploy/deploy-frontend.sh    # copies the web app and patches index.html (no restart)
   ```

   Open the Manager: the **Views** and **Widgets** tabs appear after **Insights**.
5. **Upload ECharts.** In **Widgets > Libraries**, upload `echarts.esm.min.js` of Apache ECharts 5.5.0 as package
   `echarts`, version `5.5.0`. The built-in chart widget is published automatically once the library is there.
6. **Build a first page:** in **Views**, create a view, add a data table and an asset query data source, bind the
   query's `rows` to the table's `Data` and publish it ([docs/views.md](docs/views.md)). Open it at
   `/view-studio/#/run/<view name>` on your Manager's address.
7. **Write a first widget** (optional): [examples/hello-widget](examples/hello-widget/README.md) is a small,
   complete custom widget to paste into the Widget Studio; [docs/widgets.md](docs/widgets.md) walks through it.

## Repository layout

| Folder | Content |
|---|---|
| [`backend/`](backend/) | The extension JAR: Java 21 sources (`org.viewstudio`), the built-in widgets, the database migrations, the localization texts of the built-ins, `build.sh` and the unit tests |
| [`frontend/`](frontend/) | The web app (TypeScript, Lit, Vite): Widget Studio, Library Manager, View Builder, the editors, the View Runtime, the stand-alone shell and the Manager shell; Vitest tests |
| [`deploy/`](deploy/) | Deploy scripts, the `index.html` patch and `manager-boot.js` ([deploy/README.md](deploy/README.md)) |
| [`scripts/`](scripts/) | `fetch-manager-libs.sh`: copies the Manager JARs to compile against out of the Manager image, or out of the running Manager container over SSH |
| [`tests/`](tests/) | The live API test suite (Python, standard library) and its fixture provisioning |
| [`examples/`](examples/) | `hello-widget`, a small custom widget (manifest, module, styles) with a Node test |
| [`third-party/`](third-party/) | Licence files of Apache ECharts, which the built-in chart widget uses ([THIRD-PARTY.md](THIRD-PARTY.md)) |
| [`docs/`](docs/) | The documentation ([index](docs/README.md)) |

## Documentation

- [Architecture](docs/architecture.md): components, data model, security, runtime, Manager integration.
- [Installation](docs/install.md): install, upgrade, uninstall, run the tests.
- [Writing widgets](docs/widgets.md): the widget contract, `ctx`, a worked example, the built-in widgets.
- [Building views](docs/views.md): the view document, bindings, data sources, events, layout, validator rules.
- [Layouts, menus and navigation](docs/navigation.md).
- [Localization, themes and state formatting](docs/presentation.md).
- [Where used, delete protection, export and import](docs/packaging.md).
- [REST API](docs/api.md).

## Security model in brief

- Every request is checked by the platform for the endpoint's role; the extension then decides the one realm the
  request works on and filters every query on it. Ids of another realm answer 404.
- Widget code and uploaded libraries run in the Manager's origin with the signed-in user's session, like any other
  code of the Manager UI. A shadow root is a style boundary, not a security boundary. That is why only users with
  `write:admin` can write, publish or upload them: treat widget authoring as an administrator capability.
- Draft code runs only in the sandboxed preview frame, which never receives a token.
- Tokens are kept in memory only, never in browser storage.
- Theme token values, menu links and `CUSTOM_REST` paths are checked against allow rules on the server.

Details: [docs/architecture.md](docs/architecture.md#security).

## Status and limitations

Version 0.1.0. Built for and tested with OpenRemote Manager 1.36.0; other versions are untested. Known limitations:

- The Manager tabs depend on internals of the Manager's UI bundle, and the `index.html` patch must be applied again
  after every OpenRemote image update.
- The server cannot syntax-check widget JavaScript; a published widget is as powerful as the session of the user who
  views it. No content security policy is added to the Manager.
- A view has one content: saving a published view changes what readers see at once; publishing only runs the
  publish checks again and counts the version up.
- The view type `DIALOG` is stored and validated, but there is no runtime function that opens a view as a dialog.
- An asset query follows attribute value changes of the assets it returned, but not new, deleted or renamed assets
  (those appear on the next run of the query); above 500 assets it is not followed live at all.
- The data table has no sorting.
- Run always opens the stand-alone page in its own browser tab, never inside the Manager.

The full list is in [docs/architecture.md](docs/architecture.md#limitations). Changes per version are listed in
[CHANGELOG.md](CHANGELOG.md).

## Licence

Copyright (C) 2026 Can Otruş <canotrus@gmail.com>

View Studio is free software under the GNU Affero General Public License, version 3 or (at your option) any later
version (AGPL-3.0-or-later), the licence of OpenRemote itself. See [LICENSE](LICENSE); the copyright notice is also
in the header of each source file. Third-party software and its licences are listed in
[THIRD-PARTY.md](THIRD-PARTY.md).

View Studio is an independent extension. It is not affiliated with or endorsed by OpenRemote Inc.
