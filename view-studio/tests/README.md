# View Studio API tests

Black-box tests against a live OpenRemote Manager with the View Studio extension deployed. Python 3.12,
standard library only. The contract under test is the REST API reference
([`docs/api.md`](../docs/api.md)).

**Run the suite only against a server you can reset.** It creates and deletes widgets, views, libraries, menus,
themes and state definitions, changes a realm's default theme and localization rows (and restores them), and the
provisioning script creates a realm and service users. Do not point it at a production Manager.

## Files

| File | Purpose |
|---|---|
| `provision_fixtures.py` | creates the test realm and the fixture service users (idempotent) |
| `vs_client.py` | small HTTP client: tokens per fixture user or the super user, JSON and raw calls, never raises on HTTP status |
| `api_test.py` | the test runner and all tests |
| `remove_fixtures.py` | deletes a fixture realm and the fixture users of realm `master` (dry run unless `--delete`) |
| `.env.example` | template of the optional settings file `tests/.env` |
| `.fixtures.json` | written by the provisioning script: user ids and client secrets (git ignored, never commit it) |

## Settings

The tools need the Manager's base URL and a super service user (a service user of realm `master` with the realm role
`admin`):

| Setting | Environment variable | Key in a settings file |
|---|---|---|
| base URL, e.g. `https://manager.example.org` | `VS_BASE_URL` | `VS_BASE_URL` or `url` |
| client id of the super service user | `VS_SERVICE_USER` | `VS_SERVICE_USER` or `OR_SERVICE_USER` |
| its client secret | `VS_SERVICE_SECRET` | `VS_SERVICE_SECRET` or `OR_SERVICE_SECRET` |

Values set in the environment win. Missing ones are read from a `KEY=value` settings file: the file named by
`VS_ENV_FILE`, else `view-studio/tests/.env`, else a `.env` in the folder that contains `view-studio/`. No other key
of the file is read, and no secret or token is ever printed. Keep such files out of version control
(`view-studio/.gitignore` ignores `.env` files).

The names of the fixture realm and users are defined once, in `vs_client.py` (`FIXTURE_REALM`,
`FIXTURE_USER_PREFIX`); the tables below show the current values.

## Provision (once per server, safe to repeat)

```
cd view-studio/tests
python provision_fixtures.py           # creates the test realm and the fixture users if missing, then verifies
python provision_fixtures.py --check   # only verifies: every user gets a token with exactly the expected roles
```

It only adds things: realm `vstest` ("View Studio Test") and service users named `vs-test-*`. It prints names and
roles, never secrets. It fails if any fixture user is a super user (realm role `admin`).

## Fixture users

All roles are client roles of client `openremote`. R = `read:insights`, W = `write:insights`, A = `write:admin`.

| User | Realm | Roles | Used for |
|---|---|---|---|
| `vs-test-reader` | master | R | read-only viewer: sees only published widgets and views, gets 403 on every write |
| `vs-test-editor` | master | R, W | view author: creates and publishes views, gets 403 on widget and library writes |
| `vs-test-admin` | master | R, W, A | widget and library author (non super user) |
| `vs-test-norole` | master | `read:assets` | authenticated but without R: 403 on the API |
| `vs-test-other-admin` | vstest | R, W, A | the other realm: isolation tests and objects that live in `vstest` |
| `vs-test-other-reader` | vstest | R | effective menus: a reader without further roles |
| `vs-test-other-assets` | vstest | R, `read:assets` | effective menus: a reader with one more client role |

Without the `vs-test-other-reader` / `vs-test-other-assets` users the `menu_` tests that need them fail with a
message saying so; the rest of the suite runs.

The super service user is used for the preflight check, for some isolation checks and for the clean-up
in realm `master`. Its token is bound to realm `master` (see below), so objects in `vstest` are created and cleaned
up by `vs-test-other-admin`.

## Run

```
python api_test.py                 # all tests
python api_test.py -k lib_ -k iso_ # only tests whose name contains one of the substrings
python api_test.py --list          # list test names
python api_test.py --keep          # leave the created objects in place for inspection
```

One line per test (`PASS name` or `FAIL name: reason`), then a summary. Exit code 1 if a test or the clean-up
failed. Test name groups: `info_`, `auth_`, `iso_` (realm isolation), `widget_`, `wval_` (widget validation),
`lib_`, `view_`, `mval_` (view structure validation), `robust_`, `conc_` (concurrency), `builtin_` (built-in
widgets and `POST /builtins/sync`), `menu_` (menus, effective menus and preview, docs/navigation.md, "Menus"), `pkg_`
(dependencies, usage, delete protection, export and import, docs/packaging.md), `refs_` (localization keys and declared
references of widget code).

A delete of an object that others use answers 409 `IN_USE` unless `force=true` (docs/packaging.md, "Delete protection"); the
clean-up deletes with `force=true`. Menus that reference each other are still emptied first when a delete answers
409. `pkg_export_and_import_into_another_realm` exports from `master` and imports into `vstest` with
`vs-test-other-admin`; the imported objects carry the run prefix and are deleted like the others.

The `builtin_` tests never delete a built-in widget. `builtin_echarts_chart_pending_until_echarts_is_uploaded`
uploads a stub ESM library `echarts` version `0.0.1-test` and deletes it again in a `finally` block (a stub left by
an interrupted run is deleted first). After that delete `echarts-chart` keeps its published version and its
`dependencies` (`echarts@0.0.1-test`); this is the documented rule (docs/api.md, Built-in widgets), so a later run sees it
`PUBLISHED` and checks the rest. If the realm already holds a real `echarts` library, the stub part is skipped with
a note.

The tests use the documented shapes: manifests with `baseType`, `isBindingTarget`, `isBindingSource`,
`defaultValue`, `isFlexContainer` and `services`; views with one `content` (`UI` / `Data` / `DataBindings` /
`Events`); `UMD` libraries uploaded with `?format=UMD` and listed under `scripts` of the import map. They need an
extension build with the migrations `V001__init.sql` and `V002__presentation.sql` (`GET /info` reports
`schemaVersion` 2).

Every object a test creates is named `t<run>-...` (the run prefix is printed first). Tests do not depend on each
other or on their order. At the end the suite deletes everything it created (tracked from every 201 response, plus
a sweep by prefix), also after failures; the suite is re-runnable.

## Platform behaviour the tests rely on (verified on 1.36.0)

- The realm in `/api/{realm}/` (or a `Realm` request header) selects the Keycloak realm that validates the token.
  A token of another realm is rejected with 401 before the extension runs, also for the super user.
- A request without a token to a `@RolesAllowed` method gets 403 ("role not allowed"); an invalid token gets 401.
- `read:insights`, `write:insights` and `write:admin` are not composite roles: a token carries exactly the roles
  assigned, so `write:insights` does not imply `read:insights`.
