# Attribute input widget

Shows one attribute as an input, so users can read and change its value from a dashboard.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field            | Meaning                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `attributeRefs`  | The attribute, as `{ id, name }`                                                         |
| `readonly`       | Shows the value without letting users change it; read-only attributes are never editable |
| `showHelperText` | Shows the helper text of the input                                                       |

## Development

The Manager and Insights apps build this widget into their `widgets/attributeinput/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
