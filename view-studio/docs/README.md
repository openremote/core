# View Studio documentation

Start with the [project README](../README.md) for an overview. Then:

| Document | For | Content |
|---|---|---|
| [install.md](install.md) | operators | Installing on an OpenRemote 1.36.0 Docker deployment, upgrading, uninstalling, running the tests |
| [architecture.md](architecture.md) | everyone | Components, data model, REST overview, roles and realms, security, runtime model, Manager integration, measured behaviour, limitations |
| [widgets.md](widgets.md) | widget authors | The widget module and manifest, the `ctx` object, lifecycle, theming, localization, libraries, a worked example (`examples/hello-widget`), the built-in widgets |
| [views.md](views.md) | view authors | The view document, areas and bindings, type conversion, data sources, events, parameters, layout rules, validator rules, run page addresses |
| [navigation.md](navigation.md) | view authors | Layouts and the view slot, menus and role filtering, the `NAVIGATE` data source, `Location` values |
| [presentation.md](presentation.md) | view authors | Localization layers and lookup, themes and the token catalogue, state definitions and their evaluation |
| [packaging.md](packaging.md) | view authors, operators | Dependencies, where used, delete protection, the bundle format, export and import |
| [api.md](api.md) | integrators | The REST API: conventions, errors, limits, and every endpoint |

Screenshots are referenced from the folder `img/` next to this file.

Terms used throughout:

- **View**: a page document made of widgets, data sources, bindings and event links. Its type is `PAGE`, `LAYOUT`
  or `DIALOG`.
- **Layout**: a view of type `LAYOUT` that frames pages (header, menu) and shows one page at a time in its view slot.
- **Widget**: an ES module with a manifest, mounted into its own shadow root.
- **Widget Studio**: the in-browser editor for widgets. **Library Manager**: its page for uploaded libraries.
- **View Builder**: the in-browser editor for views.
- **`DATATABLE`**: the value type for table data (an array of row objects).
- **Realm**: an OpenRemote realm. Every View Studio object belongs to exactly one.
