# KPI widget

Shows the current value of an attribute with its change over a period.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                   | Meaning                                                   |
| ----------------------- | --------------------------------------------------------- |
| `attributeRefs`         | The attribute, as `{ id, name }`                          |
| `period`                | `year`, `month`, `week`, `day` or `hour`                  |
| `deltaFormat`           | Shows the change as an `absolute` value or a `percentage` |
| `decimals`              | Decimals of the values shown                              |
| `showTimestampControls` | Lets users change the period in the widget                |

## Development

The Manager and Insights apps build this widget into their `widgets/kpi/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
