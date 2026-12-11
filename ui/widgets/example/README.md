# Example widget

Greets a configured name. A starting point for a project's own widget.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field  | Meaning           |
| ------ | ----------------- |
| `name` | The name to greet |

## Development

The apps don't build this widget; it loads from the deployment. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.
- `yarn deploy` builds into the deployment's widget folder instead.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.

## Use as a template

1. Copy this package and give `widget.json` a unique `id` with a project prefix, e.g. `my-project.my-widget`. The id is also the translation namespace.
2. Name the elements in `widget.json` after the id, e.g. `my-project-my-widget` and `my-project-my-widget-settings`.
3. Run `yarn deploy`, with the output path pointing at the project's deployment, e.g. `--env outputPath=../../deployment/manager/app/widgets/my-project.my-widget`.

The manager lists the widgets in the deployment's `manager/app/widgets/` folder at startup, at `GET /api/{realm}/widget`, so a new widget folder needs a manager restart; the apps load the listed widgets without a rebuild. A realm shows only the widget ids in `realms.<realm>.widgets` of `manager_config.json`, falling back to `realms.default.widgets` and then to all widgets.
