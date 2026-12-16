# Setting up a working copy of View Studio

What a fresh clone needs to build, test and deploy View Studio. Some things are deliberately not in version control
(platform JARs, dependencies, build outputs, local settings with server addresses and secrets); each one is created
by a command below or copied from a committed template.

Every command below is run from the folder that contains `view-studio/` (the root of the clone), in bash: Git Bash
on Windows, or any bash on Linux and macOS. Paths in the tables are relative to `view-studio/`.

## Prerequisites

- JDK 21 (`javac`, `jar`, `java` on the PATH), Node.js 22 or later with npm, bash, Python 3.12 for the API tests
  (`python` in the commands below; use `python3` where that is the name of Python 3).
- The Manager JARs to compile against, once. Either of:
  - the Docker CLI with access to a Docker daemon on this machine (copies them out of the official image), or
  - SSH access to the Docker host of an OpenRemote Manager 1.36.0, configured for the deploy scripts (copies them out
    of the running Manager container; no Docker needed on this machine).
- For deploying: an OpenRemote Manager 1.36.0 running with Docker Compose, and shell access to its Docker host (over
  SSH with key authentication, or locally). See `deploy/README.md`, "Compose override".

The shell scripts are called with `bash <script>` everywhere, so they do not need the executable bit; they use LF
line endings (`.gitattributes` keeps them so on every OS).

## Steps

```sh
# 1. Deploy settings (needed for step 2b and step 5): copy the template, fill in host, user and deployment folder
cp view-studio/deploy/deploy.local.env.example view-studio/deploy/deploy.local.env

# 2. Manager JARs into view-studio/backend/lib/: run ONE of these two lines
bash view-studio/scripts/fetch-manager-libs.sh 1.36.0                    # 2a. from the image (Docker on this machine)
bash view-studio/scripts/fetch-manager-libs.sh --from-container 1.36.0   # 2b. from the running Manager, over SSH

# 3. Backend: compile, unit tests, JAR check, widget smoke test and example widget test (node)
bash view-studio/backend/build.sh

# 4. Frontend dependencies from the lock file, then type check, tests and build
cd view-studio/frontend && npm ci && npm run typecheck && npm test && npm run build && cd -

# 5. Deploy (after the Compose override of deploy/README.md is in place)
bash view-studio/deploy/deploy.sh             # extension JAR, restarts the Manager container
bash view-studio/deploy/deploy-frontend.sh    # web files and the patched Manager index.html (no restart)
```

Step 1 is only needed for 2b and 5; the settings can also be given as environment variables
(`deploy/README.md`, "Settings"). Step 2b uses the same settings and connection as the deploy scripts
(`VS_DEPLOY_MODE`, `VS_DEPLOY_HOST`, `VS_DEPLOY_USER`, `VS_DEPLOY_SUDO`, `VS_DEPLOY_CONTAINER`): the Docker host runs
`docker cp` from the Manager container into a temporary folder and sends the JARs back as a tar stream over SSH. It
refuses a container that does not run the requested version.

Instead of step 2 you can point `VS_MANAGER_LIB_DIR` at any folder that holds the JARs of `/opt/app/lib` of the
`openremote/manager:1.36.0` image, for both `fetch-manager-libs.sh` (where it puts them) and `build.sh` (where it
reads them). A relative path is relative to the directory you run the command from; in Git Bash `/d/libs`,
`D:/libs` and `'D:\libs'` all work, and a path with spaces works when quoted:

```sh
VS_MANAGER_LIB_DIR="D:/manager libs/1.36.0" bash view-studio/backend/build.sh
```

`build.sh` stops at once with a message when the folder holds no JARs or lacks one of the JARs the sources import
(Manager, Jackson, Jakarta, Hibernate, Micrometer).

## Live API tests (optional, only against a server you can reset)

```sh
cp view-studio/tests/.env.example view-studio/tests/.env      # base URL and a super service user of realm master
cd view-studio/tests
python provision_fixtures.py      # creates realm vstest and the vs-test-* service users, writes .fixtures.json
python api_test.py                # the suite; deletes what it created
cd -
```

Instead of `tests/.env` the settings can be environment variables (`VS_BASE_URL`, `VS_SERVICE_USER`,
`VS_SERVICE_SECRET`), or another file named by `VS_ENV_FILE`. `.fixtures.json` (git-ignored) holds the fixture users'
ids and client secrets; `provision_fixtures.py` writes it and can be run again at any time. Details in
`tests/README.md`.

## Not in version control, and how each is recreated

| Item | Recreated by |
|---|---|
| `backend/lib/` (Manager JARs) | `scripts/fetch-manager-libs.sh 1.36.0` or `--from-container 1.36.0` (or `VS_MANAGER_LIB_DIR`) |
| `backend/build/` | `backend/build.sh` |
| `frontend/node_modules/` | `npm ci` in `frontend/` |
| `frontend/dist/` | `npm run build` in `frontend/` (also run by `deploy-frontend.sh`) |
| `deploy/deploy.local.env` | copy of `deploy/deploy.local.env.example`, filled in (or environment variables) |
| `tests/.env` | copy of `tests/.env.example`, filled in (or environment variables) |
| `tests/.fixtures.json` | `python provision_fixtures.py` in `tests/` |
| `__pycache__/` and other caches | created by the tools themselves |

## Verify

What a working setup prints (exit code 0 everywhere):

| Command | Expected result |
|---|---|
| `fetch-manager-libs.sh` | `copied <n> JARs from ... to .../view-studio/backend/lib` |
| `backend/build.sh` | `== Manager JARs: <folder>`, `JAR ok: <n> entries`, `Tests: <n>, passed: <n>, failed: 0`, `smoke: 12 passed, 0 failed`, then the example widget test with `pass 6` and `fail 0` (or `Widget smoke test SKIPPED` without Node) |
| `npm run typecheck` | no errors |
| `npm test` | all test files and all tests pass (two timing tests, `app-start-settle` and `host-settle`, are sensitive to machine load: run again if one of them fails on a busy machine) |
| `npm run build` | `frontend/dist/` with `index.html` and `build-id.txt` |
| `deploy.sh` | `installed .../view-studio-extension-0.1.0.jar`, `<container> is healthy after <n>s`, `deployment complete` |
| `deploy-frontend.sh` | `frontend <build id> deployed to ...`, `patched index.html for image ... (manager-boot.js?v=<build id>)` |
| `provision_fixtures.py` | `provisioning complete` |
| `api_test.py` | `cleanup: deleted everything created by this run ...`, `summary: <n> passed, 0 failed, <n> total ...` |

In the browser, the Manager shows the **Views** and **Widgets** tabs after **Insights**, and
`GET /api/<realm>/view-studio/info` answers 200 (`docs/install.md`, "5. Check").
