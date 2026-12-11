# Image widget

Shows an image with the current values of attributes placed on it as markers, e.g. on a floor plan.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field           | Meaning                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `imagePath`     | The image: an `http(s)`, `data` or relative URL                                                              |
| `attributeRefs` | The attributes to show                                                                                       |
| `markers`       | Position of each attribute, as `{ attributeRef, coordinates }` with coordinates in percent from the top left |

## Development

The Manager and Insights apps build this widget into their `widgets/image/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
