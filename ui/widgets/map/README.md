# Map widget

Shows assets of one type on a map, with markers colored by the value of one of their attributes.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                        | Meaning                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `assetType`, `attributeName` | The asset type and the attribute that colors the markers                     |
| `allOfType`, `assetIds`      | Shows all assets of the type, or only the listed ones                        |
| `valueType`                  | Value type of the attribute, set when it is picked                           |
| `thresholds`, `min`, `max`   | For numbers: color from each value up, as `[value, color]`, within the range |
| `boolColors`                 | For booleans: color of `true` and `false`                                    |
| `textColors`                 | For text: color per value, as `[text, color]`                                |
| `center`, `zoom`             | The view the map opens with; empty for the realm's default                   |
| `showLabels`, `showUnits`    | Shows the value, and its unit, next to each marker                           |
| `showGeoJson`                | Shows the GeoJSON of the map settings                                        |

## Development

The Manager and Insights apps build this widget into their `widgets/map/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.
- `yarn test` runs the component tests in `test/`.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
