# Example widget: status pill

A small but complete custom widget, written to the same contract as the built-in widgets. It is the worked example of
[docs/widgets.md](../../docs/widgets.md#a-worked-example-the-status-pill), which walks through the code.

`status-pill` shows a label and a value in a pill. A state definition colours it, and the label of the matching rule
is written to the output `StateLabel`. A click emits `Clicked {value, stateLabel}`; the service
`Highlight {durationMs?}` makes the pill stand out for a moment (1.5 s by default).

| File | Content |
|---|---|
| `manifest.json` | the manifest: properties `Label` (localizable), `Value`, `Unit`, `State` (a state definition), `StateLabel` (output), event `Clicked`, service `Highlight`, `localizationKeys` |
| `widget.js` | the module, with the manifest block the Widget Studio generates |
| `widget.css` | the styles; every colour is a theme token with a fallback |
| `test/widget.test.mjs` | mount, update, state, output, event, service and clean-up under Node, without a browser |

## Try it

1. In the Manager open **Widgets**, create a widget named `status-pill` (role `write:admin`).
2. Paste `manifest.json` into the **Manifest** tab, `widget.js` into the **Code** tab and `widget.css` into the
   **CSS** tab, and save. The code already contains the generated manifest block, so saving changes nothing in it.
3. Try it in the preview: set `Value` to `7`, and `State` to a state definition of the realm. With a definition
   such as `pressure-levels` of [docs/presentation.md](../../docs/presentation.md#state-definitions) the pill turns
   to the warning colours and `StateLabel` reads its label.
4. Publish it. It then appears in the View Builder's palette under **Display**.

Optional texts for the realm (**Views > Localization**): `statusPill.noValue`, shown when there is no value
(English fallback "No value").

## Test

```sh
node --test view-studio/examples/hello-widget/test/widget.test.mjs
```

Node 20 or later, no packages. The test uses the fake DOM of the built-in widgets' smoke test
(`backend/src/test/js/fake_dom.mjs`); `backend/build.sh` runs it as well. After a change to `manifest.json`,
regenerate the block in `widget.js` with

```sh
node view-studio/backend/src/test/js/manifest_block.mjs --write view-studio/examples/hello-widget
```

## Licence

Part of View Studio, AGPL-3.0-or-later (see [LICENSE](../../LICENSE)). The files carry the short SPDX header of the
built-in widgets.
