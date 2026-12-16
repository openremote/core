# Installation

This guide installs View Studio into an OpenRemote Manager **1.36.0** that runs with Docker Compose. Other versions
have not been tested.

What gets installed:

| Part | Host path (below the folder mounted as `/deployment`) | Container path |
|---|---|---|
| extension JAR | `manager/extensions/view-studio-extension-<version>.jar` | `/deployment/manager/extensions/` |
| web app | `manager/app/view-studio/` | `/deployment/manager/app/view-studio/`, served at `/view-studio/` |
| patched Manager page | `manager/ui/index.html` | bind mounted over `/opt/web/manager/index.html` |

The extension creates the database schema `view_studio` on its first start. No OpenRemote file, table or migration
is changed.

## Requirements

- An OpenRemote Manager 1.36.0 deployment with Docker Compose, and shell access to its Docker host. The scripts run
  either on the host itself, or from another machine over SSH with key authentication.
- On the Docker host: `docker`, and either passwordless `sudo` or a user in the `docker` group who owns the
  deployment folder.
- To build:
  - JDK 21;
  - Node.js 22 or later with npm;
  - bash (Linux, macOS, or Git Bash on Windows);
  - the Manager 1.36.0 JARs to compile against: copied out of the Manager image with a local Docker CLI, or out of
    the running Manager container on the Docker host over SSH (no local Docker needed).
- Python 3.12 for the API tests (standard library only).

## 1. Build

Prepare a fresh clone as described in [SETUP.md](../SETUP.md): the settings files from their templates, the Manager
JARs for the backend build, and `npm ci`. The build itself:

```sh
bash view-studio/scripts/fetch-manager-libs.sh 1.36.0   # copies the Manager JARs out of the openremote/manager image
bash view-studio/backend/build.sh                       # compiles, checks the JAR, runs the unit tests
cd view-studio/frontend
npm ci
npm run typecheck
npm test
npm run build                                            # writes dist/
```

Notes on the backend build:

- `fetch-manager-libs.sh` writes `view-studio/backend/lib/` (git-ignored). Those JARs are only compiled against;
  nothing from them is redistributed.
- Without Docker on the build machine, `fetch-manager-libs.sh --from-container 1.36.0` copies the same JARs out of
  the running Manager container on the Docker host. It uses the deploy settings of step 2 (connection, `sudo`,
  container name); see [deploy/README.md](../deploy/README.md), "Manager JARs from the Docker host".
- `build.sh` also accepts `VS_MANAGER_LIB_DIR=<folder>` instead (a relative path is relative to the current
  directory; in Git Bash `/d/...`, `D:/...` and quoted paths with spaces work). It stops with a message when the
  folder has no JARs or lacks one that the sources import.
- The result is `view-studio/backend/build/view-studio-extension-0.1.0.jar`.

`deploy-frontend.sh` (step 4) can run the frontend build itself.

## 2. Configure the deploy scripts

The scripts in [`view-studio/deploy/`](../deploy/) read their settings from environment variables. Values can also
come from `view-studio/deploy/deploy.local.env`, one `VS_NAME=value` per line, created from its template as
described in [SETUP.md](../SETUP.md); that file is git-ignored, so never commit it. Values in the environment win.
Host, user and folders have no defaults: a script that needs one stops and names it. The same table, with the
script that uses each variable, is in [deploy/README.md](../deploy/README.md).

| Variable | Meaning | Default |
|---|---|---|
| `VS_DEPLOY_MODE` | `ssh`: run the commands on the Docker host over SSH; `local`: run them on this machine | `ssh` |
| `VS_DEPLOY_HOST` | the Docker host (ssh mode) | required |
| `VS_DEPLOY_USER` | the SSH user on that host, key authentication only (ssh mode) | required |
| `VS_DEPLOY_ROOT` | the absolute host folder that is mounted into the container as `/deployment` | required, unless each folder below is set |
| `VS_DEPLOY_TARGET` | extensions folder on the host | `$VS_DEPLOY_ROOT/manager/extensions` |
| `VS_DEPLOY_APP_TARGET` | app folder on the host | `$VS_DEPLOY_ROOT/manager/app/view-studio` |
| `VS_DEPLOY_UI_DIR` | folder of the patched `index.html` on the host | `$VS_DEPLOY_ROOT/manager/ui` |
| `VS_DEPLOY_CONTAINER` | the Manager container | `openremote-manager-1` |
| `VS_DEPLOY_SUDO` | `sudo` (passwordless sudo on the host) or empty (the user may run `docker` and owns the folder) | `sudo` |
| `VS_DEPLOY_TIMEOUT` | seconds to wait for the container to become healthy | `180` |

Examples:

```sh
# from a workstation, over SSH
export VS_DEPLOY_HOST=manager.example.org VS_DEPLOY_USER=deploy VS_DEPLOY_ROOT=/opt/openremote/deployment

# on the Docker host itself, as a member of the docker group
export VS_DEPLOY_MODE=local VS_DEPLOY_SUDO= VS_DEPLOY_ROOT=/opt/openremote/deployment
```

## 3. Patch the Manager page and mount the three paths (once)

The Manager's `index.html` is part of its image. View Studio adds one line to a copy of it:

```html
<script src="/view-studio/manager-boot.js?v=<build id>"></script>
```

That copy is mounted over the original. Create the copy **before** you add the mount: otherwise Docker creates a
folder in its place.

```sh
bash view-studio/deploy/patch-manager-index.sh
```

The script:

- reads the image name from the running Manager container;
- reads the pristine `/opt/web/manager/index.html` from that image;
- inserts exactly one script line before `</head>`, replacing an earlier one;
- writes `manager/ui/index.html` below `VS_DEPLOY_ROOT`.

Without an argument it takes the build id of the deployed app folder, if there is one.

Then add the mounts to the `compose.override.yaml` of your installation. Host paths are relative to the Compose
project:

```yaml
services:
  manager:
    volumes:
      - ./deployment/manager/extensions:/deployment/manager/extensions:ro
      - ./deployment/manager/app:/deployment/manager/app:ro
      - ./deployment/manager/ui/index.html:/opt/web/manager/index.html:ro
```

Then recreate the Manager container (`docker compose up -d manager`). The Manager:

- loads every JAR of `/deployment/manager/extensions`;
- serves every folder of `/deployment/manager/app` (its custom app folder, `OR_CUSTOM_APP_DOCROOT`) under the server
  root.

## 4. Deploy

```sh
bash view-studio/deploy/deploy.sh             # the extension JAR
bash view-studio/deploy/deploy-frontend.sh    # the web app and the index.html patch
```

What the scripts do:

- **`deploy.sh`** copies `backend/build/view-studio-extension-<version>.jar` into the extensions folder and removes
  older View Studio JARs there. It then restarts the Manager container and waits until it is healthy;
  `--no-restart` skips the restart.
- **`deploy-frontend.sh`** builds the frontend, unless given `--no-build`. It replaces the app folder with
  `frontend/dist/` plus `manager-boot.js`, writing the build id into the latter, and runs `patch-manager-index.sh`
  with that id, unless given `--no-patch`. No restart is needed. Reload the Manager page in the browser.

## 5. Check

1. Open the Manager. The tabs **Views** and **Widgets** appear after **Insights** for users with the roles below.
   The studio is also reachable directly at `https://<manager>/view-studio/` (`?realm=<realm>` selects the realm).
2. `GET /api/<realm>/view-studio/info` with a token answers the version, `schemaVersion` 2, the limits and the
   caller's permissions. If it answers 503, the extension did not start; the Manager log has a `SEVERE` line from
   `ViewStudioService` with the reason.

## 6. Roles

Assign the client roles of the `openremote` client in the realm's user management:

| Role | Allows |
|---|---|
| `read:insights` | the Views and Widgets tabs (read only) and running published views |
| `write:insights` | creating and publishing views, menus, texts, themes and state definitions; export and import |
| `write:admin` | writing and publishing widget code and uploading libraries |

Widget code runs with the session of the user who views it. Give `write:admin` only to people you would trust with
the Manager's own code.

## 7. Upload ECharts (optional)

The built-in `echarts-chart` widget imports the package `echarts`. To use it:

1. Download `echarts.esm.min.js` of Apache ECharts 5.5.0.
2. Upload it in **Widgets > Libraries** as package `echarts`, version `5.5.0`. The format is ES module, which is the
   default for JavaScript.
3. The built-in chart is published automatically after the upload.

## Upgrading

### A new View Studio version

1. Build and deploy as above. `deploy.sh` replaces the JAR and restarts the Manager.
2. On start, the extension applies new database migrations in order, one transaction each.
3. In every realm, the built-in widgets are updated and republished at the first sync after the start (the first
   widget list, view publish or library change).
4. Run `deploy-frontend.sh`. It writes a new build id into the patched `index.html`, so browsers load the new files
   after a reload of the Manager page.

If a migration fails, or an applied migration's checksum has changed, the extension does not start and answers 503.
The Manager itself keeps running. Restore the previous JAR or fix the database, then restart.

### A new OpenRemote image

The patched `index.html` is a copy of the old image's file, so it must be generated again from the new image:

```sh
bash view-studio/deploy/patch-manager-index.sh
```

Run it after the new image is pulled and the container recreated. The script reads the pristine file from the image
of the running container. Then reload the Manager page.

Before relying on an upgrade:

- **The tabs.** They depend on a few internal names of the Manager's UI bundle, listed in
  [architecture.md](architecture.md#manager-integration). If a new release renames them, the tabs do not appear, and
  the studio still works at `/view-studio/`.
- **The extension API.** The extension compiles against the Manager 1.36.0 JARs. Check that it starts (`GET /info`).
- **Testing.** View Studio has only been tested on 1.36.0.

## Uninstalling

1. Restore the original Manager page: `bash view-studio/deploy/patch-manager-index.sh --remove`. This writes the
   pristine file to the mounted path. Then remove the `index.html` mount from `compose.override.yaml`.
2. Delete `view-studio-extension-*.jar` from the extensions folder and the `view-studio` folder from the app folder.
   Remove their mounts too, unless other extensions or apps use them.
3. Recreate the Manager container.

The data stays in the schema `view_studio` of the Manager's database, so a later reinstall finds it again. Dropping
it is the operator's explicit choice and cannot be undone; take a database backup first:

```sql
DROP SCHEMA view_studio CASCADE;
```

Nothing outside that schema belongs to View Studio. The browser keeps two small entries per realm in `localStorage`
(`view-studio:locale:<realm>`, `view-studio:theme:<realm>`).

## Running the tests

### Unit tests (no server)

```sh
bash view-studio/backend/build.sh          # Java unit tests (a dependency-free runner), then Node tests of the built-ins and the example widget
cd view-studio/frontend
npm test                                   # Vitest with happy-dom: runtime, builder model, sandbox, editors, hardening
npm run typecheck                          # TypeScript strict
```

- The backend build compiles with `-Xlint:all -Werror`. If Node.js is not installed, the smoke test of the built-in
  widgets and the test of the example widget are reported as skipped.
- `bash view-studio/backend/build.sh --skip-tests` builds the JAR only.
- After a change of a built-in `manifest.json`, regenerate the manifest block in its `widget.js` with
  `node view-studio/backend/src/test/js/manifest_block.mjs --write`. The tests check that the two are identical.

### Live API tests (a server you can reset)

The suite in [`view-studio/tests/`](../tests/) runs black-box tests against a running Manager with View Studio.
**It creates and deletes widgets, views, libraries, menus, themes and state definitions, and the fixture script
creates a test realm and service users. Do not run it against a production Manager.**

1. Provide the settings: the `.env` created from its template in [SETUP.md](../SETUP.md), or the environment
   variables below, which win over the file. `VS_ENV_FILE` names another `KEY=value` file. Keep such files out of
   version control.

   | Variable | Meaning |
   |---|---|
   | `VS_BASE_URL` | the Manager's base URL |
   | `VS_SERVICE_USER` | the client id of a super service user (realm `master`, realm role `admin`) |
   | `VS_SERVICE_SECRET` | its client secret |

2. Provision the fixtures once per server. This is idempotent; `--check` only verifies:

   ```sh
   cd view-studio/tests
   python provision_fixtures.py
   ```

   It creates the realm `vstest` ("View Studio Test") and service users named `vs-test-*`: in `master` with the
   role sets R, R+W, R+W+A and no View Studio role, and in `vstest` for the realm isolation tests. Their client
   secrets are written to `tests/.fixtures.json` (git-ignored). [SETUP.md](../SETUP.md) describes the same step.
3. Run the tests:

   ```sh
   python api_test.py                 # everything
   python api_test.py --list          # test names
   python api_test.py -k menu_        # only tests whose name contains the text (repeatable)
   python api_test.py --keep          # keep what the tests created
   ```

   The tests create their objects with a run prefix and delete them afterwards. They cover:
   - roles, realm isolation and the target realm rule;
   - widget, manifest, library and view validation;
   - concurrency and robustness;
   - built-ins, menus, localization, themes and states;
   - usage, delete protection, export and import.

The details are in [tests/README.md](../tests/README.md).

### In the browser

On a run page, `?debug=1` shows the diagnostics panel. `viewStudioStats()` in the browser console returns the
runtime's counters ([architecture.md](architecture.md#performance-and-hardening)).
