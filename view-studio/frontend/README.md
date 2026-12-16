# View Studio frontend

Widget Studio (an in-browser widget IDE), Library Manager, the view list, the View Runtime, a stand-alone shell and
the Manager shell stub for the View Studio extension of OpenRemote. The code comments refer to the documentation in
[`../docs/`](../docs/README.md) by path and heading, for example `docs/views.md, "Data sources"` (paths relative to
`view-studio/`).

## Develop, test, build

```sh
npm install
npm run dev        # Vite dev server, http://localhost:5173/
npm test           # vitest (happy-dom), test/**/*.test.ts
npm run typecheck  # tsc strict, sources + tests + vite.config.ts
npm run build      # dist/
```

The studio uses the page origin for the API and for Keycloak (`/api/...`, `/auth/...`). For development against a
server, set `VS_DEV_TARGET=https://host npm run dev`: Vite proxies `/api` and `/auth` (self-signed certificates are
accepted). The sign-in redirect only works if the Keycloak client `openremote` allows
`http://localhost:5173/*` as a redirect URI; otherwise build and deploy instead (below).

## Deploy layout

[`../deploy/deploy-frontend.sh`](../deploy/deploy-frontend.sh) builds, copies `dist/` plus `manager-boot.js` (with the
build id written in) to `/deployment/manager/app/view-studio/` and points the Manager `index.html` at the new build
(`patch-manager-index.sh <build id>`). The Manager serves the folder at `https://host/view-studio/`
(`?realm=<realm>` selects the realm, default `master`) without cache headers, so every stable file name is loaded
with `?v=<build id>` (docs/architecture.md, "Manager integration").

| File | Purpose |
|---|---|
| `index.html` | stand-alone shell (`#/views`, `#/views/<id>/run`, `#/run/<name>`, `#/widgets`, `#/widgets/<id>`, `#/widgets/libraries`); references hashed assets only |
| `view-studio.js` | stable name, loaded as `view-studio.js?v=<id>`: defines the custom elements of the pages and the runtime, exports `createSession`, `mountPage`, `mountManagerPage`, `showStatus`, `OrViewRuntime`, `ViewInstance`, `loadBuilder`, `loadWidgetStudio` |
| `manager-shell.js` | stable name, loaded as `manager-shell.js?v=<id>` by `manager-boot.js`: `mountStudioPage(kind, host, {realm})` |
| `manager-boot.js` | added by `deploy-frontend.sh` (source [`../deploy/`](../deploy/)), loaded by the Manager `index.html` as `manager-boot.js?v=<id>` |
| `sandbox.html` | preview frame document, loaded as `sandbox.html?v=<id>`; frame runtime inlined, own CSP |
| `silent-callback.html` | target of the silent sign-in frame (`prompt=none`), `redirect_uri` `silent-callback.html?v=<id>` |
| `build-id.txt` | the build id (hash of the sources, `VS_BUILD_ID` overrides), read by the deploy scripts |
| `assets/` | hashed chunks: the View Builder and the Widget Studio, each loaded on first use (`src/lazy.ts`); Monaco (loaded only by the code editor) and its four workers (editor, json, css, ts), the codicon font |

Monaco (about 4.4 MB, 1.2 MB gzip, plus the workers) loads only when an editor opens. Everything is bundled
locally; nothing comes from a CDN.

## Architecture

```
src/
  core/        no UI: session (PKCE, tokens in memory), api (every request), loader (import rewriting, library
               cache), widget-host (lifecycle), manifest helpers, marker block writer, upload checks, form model,
               base-types (conversion matrix)
  runtime/     View Runtime: view-instance (load, update, diagnostics, destroy), store, bindings, data-sources,
               event-socket (one shared connection per page), widget-tree, layout, backend, <or-view-runtime>
  builder/     View Builder: model/ (document, history, validator; pure), geometry (hit testing, insert
               positions), bind (drag to bind candidates), <or-view-builder> with panels and dialogs
  sandbox/     protocol (validated messages), preview-controller (parent side, watchdog), frame (runtime inside
               sandbox.html), loop-guard
  editor/      Monaco set-up (local workers, manifest JSON schema, widget typings), <vs-code-editor>
  pages/       <or-widgets-page> = <vs-widget-studio> + <vs-library-manager>, <or-views-page>, test console,
               templates, library context (import map + cached sources)
  ui/          styles (OpenRemote colours --or-app-color1..6 with fallbacks), icons (@mdi/js), split pane,
               status page, i18n (one English table)
  shell/       standalone.ts (index.html), manager-shell.ts
```

* **Session**: Authorization Code with PKCE (S256), public client `openremote`, `response_mode=query`. The
  verifier and state live in `sessionStorage` only between redirect and callback; tokens live in memory only.
  Each request gets a token valid for at least 20 s (single-flight refresh, then silent login, then redirect).
  `/info` decides permissions (`can.*`) and limits.
* **Preview**: `<iframe sandbox="allow-scripts" src="sandbox.html">`, so the frame has an opaque origin. The page
  fetches library sources with the token (cache keyed by URL, revalidated with ETag after a library change) and
  sends the texts with the `load` message. The frame rewrites bare imports to blob URLs and imports the widget.
  It never sees a token. The frame answers pings; after 3 s without an answer the frame is replaced
  ("Preview stopped"). The page itself never executes draft code.
* **Manifest**: the Manifest tab is the only source. On save and publish the IDE writes
  `export const manifest = {...};` between `// @view-studio:manifest:begin` and `…:end` into widget.js
  (docs/widgets.md, "The generated manifest block"; the built-in widgets ship the same block). Tab and block use one canonical formatter
  (`canonicalManifest` / `manifestJson`): fixed member order, properties in the order of the tab text, after a
  reload from the server in the order of the block in widget.js (the server's `jsonb` keeps no order), else
  alphabetical. Code outside the markers is never changed. If widget.js exports `manifest` by hand, the IDE writes
  nothing and offers "Let the IDE manage the manifest export" (explicit action).
* **Routes**: stand-alone shell and Manager both use `#/views`, `#/views/<id>/edit`, `#/views/<id>/run?<parameters>`, `#/widgets`,
  `#/widgets/<id>`, `#/widgets/libraries` (docs/architecture.md, "Web app"); the stand-alone shell also shows
  `#/run/<name>?<parameters>` full screen. Inside the Manager both pages keep the hash themselves (hash mode).
* **Runtime**: `ViewInstance.load(...)` loads a view document, the published widget modules (through the same
  loader, in the page) and runs bindings, event links and data sources (docs/architecture.md, "Runtime model"). Everything belongs to
  the instance; `destroy()` releases it and `diagnostics()` shows what is left (the unit tests assert zero timers,
  listeners and subscriptions after destroy). Live values come from one shared event socket per page.
* **Builder**: `<or-view-builder>` edits a `ViewDocument` (every edit one command, one undo entry) and hands each
  new content to a `ViewInstance` in builder mode (`update()` remounts only what changed). The overlay above the
  canvas draws selection, handles and drop indicators from the node rectangles (one animation frame per change,
  `ResizeObserver` on the nodes) and takes all pointer events; the stage is `inert` unless "Interact" is on. Data
  sources run only on "Test" (once, with the user's session) or with "Live data".

## Security notes

* Tokens are kept in memory only. They are sent only to the page origin: `ApiClient.toUrl` refuses other
  origins. Every network request goes through `src/core/api.ts`, including the Keycloak token calls and library
  uploads (XHR for progress). The preview frame and the silent-callback page never receive a token.
* No `innerHTML` with dynamic content: all UI goes through Lit templates. No `eval` or `new Function` anywhere.
  Draft widget code runs only inside the sandbox frame. Published widget code runs in the page when a view is
  shown (View Runtime), as a module imported from a blob URL, in its own shadow root; publishing needs
  `write:insights`, so only trusted authors put code there (docs/architecture.md).
* The event socket URL carries the token (the platform expects it there); the runtime never logs the URL.
* `sandbox.html` CSP: `default-src 'none'; script-src 'self' blob: 'unsafe-inline'; style-src 'unsafe-inline' blob:;
  img-src data: blob:; font-src data: blob:`. Without `connect-src`, preview code cannot call the network.
  `'unsafe-inline'` is needed for the inlined frame runtime. Module scripts from the server's path would need
  CORS from an opaque origin, so the runtime is inlined instead.
* Messages are validated on both sides (`src/sandbox/protocol.ts`), and the parent checks `event.source`. The
  frame posts to `'*'` because the parent origin is not knowable from an opaque origin; it sends nothing secret.
* Widget CSS is adopted into the widget's own shadow root and cannot style the page.
* Endless loops:
  * The watchdog replaces a frame that stops answering.
  * Whether a blocked sandboxed frame blocks the page depends on the browser's process model (site isolation).
    So the frame also instruments `while` and classic `for` loops in widget code with a guard that throws after
    1.5 s without an event-loop turn.
  * Limits: lexical, so a method named `for`/`while` would confuse it; library code is not instrumented;
    `for ... of` / `for ... in` and loops inside native functions are not covered; recursion is not covered (it ends
    with a stack overflow, which is reported as an error, not a hang).

## Browser checklist: the preview watchdog

The unit test `watchdog: ...` in `test/sandbox.test.ts` covers the timing with fake timers. In a browser the loop
guard usually stops a `while (true) {}` first, so the watchdog needs code the guard does not see. Paste into
widget.js of a scratch widget (the preview runs it at once; nothing is saved):

1. Silent frame, page not blocked (verifies the watchdog itself). Expected about 4 s after the paste (the last
   `pong` plus more than 3 s, checked once a second): "Preview stopped: the widget did not respond" with "Restart
   preview". Every new frame runs the snippet again and goes silent again; remove it to get the preview back.
   Not yet verified in a browser.

   ```js
   // The frame runtime answers `ping` only if `event.source` is its parent window. Reading `source` as null for
   // every message in this frame makes it ignore all of the parent's messages: no more `pong`.
   Object.defineProperty(MessageEvent.prototype, 'source', { get: () => null });
   export default class Silent { mount(root) { root.textContent = 'silent'; } }
   ```

   Why this works, from the code: the frame's only `message` listener (`src/sandbox/frame.ts`) reads `event.source`
   of every message and drops it unless it is `window.parent`; the parent pings through `postMessage`, and only a
   `pong` moves the watchdog's timestamp (`src/sandbox/preview-controller.ts`). `source` is an accessor of
   `MessageEvent.prototype` (Web IDL attributes are configurable), and the override only affects the frame's own
   realm, not the page. The unit test `answers ping only for messages whose source is the parent window`
   (`test/sandbox-frame.test.ts`) checks the frame side; the prototype override itself needs a browser.

   An earlier version of this snippet added a capturing `message` listener that called
   `stopImmediatePropagation()`. It did not stop the frame in desktop Chrome (the preview kept running for more than
   13 s, 2026-12-15): the frame runtime registers its own listener on `window` at start, before any widget code, so
   it comes first in registration order, and nothing in our code puts a later listener ahead of it. The snippet
   relied on capturing listeners at the target running before non-capturing ones; Chrome evidently does not do that
   for a `message` event dispatched directly to a window (the exact Chromium reason was not looked into).

2. A real busy loop the guard cannot catch (`for ... of` over an endless iterator, no `while`/classic `for`).
   Verified in desktop Chrome on 2026-12-15:

   ```js
   export default class Busy {
     mount(root) {
       root.textContent = 'busy';
       const endless = { [Symbol.iterator]: () => ({ next: () => ({ done: false, value: 0 }) }) };
       for (const _ of endless) { /* never ends */ }
     }
   }
   ```

   Seen in desktop Chrome on 2026-12-15: the preview showed "Preview stopped: the widget did not respond", the page
   stayed responsive, and after the code was fixed the preview mounted again. Expected in desktop Chrome 127 or
   later: the Manager page stays responsive (scroll, menus, other tabs), and after 3 to 4 s the preview shows
   "Preview stopped". If instead the whole tab freezes, the frame shares the page's process; close the tab (a frozen
   page cannot run the watchdog).

   What is known: the Chromium document "Process Model and Site Isolation"
   (https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md) says that since
   127.0.6483.0 desktop Chromium moves sandboxed documents with an opaque origin (our `sandbox="allow-scripts"`
   frame, even when it is same-site with the page) into a separate process from their parent; on Android only when
   the parent uses partial Site Isolation. A separate process means a busy frame cannot block the page's main thread,
   so the watchdog can run. Before 127, and wherever the frame shares the parent's process, the frame and the page
   share one main thread: a busy frame freezes the page, and only the loop guard helps. Not verified: Firefox and
   Safari (no claim is made for them), and whether the process limit of a heavily loaded machine puts the frame back
   into a shared process. The Chrome version of the 2026-12-15 check was not recorded.

## Browser checklist: the View Runtime

Not verified in a browser yet (the tests use happy-dom, a fake fetch and a fake WebSocket). Suggested order:

1. After the backend update, `POST /builtins/sync` (or open the Widgets page) installs the built-ins, including
   `absolute-container`.
2. Create a small view (with the builder, see below, or by API): root `flex-container`, a `data-table` bound to an
   `ASSET_QUERY` source (`AutoLoad`), a `value-display` bound to `ASSET_ATTRIBUTES` (`LiveWebSocket`,
   `values.<attribute>`), an event link `RowSelected` to `Execute`. Open `#/views/<id>/run?debug=1` in the
   Manager and in the stand-alone shell; `#/run/<name>` in the stand-alone shell is full screen.
3. Select a row: in the network tab one `GET /asset/<id>`, one WebSocket to `/websocket/events` with
   `SUBSCRIBE:{"eventType":"attribute",...}` answered by `SUBSCRIBED:`. Change the attribute in the Manager: the
   value updates. Select another row: no new socket, values switch.
4. Debug panel: widgets, sources, live subscriptions, flushes; no conversion failures.
5. Navigate away (Manager menu): the socket closes, `diagnostics()` of the old instance (keep a reference from
   `vs-view-loaded`) shows zero timers and listeners.
6. Hidden tab for more than 5 minutes: the socket closes; on return it reconnects and the values reload.
7. `text-input` plus `button` with `ATTRIBUTE_WRITE`: one `PUT`, the new value arrives by the socket.
8. Widget code imported from a blob URL inside the Manager page (no CSP blocks it), the widths of widgets inside a
   flex column, and an `absolute-container` with children placed by `Left` / `Top`.

## Browser checklist: the View Builder

Not verified in a browser yet (the component tests use happy-dom with a fake layout: every node a stacked box).
Worth checking first: drop indicators and the overlay alignment while scrolling and at zoom levels other than
100 %, pointer capture when the pointer leaves the window during a drag, the `inert` stage (no focus or clicks
reach widgets), grid cell detection against real `grid-template-*` tracks, the resize handles of widgets inside
containers that scroll, and that `Run` (opened before the save finishes) is not blocked as a pop-up.
