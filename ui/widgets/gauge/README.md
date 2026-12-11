# Gauge widget

Shows the current value of a number attribute on a gauge, colored by thresholds.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field           | Meaning                                            |
| --------------- | -------------------------------------------------- |
| `attributeRefs` | The attribute, as `{ id, name }`                   |
| `min`, `max`    | The range of the gauge                             |
| `decimals`      | Decimals of the value shown                        |
| `thresholds`    | Color from each value up, as `[value, color]`      |
| `valueType`     | Value type of the attribute, set when it is picked |

## Development

The Manager and Insights apps build this widget into their `widgets/gauge/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.
- `yarn test` runs the component tests in `test/`.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
