# Line chart widget

Charts the history of attributes as lines over a time window.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                   | Meaning                                                                      |
| ----------------------- | ---------------------------------------------------------------------------- |
| `attributeRefs`         | The attributes to chart                                                      |
| `attributeColors`       | Color per attribute, as `[attributeRef, color]`                              |
| `attributeConfig`       | Attributes per option: right axis, smooth, stepped, area, faint and extended |
| `datapointQuery`        | The query the chart starts from                                              |
| `chartOptions`          | Axis ranges of the left and right axis                                       |
| `showTimestampControls` | Lets users change the time window in the widget                              |
| `defaultTimePresetKey`  | The time window shown first                                                  |
| `showLegend`            | Shows the legend                                                             |
| `showZoomBar`           | Shows a bar to zoom into the time window                                     |
| `stacked`               | Stacks the lines                                                             |

## Development

The Manager and Insights apps build this widget into their `widgets/linechart/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
