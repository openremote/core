# Table widget

Lists assets of one type in a table, with a column per chosen attribute.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                   | Meaning                                               |
| ----------------------- | ----------------------------------------------------- |
| `assetType`             | The asset type                                        |
| `allOfType`, `assetIds` | Lists all assets of the type, or only the listed ones |
| `attributeNames`        | The attribute columns                                 |
| `tableSize`             | Rows per page                                         |
| `tableOptions`          | Page sizes users can pick from                        |

## Development

The Manager and Insights apps build this widget into their `widgets/table/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
