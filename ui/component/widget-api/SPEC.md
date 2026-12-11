# Standalone Insights widgets: draft spec (v0)

Draft for [#3629](https://github.com/openremote/core/issues/3629): Insights widgets built as standalone packages and loaded by the app at runtime. What this branch implements is marked (prototype).

## Architecture

| Package                   | Used by                   | Holds                                                                                                                                               | Depends on                   |
| ------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `@openremote/widget-api`  | widget authors, as a peer | base classes, types, `WIDGET_API_VERSION`                                                                                                           | `lit`, `or-element`, `model` |
| `@openremote/widget-host` | apps that show widgets    | widget registry (manifests, version and path checks, import, translations), `<or-widget-view>`, `<or-widget-settings-view>`, the shared module list | every shared package         |
| `@openremote/util`        | app and widget builds     | `WidgetHostPlugin` for apps, `getWidgetConfig` for widgets                                                                                          | rspack                       |

They are separate so that a widget's dependency stays small and stable, while loading, discovery and the shared list can change without touching the widget contract. A widget never imports the host at runtime; its build only reads the host's shared module list.

Packages, at build time:

```mermaid
flowchart LR
  Widget["Widget package"] -- peer --> API["widget-api"]
  Widget -- peers --> Shared["Shared packages<br/>lit, core, rest, or-map, ..."]
  Host["widget-host"] --> API
  Host --> Shared
  Builder["or-dashboard-builder"] --> Host
  App["App"] --> Host
  App -. optional .-> Builder
```

Build and deploy. The app's own rspack build, with `WidgetHostPlugin` added, writes everything into the app's output folder, which is served as it is today. Widget code ends up next to the app bundle, never inside it.

```mermaid
flowchart LR
  subgraph In["Input"]
    AppSrc["App sources"]
    Widgets["Widget packages<br/>workspace or npm"]
  end
  subgraph Out["App output folder"]
    Bundle["App bundle<br/>incl. shared modules"]
    Files["widgets/&lt;id&gt;/<br/>index.js, settings.js,<br/>widget.json, locales"]
    List["widgets/index.json"]
    Shims["widget-host/shared/*.js"]
  end
  Build["App build<br/>rspack + WidgetHostPlugin"]
  AppSrc --> Build
  Widgets --> Build
  Build --> Bundle & Files & List & Shims
```

What the plugin adds:

- `widgets/<id>/`: each widget the app lists, built from source or copied from its package (see [Showing widgets in an app](#showing-widgets-in-an-app)).
- `widgets/index.json`: the installed widgets, as paths to their manifests, e.g. `{ "widgets": ["kpi/widget.json", "map/widget.json"] }`. At startup the app passes it to `widgetRegistry.loadIndex()`, which fetches each `widget.json`. The builder then knows which widget types exist, with names, icons and sizes, without loading any widget code.
- `widget-host/shared/*.js`: one small generated file, a shim, per shared module. A built widget still contains imports such as `import { html } from "lit"`, and a browser cannot resolve a bare name like `lit` by itself. The import map the app installs points `lit` at `widget-host/shared/lit.js`, and that file only hands out the app's own copy of `lit`, from the app bundle:

  ```js
  const m = await globalThis.__orWidgetHost.import("lit");
  export const { html, css, LitElement /* ... */ } = m;
  ```

  So the widget runs on the same `lit`, `manager` and `or-map` instances as the app, not on copies of its own. See [Shared modules](#shared-modules).

At runtime. A dashboard stores only the type id and config of each widget. The grid creates an `<or-widget-view>` per widget, which asks the registry for that type's code, creates the widget element and passes the config. The widget then fetches its data through the app's shared `manager`, as the built-in widgets do today.

```mermaid
flowchart LR
  Builder["Dashboard builder<br/>or Insights grid"] --> View["or-widget-view"]
  View --> Registry["WidgetRegistry"]
  Registry -- "widget list, widget.json, import()" --> Files["Widget files"]
  Builder -- "widgetTypeId, widgetConfig" --> Dashboards["Dashboard REST"]
  View --> Widget["Widget"]
  Widget -- "shared manager" --> Data["Asset and datapoint REST,<br/>events websocket"]
```

Loading one widget:

```mermaid
sequenceDiagram
  participant App
  participant Host as widget-host
  participant Server as Manager
  participant Widget as Widget module
  App->>Host: installSharedModules(), adds the import map
  App->>Host: loadIndex("widgets/index.json")
  Host->>Server: GET widgets/index.json
  Host->>Server: GET widget.json of each widget
  Host->>Host: validate, check widget API range
  App->>App: manager.init with configureWidgetTranslations
  App->>Host: render or-widget-view type="kpi"
  Host->>Server: import index.js
  Host->>Server: GET locales/{lng}.json through i18next.loadNamespaces(id)
  Widget->>Host: import "lit", "@openremote/core" via import map shims
  Host-->>Widget: the app's own module instances
  Widget-->>Host: customElements.define(...)
  Host->>Host: createElement(manifest.element), set widgetConfig
  Note over App,Widget: On a language switch, i18next loads the widget's file for the new language before languageChanged, then or-translate re-renders
```

### Render only or full builder

- Render only: an app imports `@openremote/widget-host`, installs the shared modules, loads the widget list and renders `<or-widget-view>` with a type and a config. Examples are custom apps and the Assets page. The builder's grid and its editor dependencies stay out.
- Full builder: `or-dashboard-builder` adds the grid, the widget browser (built from manifests, no widget code loaded) and the settings panel (`settingsElement`, plus shared panels).
- The Insights app needs the grid in view mode only, so a separate grid entry point would save it the editor.

## Widget package

```text
my-widget/
├── package.json      peerDependencies on lit, @openremote/widget-api and every shared module it imports
├── widget.json       manifest
├── rspack.config.js  getWidgetConfig(__dirname) from @openremote/util
├── src/index.ts      importing it defines the widget element
├── src/settings.ts   optional, importing it defines the settings element
├── locales/<lng>.json
└── build/dist/       index.js, settings.js, widget.json, locales/ (what gets deployed)
```

## Manifest `widget.json`

| Field                                                                  | Meaning                                                                                                    |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `id`                                                                   | Type id, stored as `widgetTypeId` (prototype)                                                              |
| `version`                                                              | Widget package version (prototype)                                                                         |
| `api`                                                                  | Caret range of the widget API it needs, e.g. `^0.1.0` (prototype)                                          |
| `module`                                                               | Entry module, relative and inside the manifest's folder (prototype)                                        |
| `element`, `settingsElement`                                           | Tags the module defines (prototype)                                                                        |
| `settingsModule`                                                       | Module that defines `settingsElement`, loaded only by an editor; defaults to `module` (prototype)          |
| `displayName`, `displayIcon`                                           | Translation key and MDI icon for the widget browser (prototype)                                            |
| `minColumnWidth`, `minColumnHeight`, `minPixelWidth`, `minPixelHeight` | Grid limits, as today (prototype)                                                                          |
| `defaultConfig`                                                        | Config of a new widget, also fills fields missing from a stored config (prototype)                         |
| `translations`                                                         | File per language, loaded as the namespace named after `id`; see [Translations](#translations) (prototype) |
| `configSchema`                                                         | Proposed: JSON Schema of the config, for backend validation, a generated settings form and agents          |
| `peerDependencies`                                                     | Proposed: copied from package.json at build time, so the host checks every shared module, not only `api`   |
| `configVersion`                                                        | Proposed: version of the config shape; see [Config changes](#config-changes)                               |

The default config holds static values only. A value computed when a widget is created, such as a time window from the current time, needs either an optional `getDefaultConfig()` export or a config that stores a relative window instead of timestamps. The line chart package stores no timestamps, and `or-chart` fills them in from the time preset (prototype).

## Module contract

- Importing `module` defines `element`, and importing `settingsModule` defines `settingsElement`; neither does anything else (prototype). An app that only renders never loads settings code.
- The host creates the elements by tag, without constructor arguments, and sets `widgetConfig`. Today's `new KpiWidget(config)` becomes property based.
- The widget element implements `refreshContent(force)` and may use `getDisplayName`, `getEditMode` and `getWidgetLocation`, as today.
- `<or-widget-view>` fills its parent, so a widget whose root has `height: 100%` fills its dashboard cell (prototype).
- The settings element takes `widgetConfig` and reports every change with a `settings-changed` event (prototype).
- Proposed optional exports of `module`: `getDefaultConfig()` for computed defaults and `migrateConfig(config, fromVersion)` for [config changes](#config-changes).
- The stored config is never rewritten by the host; defaults are merged into a copy (prototype).

## Translations

- A widget's translations are the i18next namespace named after its `id`, used as `<id>:<key>` (prototype).
- Text in templates uses `<or-translate>`, which re-renders on `languageChanged` (prototype).
- Proposed: `OrWidget` mixes in `translate(i18next)`, so text a widget computes in code, such as chart labels, follows a switch too.
- Translation files load through the app's own i18next backend. The app passes `configureWidgetTranslations` from the host as `configureTranslationsOptions` to `manager.init`, which routes widget namespaces to the manifest's files and every other namespace to the app's `loadPath` ([`core/src/index.ts:534-551`](https://github.com/openremote/core/blob/752c4bded06e1e7fca5ae7232716c441028422e7/ui/component/core/src/index.ts#L534-L551)) (prototype).
- The registry's `load()` calls `i18next.loadNamespaces(id)`. That adds the namespace to the ones `changeLanguage` loads, so a switch loads the widget's file for the new language before `languageChanged` fires (prototype).
- A language the widget ships no file for falls back to `fallbackLng`, as the app's own namespaces do (prototype).

## IDs and tags

- Core widget types keep their current ids (`attributeinput`, `barchart`, `gateway`, `gauge`, `image`, `kpi`, `linechart`, `map`, `table`); these ids are reserved.
- Extension and project widget ids carry a prefix so they cannot collide with future core types, e.g. `<extension-name>.<widget>`.
- Element tags are global and use the same prefix, e.g. `my-project-my-widget`. The host refuses a manifest whose element another widget already defines.
- The id is also the widget's translation namespace, so it must not equal one of the app's namespaces, such as `or` or `app`.

## Setup in a custom project

A custom project can show widgets in its own app, write its own widgets, or both.

Layout:

```text
ui/
├── app/my-app/
│   ├── package.json       dependencies: @openremote/widget-host and the widget packages it shows
│   ├── rspack.config.js   WidgetHostPlugin with the list of widgets
│   └── src/index.ts       shared modules, widget list, translations
└── widgets/my-widget/     a widget package, see Widget package
```

### Showing widgets in an app

Add the widget packages as dependencies, core widgets included, and list them in `WidgetHostPlugin`. A workspace package is built from source; a package from npm is copied from its `build/dist/`.

<details>
<summary><code>rspack.config.js</code>, next to the app's usual <code>getAppConfig</code></summary>

```js
const util = require("@openremote/util");

module.exports = (env, argv) => {
  const config = util.getAppConfig(/* as today */);
  // The plugin needs the shared modules built, not left to lazy compilation
  config.lazyCompilation = false;
  config.plugins.push(
    new util.WidgetHostPlugin({
      widgets: ["@openremote/widget-kpi", "@openremote/widget-map", "@my-project/widget-my-widget"],
      context: __dirname,
    })
  );
  return config;
};
```

</details>

<details>
<summary><code>src/index.ts</code> of the app</summary>

```ts
import { configureWidgetTranslations, installSharedModules, widgetRegistry } from "@openremote/widget-host";

// At the top: it adds the import map, which must exist before the page loads any ES module
installSharedModules();
widgetRegistry.loadIndex("widgets/index.json");

// Where the app configures the manager
managerConfig.configureTranslationsOptions = configureWidgetTranslations;
```

</details>

<details>
<summary>Rendering a single widget</summary>

```ts
html`<or-widget-view type="my-project.my-widget" .widgetConfig=${config}></or-widget-view>`;
```

</details>

For a full dashboard, use the builder after calling `registerHostWidgetTypes()` from `@openremote/or-dashboard-builder`.

### Writing a widget

<details>
<summary><code>package.json</code>, shortened</summary>

```json
{
  "name": "@my-project/widget-my-widget",
  "exports": { "./widget.json": "./build/dist/widget.json", "./*": "./build/dist/*" },
  "files": ["build/dist/**"],
  "scripts": { "build": "rspack build" },
  "peerDependencies": {
    "@openremote/or-translate": "~1.28.0",
    "@openremote/widget-api": "~1.28.0",
    "lit": "^3.3.1"
  },
  "devDependencies": { "@openremote/util": "~1.28.0", "@openremote/widget-host": "~1.28.0", "@rspack/cli": "~2.1.10" }
}
```

</details>

<details>
<summary><code>rspack.config.js</code></summary>

```js
module.exports = require("@openremote/util").getWidgetConfig(__dirname);
```

</details>

<details>
<summary><code>widget.json</code></summary>

```json
{
  "id": "my-project.my-widget",
  "version": "1.0.0",
  "api": "^0.1.0",
  "module": "./index.js",
  "element": "my-project-my-widget",
  "settingsModule": "./settings.js",
  "settingsElement": "my-project-my-widget-settings",
  "displayName": "my-project.my-widget:displayName",
  "displayIcon": "hand-wave",
  "minColumnWidth": 1,
  "minColumnHeight": 1,
  "defaultConfig": { "name": "world" },
  "translations": { "en": "./locales/en.json" }
}
```

</details>

<details>
<summary><code>src/index.ts</code></summary>

```ts
import { html } from "lit";
import { customElement } from "lit/decorators.js";
import "@openremote/or-translate";
import { OrWidget, type WidgetConfig } from "@openremote/widget-api";

export interface MyWidgetConfig extends WidgetConfig {
  name: string;
}

@customElement("my-project-my-widget")
export class MyWidget extends OrWidget<MyWidgetConfig> {
  refreshContent() {
    this.requestUpdate();
  }

  protected render() {
    return html`<or-translate
      value="my-project.my-widget:greeting"
      .options=${{ name: this.widgetConfig.name }}
    ></or-translate>`;
  }
}
```

</details>

<details>
<summary><code>src/settings.ts</code></summary>

```ts
import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { WidgetSettings } from "@openremote/widget-api";
import type { MyWidgetConfig } from "./index";

@customElement("my-project-my-widget-settings")
export class MyWidgetSettings extends WidgetSettings<MyWidgetConfig> {
  protected render() {
    return html`<input
      .value=${this.widgetConfig.name}
      @input=${(e: InputEvent) => {
        this.widgetConfig = { ...this.widgetConfig, name: (e.target as HTMLInputElement).value };
        this.notifyConfigUpdate();
      }}
    />`;
  }
}
```

</details>

- `yarn build` writes `build/dist/`, which is what an npm package publishes.
- In a workspace, the app's build covers the widget, so it needs no separate build step (prototype).
- A widget for the manager's own Insights page, without rebuilding the manager app, needs the backend discovery in [Serving, discovery and enabling](#serving-discovery-and-enabling); the prototype has none yet.

## Serving, discovery and enabling

What [DESIGN.md](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md) requires:

- An extension is a versioned artifact discovered at startup, never installed, loaded or unloaded at runtime ([L25-L26](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L25-L26)).
- Widgets are a Visual extension type, planned for the "Future" phase that needs new Core APIs ([L67](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L67), [L99-L101](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L99-L101)).
- Resources stay under `org/openremote/extension/{name}` ([L111-L116](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L111-L116), [L269](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L269)).
- Activation is instance wide: implicit now, then `OR_ENABLED_EXTENSIONS`, then a UI toggle that needs a restart ([L239-L264](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L239-L264)).
- Official extensions are versioned in lockstep with Core, with no minimum Core version yet ([L277-L301](https://github.com/openremote/extensions/blob/6049df7a67bb29f4f9ff39b10a50d7bebff179b3/DESIGN.md#L277-L301)).

What follows from that:

- Widgets are added at build time. An app or a custom project lists widget packages, from its workspace or from npm, and its build emits them with the app. Core widget types ship like the other core UI files.
- A custom project can also package its widgets into its manager JAR under `org/openremote/extension/{name}/widgets/{widget}/`, so they follow the project's extension activation. Whether openremote/extensions publishes JARs with widgets is [open question 2](#open-questions).
- At startup the manager collects the widgets of the active extensions and validates them: unique ids and tags, an `api` range that Core's widget API version satisfies, paths inside the widget's folder. It then serves them in every mode; classpath files are only served in dev mode today ([`ManagerWebService.java:124-128`](https://github.com/openremote/core/blob/752c4bded06e1e7fca5ae7232716c441028422e7/manager/src/main/java/org/openremote/manager/web/ManagerWebService.java#L124-L128)).
- Because the set only changes on restart, the widget list can be a static, cacheable file; see [open question 3](#open-questions).
- Stand-in in the prototype: the `widgets/index.json` the app build writes (see [Architecture](#architecture)). A change in a widget's sources makes the app's dev server rebuild it and reload.
- Enabling is per instance: a widget in the app build is always there, and a widget in a JAR follows extension activation. Hiding widget types per realm would come on top through the realm config, like the `headers` list ([`ManagerAppRealmConfig.java:28`](https://github.com/openremote/core/blob/752c4bded06e1e7fca5ae7232716c441028422e7/model/src/main/java/org/openremote/model/manager/ManagerAppRealmConfig.java#L28)), and only affects the widget browser.

## Failure states

| Case                                                                       | Detected         | Proposal for what users see                                                                           |
| -------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| Dashboard uses a type that is not installed or whose extension is disabled | render           | Placeholder in the widget's cell naming the type; it can be moved or deleted; saving keeps its config |
| Manifest invalid                                                           | startup, host    | Left out of the list and logged; dashboards using it as in the row above                              |
| Needs a different widget API version                                       | startup, host    | Placeholder saying the widget needs an update                                                         |
| Module fails to load (404, syntax error, a shim lacks an export)           | render           | Placeholder with a retry                                                                              |
| Module loads but does not define its element                               | render           | As the row above, and logged                                                                          |
| Widget throws while rendering                                              | runtime          | `OrWidget` catches errors in its update and shows an error state; Lit has no error boundary           |
| Stored config does not match the widget                                    | render, settings | The widget shows its own error; with `configSchema` the host can say the config is invalid            |
| Settings module fails to load                                              | settings         | Placeholder in the settings panel                                                                     |
| Translations missing                                                       | load             | Keys shown, logged                                                                                    |
| Type hidden in the realm but used on a dashboard                           | render           | Still rendered; only hidden from the widget browser                                                   |
| Slow load                                                                  | render           | Loading indicator, as today                                                                           |

- The prototype's `<or-widget-view>` renders a `part="placeholder"` with the state code until the design below exists.

## Design

Needs a Figma design before v1; there is none yet:

- A placeholder in the widget's cell for each state that replaces a widget: not installed or disabled (naming the type, with move and delete still possible), needs an update, failed to load (with a retry), and error while rendering.
- An invalid config state, shown in the cell and in the settings panel.
- The settings panel when a widget's settings fail to load.
- How these look in the smallest cell (1 by 1) and outside the builder, where `<or-widget-view>` is rendered on its own.

No design needed: the loading indicator (as today), missing translations and invalid manifests (logged), and widget types hidden in a realm (rendered as usual).

## Security

- A widget is an ES module from the manager's own origin, so it runs with the app's full rights. It can read the user's token, call any REST endpoint as the user, use the websocket and send data anywhere with `fetch`, image URLs or a navigation. Browsers offer no way to confine code within a page: ShadowRealm has not shipped, and SES compartments cannot control DOM access.
- So v1 treats widget code as installed code, trusted like a Java extension that runs inside the manager. That trust holds only if:
  - Widgets are installed only at deployment, per DESIGN.md: no upload endpoint, no code URL taken from configs or realm settings, and paths stay inside the widget's folder (the prototype checks paths and origin).
  - Widget configs are user data: anyone with `write:insights` writes them. Widgets render them through Lit bindings, never with `unsafeHTML` or `innerHTML`, and allow only `http` and `https` in URL fields.
  - Nothing at runtime stops widget code from breaking that rule, so it is enforced around the code: lint with `no-restricted-imports` on `lit/directives/unsafe-*` and `no-restricted-properties` on `innerHTML`, `outerHTML` and `insertAdjacentHTML`, shared as a config for custom projects; review; and the CSP in the next point, under which injected `<script>` elements and inline handlers do not run. Trusted Types (`require-trusted-types-for 'script'`) could reject HTML strings at runtime later; how Lit's own policy treats `unsafeHTML` needs a test first.
  - Manifest strings are rendered as text.
  - Core and extension widgets go through code review. Published widget packages carry npm provenance. Custom project widgets are the project's responsibility.
- Hardening, as a separate issue: a Content-Security-Policy for the app pages with `script-src 'self'` and a hash for the inline import map. The prototype writes the map at runtime with absolute URLs, so a fixed hash needs relative URLs there, or the page gets a nonce. The CSP blocks injected and remote scripts. `connect-src` cannot be strict because maps and the image widget load external URLs, so it does not stop an installed widget from sending data out.
- Untrusted widgets would need a sandboxed iframe per widget: no `allow-same-origin`, `default-src 'none'`, and data only through `postMessage` calls in which the host decides which attributes a widget can read or write.
  - Cost: one browsing context and one copy of Lit and the components per widget, components such as `or-chart` loaded inside every frame, theming through CSS variables only, and dialogs, sizing and keyboard focus confined to the frame.
  - Data can still leave through WebRTC, which CSP does not cover.
  - External services already embed iframes ([developer guide](https://github.com/openremote/documentation/blob/6d9b3a2418a8ba7787b989288892fe7f102e39d0/docs/developer-guide/090-external-services.md)).
- Proposal: trusted-code model plus hardening for v1, with an iframe widget kind (`"isolation": "iframe"`) as a later issue if third-party widgets without review ever come up.

## Sharing, versioning and migration

### Shared modules

- A widget imports shared modules by bare specifier. The app's import map points each one at a shim, which hands out the app's own instance through `globalThis.__orWidgetHost` (prototype).
- The list is hardcoded in `ui/component/widget-host/src/shared-modules.ts`, one lazy import per module, so a shared module loads the first time a widget imports it. A widget's build leaves exactly these imports external and bundles the rest (prototype).
- Sharing is required for:
  - `@openremote/core`: a second copy is a `manager` that was never initialized, without token, realm or config.
  - `@openremote/rest`: its client gets the base URL and token from `manager.init`.
  - `@openremote/or-translate`: it holds the app's i18next instance.
  - Any package that defines custom elements, such as `or-map` or `or-chart`: a second copy defines the element again, which throws.
- `lit`, `@openremote/model` and `@openremote/widget-api` are shared to save size only.
- Each entry makes that package's exports and elements part of the widget API. Adding an entry is cheap; removing one is a breaking change.

### Versioning

- The widget API has its own semver, `WIDGET_API_VERSION` in `@openremote/widget-api`, separate from the package version. A manifest's `api` is a range of that version. A host supports one major, and a manifest whose range its version does not satisfy gets the "needs an update" state (prototype).
- The shared packages, `widget-api` included, are released in lockstep with Core. A widget declares them as `peerDependencies` on the Core minor (`~1.28.0`) and is rebuilt with each Core upgrade, like custom projects today. Proposed: the manifest carries those ranges and the host checks them.
- Breaking changes get the `Breaking Change` label, a note in the release notes and a migration section in the docs. Renamed or removed API keeps working with a warning for one release ([`ui/AGENTS.md:59`](https://github.com/openremote/core/blob/752c4bded06e1e7fca5ae7232716c441028422e7/ui/AGENTS.md#L59)).

### Config changes

- Proposed: the manifest gets `configVersion`, and the module may export `migrateConfig(config, fromVersion)`. The host migrates a copy before the widget sees it, and the editor saves the new shape on the next save, so stored dashboards need no database migration.
- A stored config newer than the installed widget gets the "needs an update" state.
- `attributeRefs` keeps its meaning, because restricted-user filtering reads it on the server ([`DashboardStorageService.java:267-276`](https://github.com/openremote/core/blob/752c4bded06e1e7fca5ae7232716c441028422e7/manager/src/main/java/org/openremote/manager/dashboard/DashboardStorageService.java#L267-L276)).
- A change that cannot be migrated gets a new widget id; the old one stays as deprecated.

### Moving the core widgets

- Each widget moves from `or-dashboard-builder/src/widgets` to `ui/widgets/<id>` and keeps its id, so stored dashboards keep working unchanged.
- `widgetTypes`, `registerWidgetTypes()` and the builder's `OrWidget`, which takes the config in its constructor, keep working for one release with a deprecation warning. The registry can wrap widget types a project still adds with `widgetTypes.set()`.

## Open questions

Decisions the team makes before or during the first implementation issue.

1. Which packages are on the shared list. Each one becomes widget API, so for example renaming a property of `or-map` breaks published widgets. Proposed: the required ones above plus the element packages core widgets use (`or-chart`, `or-map`, `or-attribute-card`, ...), all in lockstep with Core.
2. Delivery: build time only, from workspace or npm packages; also inside a custom project's JAR; and whether openremote/extensions publishes widgets at all.
3. Discovery: a static `widgets/index.json` written at startup, or a REST endpoint. Either must answer anonymous requests for `PUBLIC` dashboards.
4. Per-realm visibility of widget types: v1 or later.
5. Names: `@openremote/widget-api`, `@openremote/widget-host`, `<or-widget-view>`, and the id prefix for project and extension widgets.
6. The trusted-code model for v1, and whether isolated iframe widgets are ever wanted; see [Security](#security).
7. Runtime loading at all. If widgets are only added at build time, the app can compile them as lazy chunks: no shims, import map or `widgets/index.json`, and still one chunk per widget. The cost is that no widget can be added without rebuilding the app.
