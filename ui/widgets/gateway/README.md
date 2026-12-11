# Gateway widget

Opens a tunnel through a gateway to a web interface or TCP port behind it, and shows how to reach it.

## Config

The widget settings store this config in the dashboard. `widget.json` holds the defaults for a new widget.

| Field                  | Meaning                              |
| ---------------------- | ------------------------------------ |
| `gatewayId`            | The gateway asset to tunnel through  |
| `type`                 | `HTTPS`, `HTTP` or `TCP`             |
| `target`, `targetPort` | The host and port behind the gateway |

## Development

The Manager and Insights apps build this widget into their `widgets/gateway/` folder. On its own:

- `yarn build` builds `build/dist`: `widget.json`, the modules and `locales/`, ready to serve from one folder.
- `yarn watch` rebuilds on changes.

Stored dashboards keep their config, so add fields with a default in `widget.json`, and don't rename or remove fields.
