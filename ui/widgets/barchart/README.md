# Bar chart widget

Charts the history of attributes as bars, one bar per interval and aggregation method.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                                          | Meaning                                                                                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `attributeRefs`                                | The attributes to chart                                                                                                     |
| `attributeColors`                              | Color per attribute, as `[attributeRef, color]`                                                                             |
| `attributeSettings`                            | Attributes per option: right axis, faint, and the aggregation methods (min, max, avg, difference, median, mode, sum, count) |
| `datapointQuery`                               | The interval query the chart starts from                                                                                    |
| `chartOptions`                                 | Axis ranges of the left (`y`) and right (`y1`) axis                                                                         |
| `showTimestampControls`                        | Lets users change the time window in the widget                                                                             |
| `defaultTimePrefixKey`, `defaultTimeWindowKey` | The time window shown first, e.g. `this` and `Day`                                                                          |
| `defaultInterval`                              | Time per bar; `auto` picks one that suits the time window                                                                   |
| `showLegend`                                   | Shows the legend                                                                                                            |
| `stacked`                                      | Stacks the bars of an interval                                                                                              |
| `decimals`                                     | Decimals of the values shown                                                                                                |

## Development

The Manager and Insights apps build this widget into their `widgets/barchart/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
