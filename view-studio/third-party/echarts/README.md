# Apache ECharts 5.5.0: licence files

The built-in widget `echarts-chart` imports the package `echarts` through the realm's import map. View Studio does not
contain [Apache ECharts](https://echarts.apache.org/): the operator downloads `echarts.esm.min.js` (the unmodified
ESM build, `dist/echarts.esm.min.js` of the npm package `echarts@5.5.0`) and uploads it in the Library Manager
(`docs/install.md`, "Upload ECharts"). ECharts is licensed under the Apache License 2.0.

The files in this folder are copied unchanged from that npm package. They are here for anyone who redistributes the
library together with View Studio, for example inside an exported bundle (`docs/packaging.md`), which then contains
`libraries/<id>/echarts.esm.min.js`:

| File | Content |
|---|---|
| `LICENSE` | Apache License 2.0, with the list of ECharts subcomponents under other licences |
| `NOTICE` | the ECharts NOTICE file |
| `licenses/LICENSE-d3` | BSD 3-Clause licence of the d3.js parts named in `LICENSE` |
| `licenses/LICENSE-zrender` | BSD 3-Clause licence of ZRender 5.5.0 |

The build also contains [ZRender](https://github.com/ecomfe/zrender) 5.5.0, the rendering library of ECharts, which is
licensed under the BSD 3-Clause licence, and `tslib` (0BSD; its notice is kept at the top of the bundled file).

ZRender's licence is kept in `licenses/LICENSE-zrender`, copied unchanged from the `LICENSE` file of the ZRender
repository at tag `5.5.0`.
