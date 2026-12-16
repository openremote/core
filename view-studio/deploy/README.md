# Deploying View Studio

The scripts in this folder install View Studio into an OpenRemote Manager that runs with Docker Compose. They work
on the Docker host itself (`VS_DEPLOY_MODE=local`) or from another machine over SSH (the default).

| Script | What it does |
|---|---|
| `deploy.sh` | copies `backend/build/view-studio-extension-<version>.jar` into the Manager's extensions folder, removes older View Studio JARs there, restarts the Manager container and waits until it is healthy (`--no-restart` skips the restart) |
| `deploy-frontend.sh` | builds the frontend (`--no-build` skips it), replaces the app folder with `frontend/dist/` plus `manager-boot.js`, then runs `patch-manager-index.sh` (`--no-patch` skips it); no restart needed |
| `patch-manager-index.sh` | reads the pristine `index.html` from the Manager image, adds one `<script>` line that loads `manager-boot.js`, and writes the result to the host file that is bind mounted over the Manager's `index.html`; `--remove` restores the original; run it again after every OpenRemote upgrade |
| `manager-boot.js` | the small script that adds the Views and Widgets tabs to the Manager UI (deployed by `deploy-frontend.sh`) |
| `common.sh` | settings shared by the three scripts and by `../scripts/fetch-manager-libs.sh --from-container` (sourced, not run) |

## Compose override (once)

View Studio needs three host paths mounted into the Manager container. Add them to the `compose.override.yaml` of
your installation (the host side is relative to the Compose project here; `VS_DEPLOY_ROOT` below is the absolute
path of that `deployment` folder on the Docker host):

```yaml
services:
  manager:
    volumes:
      - ./deployment/manager/extensions:/deployment/manager/extensions:ro
      - ./deployment/manager/app:/deployment/manager/app:ro
      - ./deployment/manager/ui/index.html:/opt/web/manager/index.html:ro
```

The Manager loads every JAR of `/deployment/manager/extensions` and serves every folder of
`/deployment/manager/app` under the server root, so the frontend is reachable at `https://<manager>/view-studio/`.
The bind-mounted `index.html` must exist before the container is recreated with the override (otherwise Docker
creates a folder in its place): run `patch-manager-index.sh` first, while the existing Manager container is there
(the script reads the image name from it), then recreate the container.

## Settings

All settings are environment variables. There are no defaults for the host, the user or the folders: a script that
needs one of them stops with a message naming it.

| Variable | Used by | Meaning | Default |
|---|---|---|---|
| `VS_DEPLOY_MODE` | all, and `fetch-manager-libs.sh --from-container` | `ssh`: run the commands on the Docker host over SSH; `local`: run them on this machine | `ssh` |
| `VS_DEPLOY_HOST` | all, and `fetch-manager-libs.sh --from-container` (ssh mode) | Docker host of the Manager | required |
| `VS_DEPLOY_USER` | all, and `fetch-manager-libs.sh --from-container` (ssh mode) | SSH user on that host; key authentication only (`BatchMode=yes`) | required |
| `VS_DEPLOY_ROOT` | the three deploy scripts | absolute host folder that is mounted into the container as `/deployment` | required, unless every folder below is given |
| `VS_DEPLOY_TARGET` | `deploy.sh` | extensions folder on the host | `$VS_DEPLOY_ROOT/manager/extensions` |
| `VS_DEPLOY_APP_TARGET` | `deploy-frontend.sh`, `patch-manager-index.sh` | app folder on the host | `$VS_DEPLOY_ROOT/manager/app/view-studio` |
| `VS_DEPLOY_UI_DIR` | `patch-manager-index.sh` | folder of the bind-mounted `index.html` on the host | `$VS_DEPLOY_ROOT/manager/ui` |
| `VS_DEPLOY_CONTAINER` | `deploy.sh`, `patch-manager-index.sh`, `fetch-manager-libs.sh --from-container` | name of the Manager container | `openremote-manager-1` |
| `VS_DEPLOY_SUDO` | all, and `fetch-manager-libs.sh --from-container` | `sudo` to run `docker` and the file operations on the host with sudo (passwordless sudo needed), or empty to run them directly (for a user in the `docker` group who owns the deployment folder) | `sudo` |
| `VS_DEPLOY_TIMEOUT` | `deploy.sh` | seconds to wait for the container to become healthy | `180` |

### Local settings file

Instead of exporting the variables every time, put them into `deploy/deploy.local.env` (git-ignored, never commit
it; start from `deploy/deploy.local.env.example`). Each line is `VS_NAME=value`; empty lines and lines starting
with `#` are ignored; nothing else in the file is executed. Variables that are already set in the environment take precedence over the file.

```sh
# deploy/deploy.local.env
VS_DEPLOY_HOST=manager.example.org
VS_DEPLOY_USER=deploy
VS_DEPLOY_ROOT=/opt/openremote/deployment
```

## Examples

```sh
# from a workstation, over SSH
VS_DEPLOY_HOST=manager.example.org VS_DEPLOY_USER=deploy VS_DEPLOY_ROOT=/opt/openremote/deployment \
  bash view-studio/deploy/deploy.sh

# on the Docker host itself, as a member of the docker group
VS_DEPLOY_MODE=local VS_DEPLOY_SUDO= VS_DEPLOY_ROOT=/opt/openremote/deployment \
  bash view-studio/deploy/deploy-frontend.sh
```

Build first: `bash view-studio/backend/build.sh` for the JAR; `deploy-frontend.sh` builds the frontend itself unless
`--no-build` is given.

## Manager JARs from the Docker host

The backend compiles against the JARs of `/opt/app/lib` of the Manager. On a machine without Docker,
`fetch-manager-libs.sh` copies them out of the running Manager container with the settings above (`VS_DEPLOY_MODE`,
`VS_DEPLOY_HOST`, `VS_DEPLOY_USER`, `VS_DEPLOY_SUDO`, `VS_DEPLOY_CONTAINER`, also from `deploy/deploy.local.env`):

```sh
bash view-studio/scripts/fetch-manager-libs.sh --from-container 1.36.0
```

On the Docker host it runs `docker cp <container>:/opt/app/lib/. <temporary folder>` (with `sudo` unless
`VS_DEPLOY_SUDO` is empty), sends the folder back as a tar stream over the same SSH connection, and removes the
temporary folder. The JARs replace those in `view-studio/backend/lib/` (or `VS_MANAGER_LIB_DIR`) only when the copy
holds `openremote-model-<version>.jar`, so a container of another version is refused. Without `--from-container`
the script reads the official image with the local Docker CLI instead ([SETUP.md](../SETUP.md)).
