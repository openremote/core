# View Studio for OpenRemote
# Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published
# by the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with this program.  If not, see <https://www.gnu.org/licenses/>.
#
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Black-box API tests for the View Studio extension (Python 3.12 standard library only).

Usage:
    python api_test.py                 run every test
    python api_test.py -k widget_      run the tests whose name contains the substring (repeatable)
    python api_test.py --keep          do not delete what the tests created
    python api_test.py --list          list the test names

Prerequisites: `python provision_fixtures.py` has written `.fixtures.json`, and the extension is deployed.

Every test creates what it needs with names that start with the run prefix `t<run>-`, and the suite deletes all of
it at the end, also after failures (a final sweep looks for left-overs by prefix). One line per test:
`PASS name` or `FAIL name: reason`. Exit code 1 if any test (or the clean-up) failed.

Contract: docs/api.md (the REST API reference). Verified platform behaviour used here (OpenRemote 1.36.0):
the realm in `/api/{realm}/` (or a `Realm` request header) selects the Keycloak realm that validates the token, so a
token of another realm is rejected with 401 before any resource code runs, even for the super user; the contract
allows "401, 403" for realm failures and the tests accept both. A super user (the `super` client: realm master with
the realm role admin) works on another realm through `/api/master/...?targetRealm=<realm>` (docs/api.md
Conventions); the `target_realm_` tests cover it.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import io
import json
import random
import string
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
import zipfile

import vs_client
from vs_client import Client, Response, api

# The translations of the system texts that the extension JAR ships (i18n/system.<language>.json). The tests that
# expect a translated system text read the same files from the source tree and compare.
SYSTEM_I18N_DIR = vs_client.TESTS_DIR.parent / "backend" / "src" / "main" / "resources" / "i18n"


def system_translation(chain: list[str]) -> dict:
    """{key: text} of the shipped system translations for a fallback chain (most specific first)."""
    out: dict = {}
    for locale in reversed(chain):
        path = SYSTEM_I18N_DIR / f"system.{locale}.json"
        if locale != "default" and path.is_file():
            out.update({k: v["value"] for k, v in json.loads(path.read_text(encoding="utf-8")).items()})
    return out

MASTER = "master"
OTHER = vs_client.FIXTURE_REALM  # the second realm of the fixtures
REALM_REJECTED = (401, 403)  # platform answer for a foreign realm (verified: 401)

EXPECTED_LIMITS = {
    "widgetCodeBytes": 1048576, "widgetCssBytes": 262144, "manifestBytes": 65536,
    "viewContentBytes": 2097152, "libraryFileBytes": 10485760, "libraryRealmBytes": 209715200,
    "widgetsPerRealm": 2000, "viewsPerRealm": 5000,
}
MiB = 1024 * 1024


# Failures and assertions


class Fail(AssertionError):
    pass


def check(cond, msg: str) -> None:
    if not cond:
        raise Fail(msg)


def expect(resp: Response, status, error: str | None = None, what: str = "") -> Response:
    """Assert the exact status (or one of a tuple) and, for extension errors, the error body."""
    allowed = status if isinstance(status, tuple) else (status,)
    label = f"{what}: " if what else ""
    if resp.status not in allowed:
        want = " or ".join(str(s) for s in allowed)
        raise Fail(f"{label}expected HTTP {want}, got {resp.status} {resp.short()}")
    if error is not None:
        body = resp.body
        check(isinstance(body, dict), f"{label}expected an error body, got {resp.short()}")
        check(body.get("error") == error, f"{label}expected error {error}, got {body.get('error')!r}")
        check(isinstance(body.get("details"), list), f"{label}error body has no details array")
        check("application/json" in (resp.header("content-type") or ""),
              f"{label}error Content-Type is {resp.header('content-type')!r}")
    return resp


def expect_details(resp: Response, *parts: str, what: str = "") -> None:
    """At least one detail; if parts are given, one detail path must contain all of them."""
    details = resp.body.get("details") if isinstance(resp.body, dict) else None
    label = f"{what}: " if what else ""
    check(isinstance(details, list) and details, f"{label}details is empty")
    if parts:
        paths = [str(d.get("path", "")) for d in details if isinstance(d, dict)]
        check(any(all(p in path for p in parts) for path in paths),
              f"{label}no detail path contains {list(parts)}; paths are {paths}")


def expect_detail_path_any(resp: Response, candidates: list[str], what: str = "") -> None:
    details = resp.body.get("details") if isinstance(resp.body, dict) else None
    check(isinstance(details, list) and details, f"{what}: details is empty")
    paths = [str(d.get("path", "")) for d in details if isinstance(d, dict)]
    check(any(c in p for p in paths for c in candidates), f"{what}: no detail path mentions {candidates}; {paths}")


def expect_detail_path_equals(resp: Response, value: str, what: str = "") -> None:
    details = resp.body.get("details") if isinstance(resp.body, dict) else None
    check(isinstance(details, list) and details, f"{what}: details is empty")
    paths = [str(d.get("path", "")) for d in details if isinstance(d, dict)]
    check(value in paths, f"{what}: expected a detail with path {value!r}; paths are {paths}")


# Context, clients and automatic tracking of created objects


class TrackingClient(Client):
    """Client that records every object the server reports as created (201 with an id)."""

    def __init__(self, ctx: "Ctx", label: str, token_realm, client_id, secret, base):
        super().__init__(label, token_realm, client_id, secret, base)
        self._ctx = ctx

    def request(self, method, path, **kw):
        resp = super().request(method, path, **kw)
        if resp.status == 201 and isinstance(resp.body, dict) and resp.body.get("id"):
            self._ctx.track(path, resp.body["id"])
        return resp


class Ctx:
    def __init__(self, run: str):
        self.run = run
        self.prefix = f"t{run}"
        self._counter = 0
        self._lock = threading.Lock()
        self.created: list[tuple[str, str, str]] = []  # (kind, realm, id)
        fx = vs_client.load_fixtures()
        base = fx.get("baseUrl") or vs_client.base_url()
        self.base = base

        def fixture(name):
            u = fx["users"][name]
            return TrackingClient(self, name, u["realm"], u["clientId"], u["secret"], base)

        env = vs_client.load_env()
        self.su = TrackingClient(self, "super", MASTER, env["OR_SERVICE_USER"], env["OR_SERVICE_SECRET"], base)
        user = vs_client.fixture_user
        self.reader = fixture(user("reader"))
        self.editor = fixture(user("editor"))
        self.admin = fixture(user("admin"))
        self.norole = fixture(user("norole"))
        self.other = fixture(user("other-admin"))
        # Fixture users of the effective menu tests; optional so that the rest of the suite runs without them.
        self.other_reader = fixture(user("other-reader")) if user("other-reader") in fx["users"] else None
        self.other_assets = fixture(user("other-assets")) if user("other-assets") in fx["users"] else None
        self.anon = TrackingClient(self, "anonymous", None, None, None, base)

    def menu_users(self) -> tuple[Client, Client]:
        check(self.other_reader is not None and self.other_assets is not None,
              f"fixture users {vs_client.fixture_user('other-reader')} / {vs_client.fixture_user('other-assets')} missing: "
              "run provision_fixtures.py")
        return self.other_reader, self.other_assets

    def name(self, kind: str) -> str:
        with self._lock:
            self._counter += 1
            n = self._counter
        return f"{self.prefix}-{kind}{n}"

    def track(self, path: str, obj_id: str) -> None:
        split = urllib.parse.urlsplit(path)
        parts = split.path.split("/")
        # /api/{realm}/view-studio/{collection}/...
        if len(parts) < 5 or parts[1] != "api" or parts[3] != "view-studio":
            return
        realm, collection = parts[2], parts[4]
        # A super user's request with ?targetRealm= creates in that realm.
        target = urllib.parse.parse_qs(split.query).get("targetRealm")
        if target:
            realm = target[0]
        kind = {"widgets": "widget", "views": "view", "libraries": "library", "menus": "menu", "themes": "theme",
                "states": "state"}.get(collection)
        if kind:
            with self._lock:
                if (kind, realm, obj_id) not in self.created:
                    self.created.append((kind, realm, obj_id))

    def cleaner(self, realm: str) -> Client:
        # The super user can only address realm master (its token is bound to master); other realms use their own admin.
        return self.su if realm == MASTER else self.other


TESTS: list[tuple[str, object]] = []


def test(fn):
    TESTS.append((fn.__name__.removeprefix("test_"), fn))
    return fn


# Widget helpers


def make_manifest(name: str, *, container: bool = False, flex: bool | None = None, props=None, events=None,
                  services=None, **extra) -> dict:
    """A manifest in the documented shape (docs/widgets.md). A container is a flex container by default."""
    man = {
        "name": name,
        "displayName": f"Test {name}",
        "category": "Tests",
        "isContainer": container,
        "isFlexContainer": container if flex is None else flex,
        "properties": props if props is not None else {
            "title": {"baseType": "STRING", "defaultValue": "Hello", "isBindingTarget": True},
            "data": {"baseType": "ANY", "isBindingTarget": True},
            "rows": {"baseType": "DATATABLE", "defaultValue": [], "isBindingTarget": True},
            "selected": {"baseType": "JSON", "isBindingSource": True},
        },
        "events": events if events is not None else ["Clicked"],
        "services": services if services is not None else ["Refresh"],
    }
    man.update(extra)
    return man


def make_code(man: dict, imports: str = "", marker: str = "v1") -> str:
    return (
        f"{imports}\n"
        f"export const manifest = {json.dumps(man)};\n\n"
        f"export default class TestWidget {{\n"
        f"  mount(root, ctx) {{ root.textContent = '{marker}'; }}\n"
        f"  update(changed, props, ctx) {{}}\n"
        f"  destroy() {{}}\n"
        f"}}\n"
    )


def widget_body(name: str, *, man: dict | None = None, code: str | None = None, css: str | None = None,
                container: bool = False) -> dict:
    man = man if man is not None else make_manifest(name, container=container)
    body = {"name": name, "displayName": f"Test {name}", "category": "Tests", "manifest": man,
            "code": code if code is not None else make_code(man)}
    if css is not None:
        body["css"] = css
    return body


def create_widget(ctx: Ctx, client: Client | None = None, realm: str = MASTER, name: str | None = None,
                  **kw) -> dict:
    client = client or ctx.admin
    name = name or ctx.name("w")
    resp = expect(client.post(api(realm, "/widgets"), widget_body(name, **kw)), 201, what="create widget")
    check(isinstance(resp.body, dict) and resp.body.get("id"), "create widget: no id in response")
    return resp.body


def publish_widget(client: Client, realm: str, widget: dict) -> dict:
    resp = expect(client.post(api(realm, f"/widgets/{widget['id']}/publish"), {"revision": widget["revision"]}),
                  200, what="publish widget")
    return resp.body


def published_widget(ctx: Ctx, client: Client | None = None, realm: str = MASTER, **kw) -> dict:
    client = client or ctx.admin
    return publish_widget(client, realm, create_widget(ctx, client, realm, **kw))


def get_widget(client: Client, realm: str, wid: str) -> Response:
    return client.get(api(realm, f"/widgets/{wid}"))


def list_names(resp: Response) -> list[str]:
    check(isinstance(resp.body, list), f"expected a JSON array, got {resp.short()}")
    return [row.get("name") for row in resp.body if isinstance(row, dict)]


# Library helpers


def lib_path(realm: str, pkg: str, version: str, file: str) -> str:
    return api(realm, f"/libraries/{urllib.parse.quote(pkg, safe='')}/{version}/{file}")


def esm_source(tag: str) -> bytes:
    return (f"// test library {tag}\n"
            f"export const answer = 42;\n"
            f"export function hello(name) {{ return 'hello ' + name; }}\n"
            f"export default {{ answer, hello }};\n").encode("utf-8")


def umd_source(tag: str) -> bytes:
    return (f"// test UMD library {tag}\n"
            f"(function (root, factory) {{ root.TestUmd = factory(); }})(this, function () {{\n"
            f"  return {{ answer: 42 }};\n"
            f"}});\n").encode("utf-8")


def upload_lib(ctx: Ctx, client: Client | None = None, realm: str = MASTER, pkg: str | None = None,
               version: str = "1.0.0", file: str | None = None, content: bytes | None = None,
               ctype: str = "text/javascript", fmt: str | None = None) -> dict:
    """Uploads a library; `fmt` adds the query parameter `?format=` (for example "UMD")."""
    client = client or ctx.admin
    pkg = pkg or ctx.name("lib")
    file = file or "index.js"
    if content is None:
        content = umd_source(f"{pkg}@{version}") if fmt == "UMD" else esm_source(f"{pkg}@{version}")
    path = lib_path(realm, pkg, version, file) + (f"?format={fmt}" if fmt else "")
    resp = expect(client.put_raw(path, content, ctype), 201, what="upload library")
    return resp.body


def find_library(client: Client, realm: str, lib_id: str) -> dict | None:
    resp = expect(client.get(api(realm, "/libraries")), 200, what="list libraries")
    check(isinstance(resp.body, list), "library list is not an array")
    for row in resp.body:
        if isinstance(row, dict) and row.get("id") == lib_id:
            return row
    return None


# View helpers (document shape of docs/views.md, "The document")

PARAMS = {"assetId": {"baseType": "STRING", "default": "", "required": False}}


def node(node_id: str, widget: str, children=None, props=None, area: str = "UI") -> dict:
    """A widget node: {"Properties": {"Id", "Type", "Area", ...}, "Widgets": [...]}."""
    properties = {"Id": node_id, "Type": widget, "Area": area}
    properties.update(props or {})
    return {"Properties": properties, "Widgets": children or []}


def root_node(node_id: str, widget: str, children=None, props=None) -> dict:
    return node(node_id, widget, children, props, area="View")


def doc(root: dict, data=None, bindings=None, events=None, schema_version=1) -> dict:
    return {"schemaVersion": schema_version, "UI": root, "Data": data or {},
            "DataBindings": bindings or [], "Events": events or []}


def binding(bid: str, source: tuple, target: tuple) -> dict:
    """source and target are (area, id, property, baseType)."""
    sa, sid, sp, sbt = source
    ta, tid, tp, tbt = target
    return {"Id": bid, "SourceArea": sa, "SourceId": sid, "SourceProperty": sp, "SourceBaseType": sbt,
            "TargetArea": ta, "TargetId": tid, "TargetProperty": tp, "TargetBaseType": tbt}


def event(eid: str, trigger: tuple, handler: tuple) -> dict:
    """trigger is (area, id, event), handler is (area, id, service)."""
    ta, tid, te = trigger
    ha, hid, hs = handler
    return {"Id": eid, "TriggerArea": ta, "TriggerId": tid, "TriggerEvent": te,
            "HandlerArea": ha, "HandlerId": hid, "HandlerService": hs}


def valid_structure(ctx: Ctx) -> dict:
    """A structurally valid document (widgets need not exist at save time); use it with `parameters=PARAMS`."""
    return doc(
        root_node("root", f"{ctx.prefix}-any-container", [node("n1", f"{ctx.prefix}-any-leaf"),
                                                          node("n2", f"{ctx.prefix}-any-leaf")]),
        data={"Machines": {"Id": "ds1", "SourceType": "ASSET_QUERY", "Config": {"assetTypes": ["ThingAsset"]},
                           "AutoLoad": True, "LiveWebSocket": False, "RefreshIntervalSec": 0, "Parameters": {}}},
        bindings=[
            binding("b1", ("Data", "Machines", "rows", "DATATABLE"), ("UI", "n1", "rows", "DATATABLE")),
            binding("b2", ("View", "root", "assetId", "STRING"), ("UI", "n2", "title", "STRING")),
            binding("b3", ("Session", "Session", "username", "STRING"), ("UI", "n1", "title", "STRING")),
        ],
        events=[event("e1", ("UI", "n2", "Clicked"), ("Data", "Machines", "Execute"))],
    )


def view_body(name: str, content: dict | None = None, **extra) -> dict:
    body = {"name": name, "displayName": f"Test {name}"}
    if content is not None:
        body["content"] = content
    body.update(extra)
    return body


def create_view(ctx: Ctx, client: Client | None = None, realm: str = MASTER, name: str | None = None,
                  content: dict | None = None, **extra) -> dict:
    client = client or ctx.editor
    name = name or ctx.name("m")
    resp = expect(client.post(api(realm, "/views"), view_body(name, content, **extra)), 201, what="create view")
    check(isinstance(resp.body, dict) and resp.body.get("id"), "create view: no id in response")
    return resp.body


def get_view(client: Client, realm: str, mid: str) -> Response:
    return client.get(api(realm, f"/views/{mid}"))


def publish_view(client: Client, realm: str, view: dict, status: int = 200) -> Response:
    return expect(client.post(api(realm, f"/views/{view['id']}/publish"), {"revision": view["revision"]}),
                  status, what="publish view")


def page_with_widgets(ctx: Ctx, container: dict, leaf_names: list[str]) -> dict:
    return doc(root_node("root", container["name"], [node(f"n{i}", n) for i, n in enumerate(leaf_names, 1)]))


# ---------------------------------------------------------------------------------------------------------------
# info


def _permissions(client: Client) -> dict:
    resp = expect(client.get(api(MASTER, "/info")), 200, what=f"info as {client.label}")
    check(isinstance(resp.body, dict) and isinstance(resp.body.get("permissions"), dict),
          f"info has no permissions object: {resp.short()}")
    return resp.body["permissions"]


@test
def test_info_shape(ctx: Ctx):
    resp = expect(ctx.reader.get(api(MASTER, "/info")), 200)
    b = resp.body
    check(isinstance(b, dict), "info is not an object")
    check(b.get("name") == "view-studio", f"name is {b.get('name')!r}")
    check(isinstance(b.get("version"), str) and b["version"], "version is not a non-empty string")
    # The highest applied migration: V002__presentation on top of the V001__init baseline.
    check(b.get("schemaVersion") == 2, f"schemaVersion is {b.get('schemaVersion')!r}")
    check(b.get("realm") == MASTER, f"realm is {b.get('realm')!r}")
    limits = b.get("limits")
    check(isinstance(limits, dict), "limits missing")
    for key, value in EXPECTED_LIMITS.items():
        check(limits.get(key) == value, f"limits.{key} is {limits.get(key)!r}, expected {value}")
    check(set(b.get("permissions", {})) == {"read", "writeViews", "writeWidgets"},
          f"permissions keys are {sorted(b.get('permissions', {}))}")


@test
def test_info_permissions_reader(ctx: Ctx):
    p = _permissions(ctx.reader)
    check(p == {"read": True, "writeViews": False, "writeWidgets": False}, f"reader permissions {p}")


@test
def test_info_permissions_editor(ctx: Ctx):
    p = _permissions(ctx.editor)
    check(p == {"read": True, "writeViews": True, "writeWidgets": False}, f"editor permissions {p}")


@test
def test_info_permissions_admin(ctx: Ctx):
    p = _permissions(ctx.admin)
    check(p == {"read": True, "writeViews": True, "writeWidgets": True}, f"admin permissions {p}")


# ---------------------------------------------------------------------------------------------------------------
# authentication and roles


@test
def test_auth_no_token_rejected(ctx: Ctx):
    # Verified on 1.36.0: a request without a token reaches the JAX-RS role filter, which answers 403
    # ("role not allowed"); an invalid token is rejected by the Keycloak adapter with 401. The contract leaves the
    # platform codes open ("401, 403"), so a request without a token accepts both.
    paths = ["/info", "/widgets", "/views", "/libraries", "/importmap.json"]
    for path in paths:
        expect(ctx.anon.get(api(MASTER, path)), (401, 403), what=f"GET {path} without token")
    expect(ctx.anon.post(api(MASTER, "/widgets"), widget_body(ctx.name("w"))), (401, 403),
           what="POST /widgets without token")
    expect(ctx.anon.post(api(MASTER, "/views"), view_body(ctx.name("m"))), (401, 403),
           what="POST /views without token")
    bad = {"Authorization": "Bearer not.a.valid-token"}
    for path in paths:
        expect(ctx.anon.get(api(MASTER, path), headers=bad), 401, what=f"GET {path} with an invalid token")


@test
def test_auth_norole_403(ctx: Ctx):
    expect(ctx.norole.get(api(MASTER, "/widgets")), 403, what="GET /widgets as norole")
    for path in ["/info", "/views", "/libraries", "/importmap.json"]:
        expect(ctx.norole.get(api(MASTER, path)), 403, what=f"GET {path} as norole")


def _widget_library_writes_forbidden(ctx: Ctx, client: Client):
    w = published_widget(ctx)
    lib = upload_lib(ctx)
    wpath = api(MASTER, f"/widgets/{w['id']}")
    new_name = ctx.name("w")
    clone_name = ctx.name("w")
    calls = [
        ("POST /widgets", client.post(api(MASTER, "/widgets"), widget_body(new_name))),
        ("PUT draft", client.put(f"{wpath}/draft", {"revision": w["revision"], "displayName": "Hacked"})),
        ("publish", client.post(f"{wpath}/publish", {"revision": w["revision"]})),
        ("deprecate", client.post(f"{wpath}/deprecate", {"revision": w["revision"]})),
        ("clone", client.post(f"{wpath}/clone", {"name": clone_name})),
        ("DELETE widget", client.delete(wpath)),
        ("PUT library", client.put_raw(lib_path(MASTER, ctx.name("lib"), "1.0.0", "index.js"),
                                       esm_source("forbidden"), "text/javascript")),
        ("DELETE library", client.delete(api(MASTER, f"/libraries/{lib['id']}"))),
    ]
    for what, resp in calls:
        expect(resp, 403, what=f"{what} as {client.label}")
    after = expect(get_widget(ctx.admin, MASTER, w["id"]), 200, what="widget after forbidden writes").body
    check(after.get("revision") == w["revision"] and after.get("status") == "PUBLISHED"
          and after.get("displayName") == w["displayName"], "widget changed after forbidden writes")
    check(find_library(ctx.admin, MASTER, lib["id"]) is not None, "library vanished after forbidden DELETE")
    names = list_names(expect(ctx.admin.get(api(MASTER, "/widgets")), 200))
    check(new_name not in names and clone_name not in names, "a forbidden create or clone produced a widget")


@test
def test_auth_reader_widget_library_writes_403(ctx: Ctx):
    _widget_library_writes_forbidden(ctx, ctx.reader)


@test
def test_auth_editor_widget_library_writes_403(ctx: Ctx):
    _widget_library_writes_forbidden(ctx, ctx.editor)


@test
def test_auth_reader_view_writes_403(ctx: Ctx):
    m = create_view(ctx)
    mpath = api(MASTER, f"/views/{m['id']}")
    new_name, clone_name = ctx.name("m"), ctx.name("m")
    calls = [
        ("POST /views", ctx.reader.post(api(MASTER, "/views"), view_body(new_name))),
        ("PUT", ctx.reader.put(mpath, {"revision": m["revision"], "displayName": "Hacked"})),
        ("publish", ctx.reader.post(f"{mpath}/publish", {"revision": m["revision"]})),
        ("clone", ctx.reader.post(f"{mpath}/clone", {"name": clone_name})),
        ("DELETE", ctx.reader.delete(mpath)),
    ]
    for what, resp in calls:
        expect(resp, 403, what=f"{what} as reader")
    after = expect(get_view(ctx.editor, MASTER, m["id"]), 200).body
    check(after.get("revision") == m["revision"] and after.get("displayName") == m["displayName"],
          "view changed after forbidden writes")
    names = list_names(expect(ctx.editor.get(api(MASTER, "/views")), 200))
    check(new_name not in names and clone_name not in names, "a forbidden create or clone produced a view")


@test
def test_auth_editor_can_create_view(ctx: Ctx):
    name = ctx.name("m")
    resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(name)), 201)
    check(resp.body.get("name") == name and resp.body.get("createdBy"), f"unexpected body {resp.short()}")


# ---------------------------------------------------------------------------------------------------------------
# realm isolation


@test
def test_iso_other_realm_info(ctx: Ctx):
    b = expect(ctx.other.get(api(OTHER, "/info")), 200).body
    check(b.get("realm") == OTHER, f"realm is {b.get('realm')!r}")
    check(b.get("permissions") == {"read": True, "writeViews": True, "writeWidgets": True},
          f"permissions {b.get('permissions')}")


@test
def test_iso_other_realm_admin_rejected_on_master(ctx: Ctx):
    w = published_widget(ctx)
    m = create_view(ctx)
    o = ctx.other
    wpath = api(MASTER, f"/widgets/{w['id']}")
    mpath = api(MASTER, f"/views/{m['id']}")
    calls = [
        ("GET info", o.get(api(MASTER, "/info"))),
        ("list widgets", o.get(api(MASTER, "/widgets"))),
        ("GET widget", o.get(wpath)),
        ("GET module.js", o.get(f"{wpath}/module.js")),
        ("POST widget", o.post(api(MASTER, "/widgets"), widget_body(ctx.name("w")))),
        ("PUT draft", o.put(f"{wpath}/draft", {"revision": w["revision"], "displayName": "Hacked"})),
        ("publish", o.post(f"{wpath}/publish", {"revision": w["revision"]})),
        ("DELETE widget", o.delete(wpath)),
        ("list views", o.get(api(MASTER, "/views"))),
        ("GET view", o.get(mpath)),
        ("PUT view", o.put(mpath, {"revision": m["revision"], "displayName": "Hacked"})),
        ("DELETE view", o.delete(mpath)),
        ("list libraries", o.get(api(MASTER, "/libraries"))),
        ("import map", o.get(api(MASTER, "/importmap.json"))),
        ("PUT library", o.put_raw(lib_path(MASTER, ctx.name("lib"), "1.0.0", "index.js"),
                                  esm_source("x"), "text/javascript")),
    ]
    for what, resp in calls:
        expect(resp, REALM_REJECTED, what=f"{what} under /api/master as other-realm admin")
    after = expect(get_widget(ctx.admin, MASTER, w["id"]), 200).body
    check(after.get("revision") == w["revision"], "master widget changed by an other-realm user")
    expect(get_view(ctx.editor, MASTER, m["id"]), 200, what="master view still exists")


@test
def test_iso_master_user_rejected_on_other_realm(ctx: Ctx):
    for client in (ctx.admin, ctx.reader):
        calls = [
            ("GET info", client.get(api(OTHER, "/info"))),
            ("list widgets", client.get(api(OTHER, "/widgets"))),
            ("POST widget", client.post(api(OTHER, "/widgets"), widget_body(ctx.name("w")))),
            ("list views", client.get(api(OTHER, "/views"))),
            ("POST view", client.post(api(OTHER, "/views"), view_body(ctx.name("m")))),
            ("list libraries", client.get(api(OTHER, "/libraries"))),
            ("PUT library", client.put_raw(lib_path(OTHER, ctx.name("lib"), "1.0.0", "index.js"),
                                           esm_source("x"), "text/javascript")),
        ]
        for what, resp in calls:
            expect(resp, REALM_REJECTED, what=f"{what} under /api/{OTHER} as {client.label}")


@test
def test_iso_super_user_token_is_bound_to_master(ctx: Ctx):
    # Verified platform behaviour: the path realm selects the Keycloak realm that validates the token.
    expect(ctx.su.get(api(OTHER, "/widgets")), REALM_REJECTED, what=f"super user under /api/{OTHER}")
    expect(ctx.su.get(api(MASTER, "/info")), 200, what="super user under /api/master")


@test
def test_iso_realm_header_cannot_switch_realm(ctx: Ctx):
    hdr = {"Realm": OTHER}
    expect(ctx.admin.get(api(MASTER, "/widgets"), headers=hdr), REALM_REJECTED,
           what=f"master token, /api/master path, Realm: {OTHER} header")
    expect(ctx.admin.get("/api/view-studio/widgets", headers=hdr), REALM_REJECTED,
           what=f"master token, no realm in path, Realm: {OTHER} header")


# ---------------------------------------------------------------------------------------------------------------
# A super user on another realm (`?targetRealm=`); everybody else is refused


def with_target(path: str, realm: str) -> str:
    """`path` with `targetRealm=<realm>` added to its query."""
    return f"{path}{'&' if '?' in path else '?'}targetRealm={urllib.parse.quote(realm, safe='')}"


@test
def test_target_realm_super_user_info(ctx: Ctx):
    b = expect(ctx.su.get(with_target(api(MASTER, "/info"), OTHER)), 200, what="info of the other realm as super user").body
    check(b.get("realm") == OTHER, f"realm is {b.get('realm')!r}")
    check(b.get("permissions") == {"read": True, "writeViews": True, "writeWidgets": True},
          f"super user permissions on the other realm {b.get('permissions')}")
    # Naming the path realm is a no-op, for everybody.
    b = expect(ctx.su.get(with_target(api(MASTER, "/info"), MASTER)), 200, what="targetRealm = path realm").body
    check(b.get("realm") == MASTER, f"realm is {b.get('realm')!r}")
    b = expect(ctx.reader.get(with_target(api(MASTER, "/info"), MASTER)), 200, what="reader, targetRealm = path realm").body
    check(b.get("realm") == MASTER and b.get("permissions", {}).get("writeViews") is False, f"reader info {b!r}")


@test
def test_target_realm_super_user_works_on_other_realm(ctx: Ctx):
    su = ctx.su
    name = ctx.name("w")
    resp = expect(su.post(with_target(api(MASTER, "/widgets"), OTHER), widget_body(name)), 201,
                  what="create an other-realm widget as super user")
    w = resp.body
    loc = resp.header("location") or ""
    check(f"/api/{MASTER}/view-studio/widgets/{w['id']}" in loc and loc.endswith(f"?targetRealm={OTHER}"),
          f"Location header is {loc!r}")
    check(w.get("realm") in (None, OTHER), f"widget realm {w.get('realm')!r}")
    # The audit fields name the real user: the super user, not a user of the other realm.
    mine = create_widget(ctx, ctx.other, OTHER)
    check(isinstance(w.get("createdBy"), str) and w["createdBy"] and w["createdBy"] != mine.get("createdBy"),
          f"createdBy {w.get('createdBy')!r} (other-realm admin: {mine.get('createdBy')!r})")
    # The widget is in the other realm (its own users see it) and not in master.
    check(name in list_names(expect(ctx.other.get(api(OTHER, "/widgets")), 200)), "other-realm admin does not see it")
    check(name in list_names(expect(su.get(with_target(api(MASTER, "/widgets"), OTHER)), 200)), "super user list of the other realm")
    check(name not in list_names(expect(su.get(api(MASTER, "/widgets")), 200)), "master list shows an other-realm widget")
    expect(su.get(api(MASTER, f"/widgets/{w['id']}")), 404, "NOT_FOUND", what="other-realm id without targetRealm")
    # Writes: draft, publish, module.js of the target realm.
    w = expect(su.put(with_target(api(MASTER, f"/widgets/{w['id']}/draft"), OTHER),
                      {"revision": w["revision"], "displayName": "Edited by super user"}), 200, what="draft").body
    w = publish_widget_target(su, OTHER, w)
    expect(su.get(with_target(api(MASTER, f"/widgets/{w['id']}/module.js"), OTHER)), 200, what="module.js of the other realm")
    # A library of the target realm: its url and the import map carry the parameter, and work as they are.
    pkg = ctx.name("lib")
    lib = expect(su.put_raw(with_target(lib_path(MASTER, pkg, "1.0.0", "index.js"), OTHER), esm_source(pkg),
                            "text/javascript"), 201, what="upload an other-realm library as super user").body
    url = lib.get("url") or ""
    check(url.startswith(f"/api/{MASTER}/view-studio/libs/") and url.endswith(f"targetRealm={OTHER}"), f"library url {url!r}")
    expect(su.get(url), 200, what="library url as given")
    imports = (expect(su.get(with_target(api(MASTER, "/importmap.json"), OTHER)), 200).body or {}).get("imports") or {}
    urls = [v for k, v in imports.items() if k == pkg or k.startswith(pkg + "@") or k.startswith(pkg + "/")]
    check(urls and all(u.endswith(f"targetRealm={OTHER}") for u in urls), f"import map urls {urls}")
    check(pkg in [r.get("packageName") for r in expect(ctx.other.get(api(OTHER, "/libraries")), 200).body],
          "other-realm admin does not see the library")


def publish_widget_target(client: Client, realm: str, widget: dict) -> dict:
    resp = expect(client.post(with_target(api(MASTER, f"/widgets/{widget['id']}/publish"), realm),
                              {"revision": widget["revision"]}), 200, what="publish widget on a target realm")
    return resp.body


@test
def test_target_realm_refused_for_everybody_else(ctx: Ctx):
    # Same answer whether the realm exists or not: nothing about other realms is revealed. A caller who lacks the
    # endpoint's own role (R, W or A, docs/api.md "Roles") is refused by the platform's role check
    # first: 403 with the platform's own body ("Access forbidden: role not allowed"), before the extension runs. Every
    # other refusal is the extension's 403 FORBIDDEN error body.
    users = [(ctx.admin, MASTER, "RWA"), (ctx.editor, MASTER, "RW"), (ctx.reader, MASTER, "R"), (ctx.other, OTHER, "RWA")]
    admin_of = {MASTER: ctx.admin, OTHER: ctx.other}
    for client, own, roles in users:
        for realm in ({MASTER, OTHER} - {own}) | {f"{ctx.prefix}-no-such-realm"}:
            name = ctx.name("w")
            calls = [  # (what, role the endpoint needs, answer)
                ("GET info", "R", client.get(with_target(api(own, "/info"), realm))),
                ("list widgets", "R", client.get(with_target(api(own, "/widgets"), realm))),
                ("POST widget", "A", client.post(with_target(api(own, "/widgets"), realm), widget_body(name))),
                ("list views", "R", client.get(with_target(api(own, "/views"), realm))),
                ("import map", "R", client.get(with_target(api(own, "/importmap.json"), realm))),
                ("menus effective", "R", client.get(with_target(api(own, "/menus/main/effective"), realm))),
                ("localization effective", "R", client.get(with_target(api(own, "/localization/effective"), realm))),
                ("export plan", "W", client.post(with_target(api(own, "/export/plan"), realm), {"roots": []})),
                ("import plan", "W", client.post_raw(with_target(api(own, "/import/plan"), realm), b"PK",
                                                     "application/zip")),
            ]
            for what, needs, resp in calls:
                label = f"{what} as {client.label} naming {realm}"
                if needs not in roles:
                    # The platform's role check answers first; its body is not ours. Only the status is checked.
                    expect(resp, 403, what=f"{label} (caller lacks the endpoint's role)")
                    continue
                expect(resp, 403, "FORBIDDEN", what=label)
                check(isinstance(resp.body, dict) and resp.body.get("message") == "Only a super user may name a target realm",
                      f"{label}: {resp.short()}")
            # Nothing was created, neither in the caller's realm nor in the realm it named.
            check(name not in list_names(expect(client.get(api(own, "/widgets")), 200)), f"{client.label} created {name}")
            if realm in admin_of:
                check(name not in list_names(expect(admin_of[realm].get(api(realm, "/widgets")), 200)),
                      f"{client.label} created {name} in {realm}")
    # The anonymous request never gets that far.
    expect(ctx.anon.get(with_target(api(MASTER, "/info"), OTHER)), REALM_REJECTED, what="anonymous")


@test
def test_target_realm_malformed_or_unknown(ctx: Ctx):
    for client in (ctx.su, ctx.reader):
        for raw in ("a%2Fb", "", "x%20y", "a" * 256):
            resp = expect(client.get(f"{api(MASTER, '/info')}?targetRealm={raw}"), 400, "VALIDATION_FAILED",
                          what=f"targetRealm={raw[:20]!r} as {client.label}")
            expect_detail_path_equals(resp, "targetRealm", what="malformed targetRealm")
        resp = expect(client.get(f"{api(MASTER, '/info')}?targetRealm={OTHER}&targetRealm={MASTER}"), 400,
                      "VALIDATION_FAILED", what=f"targetRealm twice as {client.label}")
        expect_detail_path_equals(resp, "targetRealm", what="targetRealm twice")
    # A super user naming a realm that does not exist: the platform's realm check refuses it (403 on 1.36.0).
    expect(ctx.su.get(with_target(api(MASTER, "/widgets"), f"{ctx.prefix}-no-such-realm")), 403,
           what="super user, unknown realm")


@test
def test_target_realm_export_and_import_on_other_realm(ctx: Ctx):
    # A view of the other realm, exported and planned for import by the super user through master.
    m = create_view(ctx, ctx.other, OTHER)
    roots = [{"kind": "view", "name": m["name"]}]
    plan = expect(ctx.su.post(with_target(api(MASTER, "/export/plan"), OTHER), {"roots": roots}), 200,
                  what="export plan of the other realm as super user").body
    check(("view", m["name"]) in {(i["kind"], i["name"]) for i in plan.get("items") or []}, f"plan {plan!r}")
    # Without the parameter the view is not found in master.
    expect(ctx.su.post(api(MASTER, "/export/plan"), {"roots": roots}), 400, "VALIDATION_FAILED",
           what="other-realm view without targetRealm")
    resp = expect(ctx.su.post(with_target(api(MASTER, "/export"), OTHER), {"roots": roots, "name": f"{ctx.prefix}-x"}), 200,
                  what="export of the other realm as super user")
    bundle = resp.raw
    check(bundle[:2] == b"PK", "the export is not a ZIP")
    plan = expect(ctx.su.post_raw(with_target(api(MASTER, "/import/plan?mode=skip"), OTHER), bundle, "application/zip"),
                  200, what="import plan into the other realm as super user").body
    actions = {(i.get("kind"), i.get("name")): i.get("action") for i in plan.get("items") or []}
    check(actions.get(("view", m["name"])) == "SAME", f"the view exists in the other realm unchanged: {actions}")
    plan = expect(ctx.su.post_raw(api(MASTER, "/import/plan?mode=skip"), bundle, "application/zip"), 200,
                  what="import plan into master").body
    actions = {(i.get("kind"), i.get("name")): i.get("action") for i in plan.get("items") or []}
    check(actions.get(("view", m["name"])) == "CREATE", f"master does not have the view: {actions}")


@test
def test_iso_foreign_id_answers_not_found(ctx: Ctx):
    fw = published_widget(ctx, ctx.other, OTHER)
    fm = create_view(ctx, ctx.other, OTHER)
    wpath = api(MASTER, f"/widgets/{fw['id']}")
    mpath = api(MASTER, f"/views/{fm['id']}")
    for client in (ctx.admin, ctx.su):
        calls = [
            ("GET widget", client.get(wpath)),
            ("PUT draft", client.put(f"{wpath}/draft", {"revision": fw["revision"], "displayName": "Hacked"})),
            ("publish", client.post(f"{wpath}/publish", {"revision": fw["revision"]})),
            ("clone", client.post(f"{wpath}/clone", {"name": ctx.name("w")})),
            ("DELETE", client.delete(wpath)),
            ("module.js", client.get(f"{wpath}/module.js")),
            ("style.css", client.get(f"{wpath}/style.css")),
            ("GET view", client.get(mpath)),
            ("PUT view", client.put(mpath, {"revision": fm["revision"], "displayName": "Hacked"})),
            ("publish view", client.post(f"{mpath}/publish", {"revision": fm["revision"]})),
            ("clone view", client.post(f"{mpath}/clone", {"name": ctx.name("m")})),
            ("DELETE view", client.delete(mpath)),
        ]
        for what, resp in calls:
            expect(resp, 404, "NOT_FOUND", what=f"{what} of an other-realm id under /api/master as {client.label}")
    after = expect(get_widget(ctx.other, OTHER, fw["id"]), 200, what="other-realm widget still there").body
    check(after.get("revision") == fw["revision"] and after.get("version") == 1, "other-realm widget was changed")
    after_m = expect(get_view(ctx.other, OTHER, fm["id"]), 200, what="other-realm view still there").body
    check(after_m.get("revision") == fm["revision"], "other-realm view was changed")


@test
def test_iso_same_name_in_both_realms(ctx: Ctx):
    name = ctx.name("w")
    a = create_widget(ctx, ctx.admin, MASTER, name)
    b = create_widget(ctx, ctx.other, OTHER, name)
    check(a["id"] != b["id"], "both realms returned the same id")
    check(a.get("realm") == MASTER and b.get("realm") == OTHER, f"realms are {a.get('realm')}, {b.get('realm')}")
    mname = ctx.name("m")
    create_view(ctx, ctx.editor, MASTER, mname)
    create_view(ctx, ctx.other, OTHER, mname)


@test
def test_iso_lists_hide_other_realm(ctx: Ctx):
    wm = published_widget(ctx, ctx.admin, MASTER)
    wo = published_widget(ctx, ctx.other, OTHER)
    mm = create_view(ctx, ctx.editor, MASTER)
    mo = create_view(ctx, ctx.other, OTHER)
    for client, realm, own, foreign, coll in [
        (ctx.admin, MASTER, wm, wo, "/widgets"), (ctx.reader, MASTER, wm, wo, "/widgets"),
        (ctx.other, OTHER, wo, wm, "/widgets"),
        (ctx.editor, MASTER, mm, mo, "/views"), (ctx.other, OTHER, mo, mm, "/views"),
    ]:
        rows = expect(client.get(api(realm, coll)), 200, what=f"list {coll} in {realm}").body
        check(isinstance(rows, list), f"{coll} list is not an array")
        ids = {r.get("id") for r in rows}
        check(own["id"] in ids, f"{coll} in {realm} as {client.label} misses its own row")
        check(foreign["id"] not in ids, f"{coll} in {realm} as {client.label} shows a row of the other realm")
        bad = [r.get("name") for r in rows if r.get("realm") != realm]
        check(not bad, f"{coll} in {realm} contains rows of another realm: {bad[:5]}")


@test
def test_iso_import_map_and_libraries_per_realm(ctx: Ctx):
    pkg = ctx.name("lib")
    lib = upload_lib(ctx, ctx.other, OTHER, pkg)
    imap = expect(ctx.admin.get(api(MASTER, "/importmap.json")), 200).body
    keys = list(imap.get("imports", {})) + list(imap.get("styles", {}))
    check(not any(k == pkg or k.startswith(pkg + "@") for k in keys), "master import map lists an other-realm library")
    other_map = expect(ctx.other.get(api(OTHER, "/importmap.json")), 200).body
    check(pkg in other_map.get("imports", {}), "other-realm import map misses its own library")
    rows = expect(ctx.admin.get(api(MASTER, "/libraries")), 200).body
    check(all(r.get("packageName") != pkg for r in rows), "master library list shows an other-realm library")
    expect(ctx.admin.get(api(MASTER, f"/libs/{pkg}/1.0.0/index.js")), 404, what="download other-realm lib via master")
    expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}")), 404, "NOT_FOUND",
           what="delete other-realm library via master")
    check(find_library(ctx.other, OTHER, lib["id"]) is not None, "other-realm library was deleted")


# ---------------------------------------------------------------------------------------------------------------
# widgets: happy path


@test
def test_widget_create_draft(ctx: Ctx):
    name = ctx.name("w")
    body = widget_body(name)
    resp = expect(ctx.admin.post(api(MASTER, "/widgets"), body), 201)
    w = resp.body
    check((resp.header("location") or "").endswith(f"/widgets/{w.get('id')}"),
          f"Location header is {resp.header('location')!r}")
    expected = {"realm": MASTER, "name": name, "displayName": body["displayName"], "category": "Tests",
                "isBuiltin": False, "isContainer": False, "version": 0, "status": "DRAFT", "revision": 1,
                "hasDraft": True}
    for key, value in expected.items():
        check(w.get(key) == value, f"{key} is {w.get(key)!r}, expected {value!r}")
    check(w.get("dependencies", []) == [], f"dependencies {w.get('dependencies')!r}")
    for key in ("createdAt", "updatedAt", "createdBy", "updatedBy"):
        check(w.get(key), f"{key} missing")
    check("published" not in w and "publishedAt" not in w, "unpublished widget has published fields")
    draft = w.get("draft")
    check(isinstance(draft, dict), "admin does not see the draft")
    check(draft.get("code") == body["code"] and draft.get("manifest") == body["manifest"], "draft differs from input")


@test
def test_widget_list_visibility(ctx: Ctx):
    w = create_widget(ctx)
    admin_rows = expect(ctx.admin.get(api(MASTER, f"/widgets?q={w['name']}")), 200).body
    check(isinstance(admin_rows, list) and w["id"] in [r.get("id") for r in admin_rows],
          f"admin list for q={w['name']} misses the draft: {list_names_safe(admin_rows)}")
    for row in admin_rows:
        check(not ({"draft", "published", "code"} & set(row)), "list rows contain code fields")
    upper = expect(ctx.admin.get(api(MASTER, f"/widgets?q={w['name'].upper()}")), 200).body
    check(w["id"] in [r.get("id") for r in upper], "q is not case insensitive")
    reader_rows = expect(ctx.reader.get(api(MASTER, "/widgets")), 200).body
    check(isinstance(reader_rows, list), "reader list is not an array")
    check(w["id"] not in [r.get("id") for r in reader_rows], "reader sees an unpublished widget")
    check(all(r.get("version", 0) > 0 for r in reader_rows), "reader list contains version 0 rows")


def list_names_safe(rows) -> list:
    return [r.get("name") for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


@test
def test_widget_list_ordered_by_name(ctx: Ctx):
    for suffix in ("c", "a", "b"):
        create_widget(ctx, name=f"{ctx.prefix}-order-{suffix}{random.randint(100, 999)}")
    rows = expect(ctx.admin.get(api(MASTER, f"/widgets?q={ctx.prefix}-order-")), 200).body
    names = list_names_safe(rows)
    check(len(names) >= 3 and names == sorted(names), f"list not ordered by name: {names}")


@test
def test_widget_reader_404_before_publish(ctx: Ctx):
    w = create_widget(ctx)
    expect(get_widget(ctx.reader, MASTER, w["id"]), 404, "NOT_FOUND", what="reader GET unpublished")
    expect(ctx.reader.get(api(MASTER, f"/widgets/{w['id']}/module.js")), 404, "NOT_FOUND",
           what="reader module.js unpublished")
    expect(ctx.admin.get(api(MASTER, f"/widgets/{w['id']}/module.js")), 404, "NOT_FOUND",
           what="admin module.js unpublished")


@test
def test_widget_draft_save_and_stale_revision(ctx: Ctx):
    w = create_widget(ctx)
    path = api(MASTER, f"/widgets/{w['id']}/draft")
    r = expect(ctx.admin.put(path, {"revision": 1, "displayName": "Renamed"}), 200, what="save draft").body
    check(r.get("revision") == 2 and r.get("displayName") == "Renamed", f"after save: {r.get('revision')}, "
                                                                         f"{r.get('displayName')!r}")
    check(r.get("draft", {}).get("code") == w["draft"]["code"], "absent code was not left unchanged")
    expect(ctx.admin.put(path, {"revision": 1, "displayName": "Stale"}), 409, "CONFLICT", what="stale save")
    after = expect(get_widget(ctx.admin, MASTER, w["id"]), 200).body
    check(after.get("revision") == 2 and after.get("displayName") == "Renamed", "stale save changed the widget")


@test
def test_widget_publish_and_module_js(ctx: Ctx):
    css = ".root { color: red; }\n"
    w = create_widget(ctx, css=css)
    p = publish_widget(ctx.admin, MASTER, w)
    check(p.get("version") == 1 and p.get("status") == "PUBLISHED", f"version {p.get('version')}, "
                                                                     f"status {p.get('status')}")
    pub = p.get("published") or {}
    check(pub.get("code") == w["draft"]["code"] and pub.get("manifest") == w["draft"]["manifest"]
          and pub.get("css") == css, "published differs from the draft")
    check(p.get("publishedAt") and p.get("publishedBy"), "publishedAt or publishedBy missing")
    resp = expect(ctx.reader.get(api(MASTER, f"/widgets/{w['id']}/module.js")), 200, what="module.js")
    mod = resp.raw
    ctype = (resp.header("content-type") or "").lower()
    check(ctype.startswith("text/javascript") and "charset=utf-8" in ctype, f"module.js Content-Type {ctype!r}")
    check(mod == w["draft"]["code"].encode("utf-8"), "module.js body differs from the published code")
    etag = resp.header("etag")
    check(etag == f'"{w["id"]}-1"', f"module.js ETag is {etag!r}")
    expect(ctx.reader.get_if_none_match(api(MASTER, f"/widgets/{w['id']}/module.js"), etag), 304,
           what="module.js with If-None-Match")
    st = expect(ctx.reader.get(api(MASTER, f"/widgets/{w['id']}/style.css")), 200, what="style.css")
    check((st.header("content-type") or "").lower().startswith("text/css"), "style.css Content-Type")
    check(st.raw == css.encode("utf-8"), "style.css body differs")
    seen = expect(get_widget(ctx.reader, MASTER, w["id"]), 200, what="reader GET after publish").body
    check("draft" not in seen, "reader sees the draft")
    check(seen.get("version") == 1 and (seen.get("published") or {}).get("code") == w["draft"]["code"],
          "reader does not see the published code")
    rows = expect(ctx.reader.get(api(MASTER, f"/widgets?q={w['name']}")), 200).body
    check(w["id"] in [r.get("id") for r in rows], "reader list misses the published widget")


@test
def test_widget_style_css_empty_when_none(ctx: Ctx):
    w = published_widget(ctx)
    st = expect(ctx.reader.get(api(MASTER, f"/widgets/{w['id']}/style.css")), 200, what="style.css")
    check(st.raw == b"", f"style.css is not empty: {st.short()}")


@test
def test_widget_draft_save_does_not_change_module(ctx: Ctx):
    name = ctx.name("w")
    man = make_manifest(name)
    code1, code2 = make_code(man, marker="first"), make_code(man, marker="second")
    w = published_widget(ctx, name=name, man=man, code=code1)
    mpath = api(MASTER, f"/widgets/{w['id']}/module.js")
    saved = expect(ctx.admin.put(api(MASTER, f"/widgets/{w['id']}/draft"),
                                 {"revision": w["revision"], "code": code2}), 200, what="save draft").body
    r = expect(ctx.reader.get(mpath), 200)
    check(r.raw == code1.encode() and r.header("etag") == f'"{w["id"]}-1"', "module.js changed on draft save")
    check((get_widget(ctx.reader, MASTER, w["id"]).body or {}).get("published", {}).get("code") == code1,
          "published code changed on draft save")
    p2 = publish_widget(ctx.admin, MASTER, saved)
    check(p2.get("version") == 2, f"version after second publish is {p2.get('version')}")
    r2 = expect(ctx.reader.get(mpath), 200)
    check(r2.raw == code2.encode() and r2.header("etag") == f'"{w["id"]}-2"', "module.js not updated by publish")
    expect(ctx.reader.get_if_none_match(mpath, f'"{w["id"]}-1"'), 200, what="old ETag after republish")


@test
def test_widget_clone_rewrites_manifest_name(ctx: Ctx):
    src = published_widget(ctx)
    new_name = ctx.name("w")
    resp = expect(ctx.admin.post(api(MASTER, f"/widgets/{src['id']}/clone"),
                                 {"name": new_name, "displayName": "Clone"}), 201, what="clone")
    c = resp.body
    check((resp.header("location") or "").endswith(f"/widgets/{c.get('id')}"), "clone Location header")
    check(c.get("id") != src["id"] and c.get("name") == new_name, "clone id or name wrong")
    check(c.get("version") == 0 and c.get("isBuiltin") is False and c.get("status") == "DRAFT",
          f"clone version {c.get('version')}, isBuiltin {c.get('isBuiltin')}, status {c.get('status')}")
    check(c.get("displayName") == "Clone", f"clone displayName {c.get('displayName')!r}")
    check((c.get("draft") or {}).get("manifest", {}).get("name") == new_name, "clone manifest.name not rewritten")
    check((c.get("draft") or {}).get("manifest", {}).get("displayName") == "Clone",
          f"clone manifest.displayName {(c.get('draft') or {}).get('manifest', {}).get('displayName')!r}")
    stored = expect(get_widget(ctx.admin, MASTER, c["id"]), 200, what="GET clone").body
    check(stored.get("displayName") == "Clone" and stored["draft"]["manifest"].get("displayName") == "Clone",
          f"stored clone displayName {stored.get('displayName')!r}, "
          f"manifest.displayName {stored['draft']['manifest'].get('displayName')!r}")
    orig = expect(get_widget(ctx.admin, MASTER, src["id"]), 200).body
    check(orig.get("name") == src["name"] and orig["draft"]["manifest"]["name"] == src["name"], "source changed")
    check(orig.get("displayName") == src["displayName"]
          and orig["draft"]["manifest"].get("displayName") == f"Test {src['name']}", "source displayName changed")


@test
def test_widget_deprecate(ctx: Ctx):
    w = create_widget(ctx)
    expect(ctx.admin.post(api(MASTER, f"/widgets/{w['id']}/deprecate"), {"revision": w["revision"]}), 409,
           "CONFLICT", what="deprecate a never published widget")
    p = publish_widget(ctx.admin, MASTER, w)
    d = expect(ctx.admin.post(api(MASTER, f"/widgets/{w['id']}/deprecate"), {"revision": p["revision"]}), 200,
               what="deprecate").body
    check(d.get("status") == "DEPRECATED" and d.get("version") == 1, f"status {d.get('status')}, "
                                                                     f"version {d.get('version')}")


@test
def test_widget_delete(ctx: Ctx):
    w = published_widget(ctx)
    expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 204, what="delete")
    expect(get_widget(ctx.admin, MASTER, w["id"]), 404, "NOT_FOUND", what="GET after delete")
    expect(ctx.reader.get(api(MASTER, f"/widgets/{w['id']}/module.js")), 404, "NOT_FOUND", what="module after delete")
    expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 404, "NOT_FOUND", what="second delete")


# ---------------------------------------------------------------------------------------------------------------
# widget validation


def _post_invalid_widget(ctx: Ctx, body: dict, *parts: str, status: int = 400, error: str = "VALIDATION_FAILED"):
    resp = expect(ctx.admin.post(api(MASTER, "/widgets"), body), status, error, what="create invalid widget")
    if status == 400:
        expect_details(resp, *parts)
    return resp


def _body_with_props(ctx: Ctx, props: dict, **manifest_extra) -> dict:
    name = ctx.name("w")
    return widget_body(name, man=make_manifest(name, props=props, **manifest_extra))


@test
def test_wval_bad_name(ctx: Ctx):
    for bad in ["Bad_Name", "ab", "-abc", "1abc", "a" * 64]:
        man = make_manifest(bad)
        _post_invalid_widget(ctx, widget_body(bad, man=man), "name")


@test
def test_wval_duplicate_name(ctx: Ctx):
    w = create_widget(ctx)
    expect(ctx.admin.post(api(MASTER, "/widgets"), widget_body(w["name"])), 409, "CONFLICT", what="duplicate")


@test
def test_wval_unknown_body_property(ctx: Ctx):
    body = widget_body(ctx.name("w"))
    body["bogusField"] = 1
    _post_invalid_widget(ctx, body, "bogusField")
    w = create_widget(ctx)
    resp = expect(ctx.admin.put(api(MASTER, f"/widgets/{w['id']}/draft"), {"revision": 1, "bogusField": 1}), 400,
                  "VALIDATION_FAILED", what="draft save with unknown property")
    expect_details(resp, "bogusField")


@test
def test_wval_manifest_name_mismatch(ctx: Ctx):
    name = ctx.name("w")
    _post_invalid_widget(ctx, widget_body(name, man=make_manifest(name + "-other")), "manifest", "name")
    w = create_widget(ctx)
    resp = expect(ctx.admin.put(api(MASTER, f"/widgets/{w['id']}/draft"),
                                {"revision": 1, "manifest": make_manifest(w["name"] + "-x")}), 400,
                  "VALIDATION_FAILED", what="draft save with mismatching manifest name")
    expect_details(resp, "manifest", "name")


@test
def test_wval_unknown_base_type(ctx: Ctx):
    resp = _post_invalid_widget(ctx, _body_with_props(ctx, {"badProp": {"baseType": "TEXT"}}), "manifest", "badProp")
    expect_detail_path_equals(resp, "manifest.properties.badProp.baseType", what="unknown base type")


@test
def test_wval_default_does_not_match_base_type(ctx: Ctx):
    resp = _post_invalid_widget(ctx, _body_with_props(ctx, {"badProp": {"baseType": "NUMBER", "defaultValue": "abc"}}),
                                "manifest", "badProp")
    expect_detail_path_equals(resp, "manifest.properties.badProp.defaultValue", what="defaultValue mismatch")


@test
def test_wval_datatable_default_value(ctx: Ctx):
    # The documented DATATABLE default is an array of rows; the object form {columns, rows} is accepted too.
    for ok in ([], [{"machine": "M1", "pressure": 0.8}], {"columns": [{"name": "pressure", "baseType": "NUMBER"}], "rows": []}):
        name = ctx.name("w")
        man = make_manifest(name, props={"rows": {"baseType": "DATATABLE", "defaultValue": ok}})
        expect(ctx.admin.post(api(MASTER, "/widgets"), widget_body(name, man=man)), 201,
               what=f"DATATABLE defaultValue {json.dumps(ok)}")
    for bad in ("rows", [1, 2], {"rows": []}):
        resp = _post_invalid_widget(ctx, _body_with_props(ctx, {"rows": {"baseType": "DATATABLE", "defaultValue": bad}}),
                                    "manifest", "rows")
        expect_detail_path_equals(resp, "manifest.properties.rows.defaultValue",
                                  what=f"DATATABLE defaultValue {json.dumps(bad)}")


@test
def test_wval_bad_binding_flag(ctx: Ctx):
    resp = _post_invalid_widget(ctx, _body_with_props(ctx, {"badProp": {"baseType": "STRING", "isBindingTarget": "yes",
                                                                        "isBindingSource": 1}}),
                                "manifest", "badProp")
    expect_detail_path_equals(resp, "manifest.properties.badProp.isBindingTarget", what="isBindingTarget")
    expect_detail_path_equals(resp, "manifest.properties.badProp.isBindingSource", what="isBindingSource")


@test
def test_wval_localizable_on_number(ctx: Ctx):
    _post_invalid_widget(ctx, _body_with_props(ctx, {"badProp": {"baseType": "NUMBER", "localizable": True}}),
                         "manifest", "badProp")


@test
def test_wval_flex_container_on_non_container(ctx: Ctx):
    name = ctx.name("w")
    resp = _post_invalid_widget(ctx, widget_body(name, man=make_manifest(name, container=False, flex=True)),
                                "manifest", "isFlexContainer")
    expect_detail_path_equals(resp, "manifest.isFlexContainer", what="isFlexContainer without isContainer")
    # Control: a container may be a flex container or not.
    for flex in (True, False):
        name = ctx.name("w")
        expect(ctx.admin.post(api(MASTER, "/widgets"),
                              widget_body(name, man=make_manifest(name, container=True, flex=flex))), 201,
               what=f"container with isFlexContainer {flex}")


@test
def test_wval_property_definition_keys_documented_only(ctx: Ctx):
    # The property keys `type` and `default` are not part of the property definition: unknown members.
    resp = _post_invalid_widget(ctx, _body_with_props(ctx, {"badProp": {"type": "STRING", "default": "x"}}),
                                "manifest", "badProp")
    expect_detail_path_equals(resp, "manifest.properties.badProp.type", what="old key type")
    expect_detail_path_equals(resp, "manifest.properties.badProp.baseType", what="baseType required")


@test
def test_wval_too_many_events(ctx: Ctx):
    name = ctx.name("w")
    events = [f"Event{i}" for i in range(51)]
    _post_invalid_widget(ctx, widget_body(name, man=make_manifest(name, events=events)), "manifest", "events")
    name = ctx.name("w")
    resp = _post_invalid_widget(ctx, widget_body(name, man=make_manifest(name, services=["Refresh", "Refresh"])),
                                "manifest", "services")
    expect_detail_path_equals(resp, "manifest.services[1]", what="duplicate service")


@test
def test_wval_malformed_json(ctx: Ctx):
    resp = ctx.admin.request("POST", api(MASTER, "/widgets"), data=b'{"name": "abc", "code": ',
                             content_type="application/json")
    # Looser reading: the platform JSON provider may answer before the extension sees the body.
    expect(resp, 400, what="malformed JSON")
    if isinstance(resp.body, dict) and "error" in resp.body:
        check(resp.body["error"] == "VALIDATION_FAILED", f"error is {resp.body['error']!r}")


def _publish_fails(ctx: Ctx, code_for) -> None:
    name = ctx.name("w")
    man = make_manifest(name)
    w = create_widget(ctx, name=name, man=man, code=code_for(man))  # draft code is not checked
    resp = expect(ctx.admin.post(api(MASTER, f"/widgets/{w['id']}/publish"), {"revision": w["revision"]}), 400,
                  "VALIDATION_FAILED", what="publish")
    expect_details(resp)
    after = expect(get_widget(ctx.admin, MASTER, w["id"]), 200).body
    check(after.get("version") == 0 and after.get("status") == "DRAFT", "failed publish changed the widget")


def _publish_ok(ctx: Ctx, code_for) -> dict:
    name = ctx.name("w")
    man = make_manifest(name)
    w = create_widget(ctx, name=name, man=man, code=code_for(man))
    return publish_widget(ctx.admin, MASTER, w)


@test
def test_wval_publish_without_export_default(ctx: Ctx):
    _publish_fails(ctx, lambda man: f"export const manifest = {json.dumps(man)};\nclass W {{}}\n")


@test
def test_wval_publish_without_manifest_export(ctx: Ctx):
    _publish_fails(ctx, lambda man: f"const manifest = {json.dumps(man)};\nexport default class W {{}}\n")


@test
def test_wval_publish_accepts_export_braces_manifest(ctx: Ctx):
    p = _publish_ok(ctx, lambda man: f"const manifest = {json.dumps(man)};\nexport {{ manifest }};\n"
                                     f"export default class W {{}}\n")
    check(p.get("version") == 1, "publish with export { manifest } failed")


@test
def test_wval_publish_unresolved_bare_import(ctx: Ctx):
    missing = f"{ctx.prefix}-missing-lib"
    for imp in [f"import x from '{missing}';", f"import '{missing}';", f"export * from '{missing}';",
                f"const later = () => import('{missing}');"]:
        _publish_fails(ctx, lambda man, imp=imp: make_code(man, imports=imp))


@test
def test_wval_publish_relative_import(ctx: Ctx):
    for spec in ["./helper.js", "../helper.js", "/helper.js"]:
        _publish_fails(ctx, lambda man, spec=spec: make_code(man, imports=f"import h from '{spec}';"))


@test
def test_wval_publish_url_import(ctx: Ctx):
    for spec in ["https://example.com/x.js", "http://example.com/x.js", "data:text/javascript,export default 1"]:
        _publish_fails(ctx, lambda man, spec=spec: make_code(man, imports=f"import h from '{spec}';"))


@test
def test_wval_publish_ignores_import_in_comment(ctx: Ctx):
    missing = f"{ctx.prefix}-not-there"
    imports = (f"// import x from '{missing}';\n"
               f"/* import '{missing}-2';\n   export * from '{missing}-3'; */")
    p = _publish_ok(ctx, lambda man: make_code(man, imports=imports))
    check(p.get("dependencies", []) == [], f"dependencies {p.get('dependencies')!r}")


@test
def test_wval_code_too_large(ctx: Ctx):
    name = ctx.name("w")
    man = make_manifest(name)
    code = make_code(man) + "// " + "a" * (1048576 + 1) + "\n"
    expect(ctx.admin.post(api(MASTER, "/widgets"), widget_body(name, man=man, code=code)), 413, "TOO_LARGE",
           what="code over 1 MiB")


# ---------------------------------------------------------------------------------------------------------------
# libraries


@test
def test_lib_upload_list_download(ctx: Ctx):
    pkg = ctx.name("lib")
    file = "bundle.esm.js"
    content = esm_source(pkg)
    sha = hashlib.sha256(content).hexdigest()
    lib = upload_lib(ctx, pkg=pkg, file=file, content=content)
    expected = {"realm": MASTER, "packageName": pkg, "version": "1.0.0", "format": "ESM", "entryFile": file,
                "contentType": "text/javascript", "sha256": sha, "sizeBytes": len(content),
                "url": f"/api/{MASTER}/view-studio/libs/{pkg}/1.0.0/{file}"}
    for key, value in expected.items():
        check(lib.get(key) == value, f"{key} is {lib.get(key)!r}, expected {value!r}")
    check(lib.get("usedByWidgets", []) == [], f"usedByWidgets {lib.get('usedByWidgets')!r}")
    check(lib.get("createdAt") and lib.get("createdBy"), "createdAt or createdBy missing")
    row = find_library(ctx.reader, MASTER, lib["id"])
    check(row is not None, "reader library list misses the upload")
    check("content" not in row and row.get("sha256") == sha, "list row contains content or wrong sha256")
    resp = expect(ctx.reader.get(lib["url"]), 200, what="download")
    check(resp.raw == content, "downloaded bytes differ")
    check(hashlib.sha256(resp.raw).hexdigest() == sha, "sha256 of download differs")
    ctype = (resp.header("content-type") or "").lower()
    check(ctype.startswith("text/javascript") and "charset=utf-8" in ctype, f"Content-Type {ctype!r}")
    check(resp.header("etag") == f'"{sha}"', f"ETag {resp.header('etag')!r}")
    cc = (resp.header("cache-control") or "").lower()
    check("immutable" in cc and "private" in cc and "max-age=31536000" in cc, f"Cache-Control {cc!r}")
    check((resp.header("x-content-type-options") or "").lower() == "nosniff", "X-Content-Type-Options missing")
    expect(ctx.reader.get_if_none_match(lib["url"], f'"{sha}"'), 304, what="download with If-None-Match")
    expect(ctx.reader.get(api(MASTER, f"/libs/{pkg}/1.0.0/other.js")), 404, "NOT_FOUND",
           what="download with a file name that is not the entry file")


@test
def test_lib_application_javascript_with_charset(ctx: Ctx):
    lib = upload_lib(ctx, ctype="application/javascript; charset=utf-8")
    check(lib.get("format") == "ESM", f"format {lib.get('format')!r}")
    expect(ctx.reader.get(lib["url"]), 200, what="download")


@test
def test_lib_duplicate_version_409(ctx: Ctx):
    pkg = ctx.name("lib")
    upload_lib(ctx, pkg=pkg)
    for file in ("index.js", "other.js"):
        expect(ctx.admin.put_raw(lib_path(MASTER, pkg, "1.0.0", file), esm_source("again"), "text/javascript"),
               409, "CONFLICT", what=f"second upload of the same version ({file})")


@test
def test_lib_rejected_content_types(ctx: Ctx):
    pkg = ctx.name("lib")
    for ctype in ("application/x-msdownload", "text/html", "application/octet-stream"):
        expect(ctx.admin.put_raw(lib_path(MASTER, pkg, "1.0.0", "index.js"), esm_source(ctype), ctype), 400,
               "VALIDATION_FAILED", what=f"upload as {ctype}")
    rows = expect(ctx.admin.get(api(MASTER, "/libraries")), 200).body
    check(all(r.get("packageName") != pkg for r in rows), "a rejected upload was stored")


@test
def test_lib_path_traversal(ctx: Ctx):
    pkg = ctx.name("lib")
    body = esm_source("traversal")
    put_paths = [
        "/libraries/../1.0.0/a.js",
        "/libraries/%2e%2e/1.0.0/a.js",
        "/libraries/%2E%2E/1.0.0/a.js",
        "/libraries/..%2f..%2fetc/1.0.0/a.js",
        f"/libraries/{pkg}/..%2f..%2f1.0.0/a.js",
        f"/libraries/{pkg}/1.0.0%2f..%2f..%2fx/a.js",
        f"/libraries/{pkg}/1.0.0/..%2fa.js",
        f"/libraries/{pkg}/1.0.0/..%2F..%2Fetc%2Fpasswd.js",
        f"/libraries/{pkg}/1.0.0/..\\a.js",
        f"/libraries/{pkg}/1.0.0/..%5ca.js",
        f"/libraries/{pkg}/1.0.0/sub%2Fa.js",
        f"/libraries/{pkg}/1.0.0/%2e%2e%2fa.js",
    ]
    for path in put_paths:
        resp = ctx.admin.put_raw(api(MASTER, path), body, "text/javascript")
        check(resp.status in (400, 404), f"PUT {path}: expected 400 or 404, got {resp.status} {resp.short(120)}")
    get_paths = [
        "/libs/../../../etc/passwd",
        "/libs/%2e%2e/%2e%2e/etc/passwd",
        f"/libs/{pkg}/1.0.0/..%2f..%2f..%2fetc%2fpasswd",
        f"/libs/{pkg}/1.0.0/..%5c..%5cetc%5cpasswd",
        f"/libs/{pkg}/..%2f1.0.0/a.js",
    ]
    for path in get_paths:
        resp = ctx.reader.get(api(MASTER, path))
        check(resp.status in (400, 404), f"GET {path}: expected 400 or 404, got {resp.status} {resp.short(120)}")
    rows = expect(ctx.admin.get(api(MASTER, "/libraries")), 200).body
    odd = [r.get("packageName") for r in rows if ".." in str(r.get("packageName")) + str(r.get("version"))
           + str(r.get("entryFile")) or str(r.get("packageName", "")).startswith(pkg)]
    check(not odd, f"a traversal upload was stored: {odd}")


@test
def test_lib_invalid_utf8_nul_and_empty(ctx: Ctx):
    pkg = ctx.name("lib")
    cases = [("invalid UTF-8", b"export const a = 1;\n// \xc3\x28 \xff\n"),
             ("NUL byte", b"export const a = 1;\x00\n"),
             ("empty body", b"")]
    for what, data in cases:
        expect(ctx.admin.put_raw(lib_path(MASTER, pkg, "1.0.0", "index.js"), data, "text/javascript"), 400,
               "VALIDATION_FAILED", what=what)


@test
def test_lib_scoped_package(ctx: Ctx):
    pkg = f"@{ctx.prefix}s/lib{random.randint(100, 999)}"
    content = esm_source(pkg)
    path = lib_path(MASTER, pkg, "1.0.0", "index.js")
    check("%40" in path and "%2F" in path, "scoped name is not URL encoded")
    lib = expect(ctx.admin.put_raw(path, content, "text/javascript"), 201, what="scoped upload").body
    check(lib.get("packageName") == pkg, f"packageName {lib.get('packageName')!r}")
    check(str(lib.get("url", "")).endswith("/1.0.0/index.js"), f"url {lib.get('url')!r}")
    expect(ctx.reader.get(lib["url"]), 200, what="download through the returned url")
    resp = expect(ctx.reader.get(api(MASTER, f"/libs/{urllib.parse.quote(pkg, safe='')}/1.0.0/index.js")), 200,
                  what="download with encoded scope")
    check(resp.raw == content, "scoped download differs")
    imap = expect(ctx.reader.get(api(MASTER, "/importmap.json")), 200).body
    check(pkg in imap.get("imports", {}) and f"{pkg}@1.0.0" in imap.get("imports", {}),
          "scoped package missing in the import map")


@test
def test_lib_css_in_styles(ctx: Ctx):
    pkg = ctx.name("lib")
    css = b".t-test { color: blue; }\n"
    lib = upload_lib(ctx, pkg=pkg, file="style.css", content=css, ctype="text/css")
    check(lib.get("format") == "CSS" and lib.get("contentType") == "text/css",
          f"format {lib.get('format')!r}, contentType {lib.get('contentType')!r}")
    resp = expect(ctx.reader.get(lib["url"]), 200, what="download css")
    check((resp.header("content-type") or "").lower().startswith("text/css"), "css Content-Type")
    imap = expect(ctx.reader.get(api(MASTER, "/importmap.json")), 200).body
    check(imap.get("styles", {}).get(pkg) == lib["url"] and imap["styles"].get(f"{pkg}@1.0.0") == lib["url"],
          "css library missing in styles")
    check(pkg not in imap.get("imports", {}), "css library listed under imports")


@test
def test_lib_import_map_highest_version(ctx: Ctx):
    pkg = ctx.name("lib")
    urls = {}
    for version in ("1.10.0-beta.1", "1.2.0", "1.10.0"):
        urls[version] = upload_lib(ctx, pkg=pkg, version=version)["url"]
    resp = expect(ctx.reader.get(api(MASTER, "/importmap.json")), 200)
    imap = resp.body
    check(isinstance(imap.get("imports"), dict) and isinstance(imap.get("styles"), dict)
          and isinstance(imap.get("scripts"), dict), "imports, styles or scripts missing")
    check(list(imap)[:3] == ["imports", "styles", "scripts"], f"import map members {list(imap)}")
    check(imap["imports"].get(pkg) == urls["1.10.0"], f"bare name maps to {imap['imports'].get(pkg)!r}")
    for version, url in urls.items():
        check(imap["imports"].get(f"{pkg}@{version}") == url, f"{pkg}@{version} missing or wrong")
    check(resp.header("etag"), "import map has no ETag")


@test
def test_lib_umd_upload_in_scripts(ctx: Ctx):
    pkg = ctx.name("lib")
    content = umd_source(pkg)
    lib = upload_lib(ctx, pkg=pkg, version="3.1.0", file="bundle.umd.js", content=content, fmt="UMD")
    check(lib.get("format") == "UMD" and lib.get("contentType") == "text/javascript",
          f"format {lib.get('format')!r}, contentType {lib.get('contentType')!r}")
    check(lib.get("url") == f"/api/{MASTER}/view-studio/libs/{pkg}/3.1.0/bundle.umd.js", f"url {lib.get('url')!r}")
    resp = expect(ctx.reader.get(lib["url"]), 200, what="download UMD")
    check(resp.raw == content, "UMD download differs")
    imap = expect(ctx.reader.get(api(MASTER, "/importmap.json")), 200).body
    scripts = imap.get("scripts")
    check(isinstance(scripts, dict), f"import map has no scripts object: {list(imap)}")
    check(scripts.get(pkg) == lib["url"] and scripts.get(f"{pkg}@3.1.0") == lib["url"],
          "UMD library missing in scripts (bare and versioned key)")
    check(pkg not in imap.get("imports", {}) and f"{pkg}@3.1.0" not in imap.get("imports", {}),
          "UMD library listed under imports")
    check(pkg not in imap.get("styles", {}), "UMD library listed under styles")
    row = find_library(ctx.reader, MASTER, lib["id"])
    check(row is not None and row.get("format") == "UMD", "library list misses the UMD row")
    # Without ?format= a JavaScript upload is ESM; a format must agree with the content type and the extension.
    other = ctx.name("lib")
    bad = [
        ("UMD as text/css", lib_path(MASTER, other, "1.0.0", "a.js") + "?format=UMD", "text/css", "format"),
        ("unknown format", lib_path(MASTER, other, "1.0.0", "a.js") + "?format=CJS", "text/javascript", "format"),
        ("lower case format", lib_path(MASTER, other, "1.0.0", "a.js") + "?format=umd", "text/javascript", "format"),
        ("UMD with .mjs", lib_path(MASTER, other, "1.0.0", "a.mjs") + "?format=UMD", "text/javascript", "file"),
    ]
    for what, path, ctype, detail in bad:
        r = expect(ctx.admin.put_raw(path, umd_source(what), ctype), 400, "VALIDATION_FAILED", what=what)
        expect_detail_path_equals(r, detail, what=what)
    rows = expect(ctx.admin.get(api(MASTER, "/libraries")), 200).body
    check(all(r.get("packageName") != other for r in rows), "a rejected UMD upload was stored")


@test
def test_lib_umd_only_package_does_not_satisfy_import(ctx: Ctx):
    pkg = ctx.name("lib")
    upload_lib(ctx, pkg=pkg, version="1.0.0", fmt="UMD")
    for imp in (f"import Lib from '{pkg}';", f"import '{pkg}@1.0.0';"):
        name = ctx.name("w")
        man = make_manifest(name)
        w = create_widget(ctx, name=name, man=man, code=make_code(man, imports=imp))  # draft code is not checked
        resp = expect(ctx.admin.post(api(MASTER, f"/widgets/{w['id']}/publish"), {"revision": w["revision"]}), 400,
                      "VALIDATION_FAILED", what=f"publish with a UMD-only import ({imp})")
        expect_detail_path_equals(resp, "code", what="UMD-only import")
        check(any(pkg in str(d.get("message", "")) for d in resp.body["details"]),
              f"no detail names {pkg}: {resp.body['details']}")
    # Control: an ESM version of the same package satisfies the bare import.
    upload_lib(ctx, pkg=pkg, version="0.9.0")
    name = ctx.name("w")
    man = make_manifest(name)
    w = create_widget(ctx, name=name, man=man, code=make_code(man, imports=f"import Lib from '{pkg}';"))
    p = publish_widget(ctx.admin, MASTER, w)
    check(p.get("dependencies") == [f"{pkg}@0.9.0"], f"dependencies {p.get('dependencies')!r} (the UMD 1.0.0 is "
                                                     f"not a module)")


@test
def test_lib_widget_dependency_and_delete_guard(ctx: Ctx):
    pkg = ctx.name("lib")
    lib = upload_lib(ctx, pkg=pkg, version="2.0.0")
    name = ctx.name("w")
    man = make_manifest(name)
    w = create_widget(ctx, name=name, man=man, code=make_code(man, imports=f"import * as lib from '{pkg}';"))
    p = publish_widget(ctx.admin, MASTER, w)
    check(p.get("dependencies") == [f"{pkg}@2.0.0"], f"dependencies {p.get('dependencies')!r}")
    row = find_library(ctx.admin, MASTER, lib["id"])
    check(row is not None and name in (row.get("usedByWidgets") or []), f"usedByWidgets {row and row.get('usedByWidgets')}")
    resp = expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}")), 409, "IN_USE",
                  what="delete a used library")
    expect_detail_path_equals(resp, name, what="delete a used library")
    expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 204, what="delete the widget")
    expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}")), 204, what="delete the library afterwards")
    check(find_library(ctx.admin, MASTER, lib["id"]) is None, "library still listed after delete")


@test
def test_lib_too_large(ctx: Ctx):
    size = 10 * MiB + 1
    head = b"export default 1;\n// "
    data = head + b"a" * (size - len(head) - 1) + b"\n"
    check(len(data) == size, "test data size")
    expect(ctx.admin.put_raw(lib_path(MASTER, ctx.name("lib"), "1.0.0", "index.js"), data, "text/javascript"),
           413, "TOO_LARGE", what="library over 10 MiB")


# ---------------------------------------------------------------------------------------------------------------
# views


DEFAULT_CONTENT = {
    "schemaVersion": 1,
    "UI": {"Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View"}, "Widgets": []},
    "Data": {}, "DataBindings": [], "Events": [],
}


def published_page(ctx: Ctx) -> dict:
    """Content whose widgets are all published (so the view can be published)."""
    container = published_widget(ctx, container=True)
    leaf = published_widget(ctx)
    return page_with_widgets(ctx, container, [leaf["name"]])


@test
def test_view_create_default_content(ctx: Ctx):
    name = ctx.name("m")
    resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(name)), 201)
    m = resp.body
    check((resp.header("location") or "").endswith(f"/views/{m.get('id')}"), "Location header")
    expected = {"realm": MASTER, "name": name, "version": 0, "status": "DRAFT", "revision": 1,
                "useLayoutTheme": True, "viewType": "PAGE", "parameters": {}}
    for key, value in expected.items():
        check(m.get(key) == value, f"{key} is {m.get(key)!r}, expected {value!r}")
    check("layoutViewId" not in m and "themeId" not in m, "unset optional fields are not omitted")
    summary = {"id", "realm", "name", "displayName", "viewType", "useLayoutTheme", "version", "status", "revision",
               "hasPreview", "createdAt", "updatedAt", "createdBy", "updatedBy"}
    check(set(m) == summary | {"parameters", "content"}, f"full object members {sorted(set(m) ^ summary)}")
    check(m.get("content") == DEFAULT_CONTENT, f"default content is {m.get('content')!r}")


@test
def test_view_draft_hidden_from_reader_until_publish(ctx: Ctx):
    content = published_page(ctx)
    m = create_view(ctx, content=content)
    d = expect(get_view(ctx.editor, MASTER, m["id"]), 200, what="editor GET of a DRAFT").body
    check(d.get("status") == "DRAFT" and d.get("content") == content, "editor view of the DRAFT")
    expect(get_view(ctx.reader, MASTER, m["id"]), 404, "NOT_FOUND", what="reader GET of a DRAFT")
    for query in ("", f"?q={m['name']}", "?status=DRAFT"):
        rows = expect(ctx.reader.get(api(MASTER, f"/views{query}")), 200).body
        check(m["id"] not in [r.get("id") for r in rows], f"reader list{query} shows a DRAFT view")
        check(all(r.get("status") == "PUBLISHED" for r in rows), f"reader list{query} has a non PUBLISHED row")
    rows = expect(ctx.editor.get(api(MASTER, f"/views?q={m['name']}")), 200).body
    check(m["id"] in [r.get("id") for r in rows], "editor list misses the DRAFT view")
    check(all("content" not in r and "parameters" not in r for r in rows), "list rows contain content or parameters")
    p = publish_view(ctx.editor, MASTER, m).body
    check(p.get("status") == "PUBLISHED" and p.get("version") == 1, "publish")
    seen = expect(get_view(ctx.reader, MASTER, m["id"]), 200, what="reader GET after publish").body
    check(seen.get("content") == content and seen.get("status") == "PUBLISHED", "reader view after publish")
    rows = expect(ctx.reader.get(api(MASTER, f"/views?q={m['name']}")), 200).body
    check(m["id"] in [r.get("id") for r in rows], "reader list misses the published view")


@test
def test_view_save_and_stale_revision(ctx: Ctx):
    m = create_view(ctx)
    path = api(MASTER, f"/views/{m['id']}")
    r = expect(ctx.editor.put(path, {"revision": 1, "displayName": "Renamed"}), 200, what="save").body
    check(r.get("revision") == 2 and r.get("displayName") == "Renamed" and r.get("status") == "DRAFT",
          f"after save: revision {r.get('revision')}, displayName {r.get('displayName')!r}, status {r.get('status')}")
    check(r.get("content") == m["content"], "absent content was not left unchanged")
    expect(ctx.editor.put(path, {"revision": 1, "displayName": "Stale"}), 409, "CONFLICT", what="stale save")


@test
def test_view_valid_structure_accepted(ctx: Ctx):
    # Control for the structural validation tests below: the unmodified document must be accepted.
    m = create_view(ctx, content=valid_structure(ctx), parameters=PARAMS)
    check(m.get("content") == valid_structure(ctx), "stored content differs from the input")
    check(m.get("parameters") == PARAMS, f"parameters {m.get('parameters')!r}")


def _invalid_structure(ctx: Ctx, mutate, path: str | None = None) -> None:
    content = valid_structure(ctx)
    mutate(content)
    resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(ctx.name("m"), content, parameters=PARAMS)),
                  400, "VALIDATION_FAILED", what="create with invalid content")
    expect_details(resp, "content")
    if path is not None:
        expect_detail_path_equals(resp, path, what="detail path")


def _widgets(content):
    return content["UI"]["Widgets"]


@test
def test_mval_duplicate_node_id(ctx: Ctx):
    _invalid_structure(ctx, lambda c: _widgets(c)[1]["Properties"].update(Id="n1"),
                       "content.UI.Widgets[1].Properties.Id")


@test
def test_mval_bad_node_id(ctx: Ctx):
    _invalid_structure(ctx, lambda c: _widgets(c)[0]["Properties"].update(Id="1 bad"),
                       "content.UI.Widgets[0].Properties.Id")


@test
def test_mval_root_area_not_view(ctx: Ctx):
    _invalid_structure(ctx, lambda c: c["UI"]["Properties"].update(Area="UI"), "content.UI.Properties.Area")


@test
def test_mval_unknown_data_source_type(ctx: Ctx):
    _invalid_structure(ctx, lambda c: c["Data"]["Machines"].update(SourceType="MAGIC_SOURCE"),
                       "content.Data.Machines.SourceType")


@test
def test_mval_binding_to_missing_node(ctx: Ctx):
    _invalid_structure(ctx, lambda c: c["DataBindings"][0].update(TargetId="ghost"), "content.DataBindings[0].TargetId")


@test
def test_mval_binding_to_itself(ctx: Ctx):
    def mutate(c):
        c["DataBindings"][0] = binding("b1", ("UI", "n1", "rows", "DATATABLE"), ("UI", "n1", "rows", "DATATABLE"))
    _invalid_structure(ctx, mutate, "content.DataBindings[0]")


@test
def test_mval_binding_base_types_not_convertible(ctx: Ctx):
    # DATATABLE to NUMBER is "no" in the conversion matrix.
    _invalid_structure(ctx, lambda c: c["DataBindings"][0].update(TargetBaseType="NUMBER"),
                       "content.DataBindings[0].TargetBaseType")


@test
def test_mval_session_as_binding_target(ctx: Ctx):
    def mutate(c):
        c["DataBindings"][1] = binding("b2", ("UI", "n2", "title", "STRING"), ("Session", "Session", "username", "STRING"))
    _invalid_structure(ctx, mutate, "content.DataBindings[1].TargetArea")


@test
def test_mval_view_area_undeclared_parameter(ctx: Ctx):
    # The View area binds declared parameters only (PARAMS declares assetId).
    _invalid_structure(ctx, lambda c: c["DataBindings"][1].update(SourceProperty="machineId"),
                       "content.DataBindings[1].SourceProperty")
    # Control: a declared parameter is a valid target as well.
    content = valid_structure(ctx)
    content["DataBindings"].append(binding("b4", ("UI", "n1", "selected.id", "JSON"),
                                           ("View", "root", "assetId", "STRING")))
    create_view(ctx, content=content, parameters=PARAMS)


@test
def test_mval_duplicate_event(ctx: Ctx):
    _invalid_structure(ctx, lambda c: c["Events"].append(event("e2", ("UI", "n2", "Clicked"),
                                                               ("Data", "Machines", "Execute"))),
                       "content.Events[1]")


@test
def test_mval_unknown_schema_version(ctx: Ctx):
    _invalid_structure(ctx, lambda c: c.update(schemaVersion=99), "content.schemaVersion")


@test
def test_mval_depth_over_20(ctx: Ctx):
    def chain(levels: int) -> dict:
        root = root_node("d1", f"{ctx.prefix}-any-container")
        cur = root
        for i in range(2, levels + 1):
            child = node(f"d{i}", f"{ctx.prefix}-any-container")
            cur["Widgets"] = [child]
            cur = child
        return doc(root)
    create_view(ctx, content=chain(20))  # control: 20 levels are allowed
    resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(ctx.name("m"), chain(25))), 400,
                  "VALIDATION_FAILED", what="25 levels")
    expect_details(resp, "content")


def _custom_rest(ctx: Ctx, path: str) -> dict:
    c = valid_structure(ctx)
    c["Data"]["Rest"] = {"Id": "rest1", "SourceType": "CUSTOM_REST", "Config": {"method": "GET", "path": path},
                         "AutoLoad": False, "LiveWebSocket": False, "RefreshIntervalSec": 0}
    return c


def _custom_rest_rejected(ctx: Ctx, bad_path: str) -> None:
    # Control: a same realm path is accepted (also shows that Config.path is the member checked).
    create_view(ctx, content=_custom_rest(ctx, f"/api/{MASTER}/asset/query"), parameters=PARAMS)
    resp = expect(ctx.editor.post(api(MASTER, "/views"),
                                  view_body(ctx.name("m"), _custom_rest(ctx, bad_path), parameters=PARAMS)),
                  400, "VALIDATION_FAILED", what=f"CUSTOM_REST path {bad_path}")
    expect_detail_path_equals(resp, "content.Data.Rest.Config.path", what=f"CUSTOM_REST path {bad_path}")


@test
def test_mval_custom_rest_other_realm(ctx: Ctx):
    _custom_rest_rejected(ctx, f"/api/{OTHER}/asset/query")


@test
def test_mval_custom_rest_absolute_url(ctx: Ctx):
    _custom_rest_rejected(ctx, f"https://example.com/api/{MASTER}/asset/query")


@test
def test_mval_custom_rest_dot_dot(ctx: Ctx):
    _custom_rest_rejected(ctx, f"/api/{MASTER}/../{OTHER}/asset/query")


@test
def test_view_publish_requires_published_widgets(ctx: Ctx):
    container = published_widget(ctx, container=True)
    leaf = create_widget(ctx)  # not published yet
    content = page_with_widgets(ctx, container, [leaf["name"]])
    m = create_view(ctx, content=content)
    resp = publish_view(ctx.editor, MASTER, m, 400)
    expect(resp, 400, "VALIDATION_FAILED", what="publish with an unpublished widget")
    expect_detail_path_equals(resp, "content.UI.Widgets[0].Properties.Type", what="unpublished widget")
    after = expect(get_view(ctx.editor, MASTER, m["id"]), 200).body
    check(after.get("status") == "DRAFT" and after.get("version") == 0, "a failed publish changed the view")
    publish_widget(ctx.admin, MASTER, leaf)
    p = publish_view(ctx.editor, MASTER, after).body
    check(p.get("version") == 1 and p.get("status") == "PUBLISHED", f"after publish: version {p.get('version')}, "
                                                                     f"status {p.get('status')}")
    check(p.get("content") == content, "publish response content")
    check(p.get("publishedAt") and p.get("publishedBy"), "publishedAt or publishedBy missing")


@test
def test_view_publish_rejects_child_under_non_container(ctx: Ctx):
    container = published_widget(ctx, container=True)
    leaf = published_widget(ctx)
    content = doc(root_node("root", container["name"], [node("n1", leaf["name"], [node("n2", leaf["name"])])]))
    m = create_view(ctx, content=content)  # structural save does not know the manifests
    resp = publish_view(ctx.editor, MASTER, m, 400)
    expect(resp, 400, "VALIDATION_FAILED", what="publish with a child under a non container")
    expect_detail_path_equals(resp, "content.UI.Widgets[0].Widgets", what="child under a non container")


@test
def test_view_publish_rejects_deprecated_widget(ctx: Ctx):
    container = published_widget(ctx, container=True)
    leaf = published_widget(ctx)
    expect(ctx.admin.post(api(MASTER, f"/widgets/{leaf['id']}/deprecate"), {"revision": leaf["revision"]}), 200,
           what="deprecate")
    m = create_view(ctx, content=page_with_widgets(ctx, container, [leaf["name"]]))
    resp = publish_view(ctx.editor, MASTER, m, 400)
    expect(resp, 400, "VALIDATION_FAILED", what="publish with a deprecated widget")
    expect_detail_path_equals(resp, "content.UI.Widgets[0].Properties.Type", what="deprecated widget")


@test
def test_view_publish_rejects_required_input_without_value(ctx: Ctx):
    """Rule 18 (docs/views.md, "Validator rules"): a save accepts it, a publish needs a value for every required input."""
    content = published_page(ctx)
    content["Data"]["Write"] = {"Id": "dsw", "SourceType": "ATTRIBUTE_WRITE", "Config": {"attributeName": "notes"},
                                "AutoLoad": False, "LiveWebSocket": False, "RefreshIntervalSec": 0, "Parameters": {}}
    m = create_view(ctx, content=content, parameters=PARAMS)  # the save accepts it
    resp = publish_view(ctx.editor, MASTER, m, 400)
    expect(resp, 400, "VALIDATION_FAILED", what="publish with a required input without a value")
    expect_detail_path_equals(resp, "content.Data.Write.Parameters.assetId", what="required input assetId")
    paths = [d.get("path") for d in resp.body.get("details", []) if isinstance(d, dict)]
    check("content.Data.Write.Parameters.attributeName" not in paths, f"attributeName has a Config value; {paths}")
    after = expect(get_view(ctx.editor, MASTER, m["id"]), 200).body
    check(after.get("status") == "DRAFT" and after.get("version") == 0, "a failed publish changed the view")
    # Fed by a binding (here from the view parameter): the publish goes through.
    fed = json.loads(json.dumps(content))
    fed["DataBindings"].append(binding("bw", ("View", "root", "assetId", "STRING"),
                                       ("Data", "Write", "Parameters.assetId", "STRING")))
    r = expect(ctx.editor.put(api(MASTER, f"/views/{m['id']}"), {"revision": after["revision"], "content": fed}),
               200, what="PUT with the binding").body
    p = publish_view(ctx.editor, MASTER, r).body
    check(p.get("status") == "PUBLISHED" and p.get("version") == 1, f"after publish: status {p.get('status')}")


@test
def test_view_put_after_publish_stays_published(ctx: Ctx):
    content = published_page(ctx)
    m = create_view(ctx, content=content)
    p = publish_view(ctx.editor, MASTER, m).body
    changed = json.loads(json.dumps(content))
    changed["UI"]["Properties"]["Gap"] = 99
    r = expect(ctx.editor.put(api(MASTER, f"/views/{m['id']}"), {"revision": p["revision"], "content": changed}),
               200, what="PUT after publish").body
    check(r.get("status") == "PUBLISHED" and r.get("version") == 1, f"after PUT: status {r.get('status')}, "
                                                                     f"version {r.get('version')}")
    check(r.get("content") == changed, "PUT response content")
    seen = expect(get_view(ctx.reader, MASTER, m["id"]), 200, what="reader GET after PUT").body
    check(seen.get("content") == changed and seen.get("status") == "PUBLISHED", "reader does not see the new content")
    p2 = publish_view(ctx.editor, MASTER, r).body
    check(p2.get("version") == 2 and p2.get("content") == changed, "second publish")


@test
def test_view_clone(ctx: Ctx):
    src = create_view(ctx, content=valid_structure(ctx), parameters=PARAMS)
    new_name = ctx.name("m")
    resp = expect(ctx.editor.post(api(MASTER, f"/views/{src['id']}/clone"),
                                  {"name": new_name, "displayName": "Clone"}), 201, what="clone")
    c = resp.body
    check((resp.header("location") or "").endswith(f"/views/{c.get('id')}"), "clone Location header")
    check(c.get("id") != src["id"] and c.get("name") == new_name and c.get("displayName") == "Clone",
          "clone id, name or displayName wrong")
    check(c.get("version") == 0 and c.get("status") == "DRAFT", "clone is not a new DRAFT")
    check(c.get("parameters") == PARAMS, "clone parameters differ from the source")
    stored = expect(get_view(ctx.editor, MASTER, c["id"]), 200).body
    check(stored.get("content") == src["content"], "clone content differs from the source content")


@test
def test_view_layout_must_be_layout_type(ctx: Ctx):
    page = create_view(ctx, viewType="PAGE")
    resp = expect(ctx.editor.post(api(MASTER, "/views"),
                                  view_body(ctx.name("m"), layoutViewId=page["id"])), 400, "VALIDATION_FAILED",
                  what="layoutViewId of a PAGE")
    expect_details(resp, "layoutViewId")
    resp = expect(ctx.editor.post(api(MASTER, "/views"),
                                  view_body(ctx.name("m"), layoutViewId="00000000-0000-4000-8000-000000000000")),
                  400, "VALIDATION_FAILED", what="layoutViewId unknown")
    expect_details(resp, "layoutViewId")


@test
def test_view_layout_not_itself(ctx: Ctx):
    m = create_view(ctx, viewType="LAYOUT")
    resp = expect(ctx.editor.put(api(MASTER, f"/views/{m['id']}"), {"revision": m["revision"],
                                                                     "layoutViewId": m["id"]}),
                  400, "VALIDATION_FAILED", what="layoutViewId = itself")
    expect_details(resp, "layoutViewId")


@test
def test_view_layout_same_realm(ctx: Ctx):
    foreign = create_view(ctx, ctx.other, OTHER, viewType="LAYOUT")
    resp = expect(ctx.editor.post(api(MASTER, "/views"),
                                  view_body(ctx.name("m"), layoutViewId=foreign["id"])), 400,
                  "VALIDATION_FAILED", what="layoutViewId of another realm")
    expect_details(resp, "layoutViewId")


@test
def test_view_layout_in_use_delete_409(ctx: Ctx):
    layout = create_view(ctx, viewType="LAYOUT")
    page = create_view(ctx, viewType="PAGE", layoutViewId=layout["id"])
    check(page.get("layoutViewId") == layout["id"], f"layoutViewId {page.get('layoutViewId')!r}")
    resp = expect(ctx.editor.delete(api(MASTER, f"/views/{layout['id']}")), 409, "IN_USE",
                  what="delete a layout in use")
    expect_detail_path_equals(resp, page["name"], what="delete a layout in use")
    cleared = expect(ctx.editor.put(api(MASTER, f"/views/{page['id']}"),
                                    {"revision": page["revision"], "layoutViewId": ""}), 200,
                     what="clear layoutViewId").body
    check("layoutViewId" not in cleared, "layoutViewId not cleared")
    expect(ctx.editor.delete(api(MASTER, f"/views/{layout['id']}")), 204, what="delete the unused layout")


@test
def test_view_widget_in_use_delete_409(ctx: Ctx):
    w = create_widget(ctx)
    m = create_view(ctx, content=doc(root_node("root", f"{ctx.prefix}-any-container", [node("n1", w["name"])])))
    resp = expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 409, "IN_USE",
                  what="delete a widget used by a DRAFT view")
    expect_detail_path_equals(resp, m["name"], what="delete a used widget")
    expect(ctx.editor.delete(api(MASTER, f"/views/{m['id']}")), 204, what="delete the view")
    expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 204, what="delete the widget afterwards")


@test
def test_view_delete(ctx: Ctx):
    m = create_view(ctx)
    expect(ctx.editor.delete(api(MASTER, f"/views/{m['id']}")), 204, what="delete")
    expect(get_view(ctx.editor, MASTER, m["id"]), 404, "NOT_FOUND", what="GET after delete")
    expect(ctx.editor.delete(api(MASTER, f"/views/{m['id']}")), 404, "NOT_FOUND", what="second delete")


# ---------------------------------------------------------------------------------------------------------------
# robustness


@test
def test_robust_malformed_uuid_404(ctx: Ctx):
    calls = [
        ("GET widget", ctx.admin.get(api(MASTER, "/widgets/not-a-uuid"))),
        ("GET module.js", ctx.admin.get(api(MASTER, "/widgets/not-a-uuid/module.js"))),
        ("PUT draft", ctx.admin.put(api(MASTER, "/widgets/1234/draft"), {"revision": 1})),
        ("DELETE widget", ctx.admin.delete(api(MASTER, "/widgets/zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz"))),
        ("GET view", ctx.editor.get(api(MASTER, "/views/not-a-uuid"))),
        ("DELETE view", ctx.editor.delete(api(MASTER, "/views/123"))),
        ("DELETE library", ctx.admin.delete(api(MASTER, "/libraries/not-a-uuid"))),
    ]
    for what, resp in calls:
        expect(resp, 404, "NOT_FOUND", what=what)


@test
def test_robust_sql_meta_in_q(ctx: Ctx):
    w = create_widget(ctx)
    m = create_view(ctx)
    for q in ["'", "%", "_", ";--", "' OR '1'='1", "\\", "%' OR 1=1 --"]:
        enc = urllib.parse.quote(q, safe="")
        for client, coll, own in ((ctx.admin, "/widgets", w), (ctx.editor, "/views", m)):
            resp = expect(client.get(api(MASTER, f"{coll}?q={enc}")), 200, what=f"{coll}?q={q!r}")
            check(isinstance(resp.body, list), f"{coll}?q={q!r} did not return a list")
            # q is a literal substring: none of these characters occur in our names or display names.
            check(own["id"] not in [r.get("id") for r in resp.body], f"{coll}?q={q!r} matched an unrelated row")


@test
def test_robust_view_content_too_large(ctx: Ctx):
    content = doc(root_node("root", f"{ctx.prefix}-any-container", props={"Blob": "a" * (3 * MiB)}))
    expect(ctx.editor.post(api(MASTER, "/views"), view_body(ctx.name("m"), content)), 413, "TOO_LARGE",
           what="3 MiB content")


# ---------------------------------------------------------------------------------------------------------------
# built-in widgets (docs/api.md, Built-in widgets)

# The eight built-ins in shipped order (docs/api.md, Built-in widgets).
BUILTINS = ["flex-container", "grid-container", "value-display", "button", "text-input", "data-table",
            "echarts-chart", "absolute-container"]
IMPORT_FREE_BUILTINS = [n for n in BUILTINS if n != "echarts-chart"]
CONTAINER_BUILTINS = ["flex-container", "grid-container", "absolute-container"]
SYNC_KEYS = ["installed", "updated", "published", "pending", "skipped", "failed"]
ECHARTS_STUB_VERSION = "0.0.1-test"
ECHARTS_STUB = (b"// View Studio API test stub named echarts; not the real library, removed again by the test.\n"
                b"export const version = '0.0.1-test';\n"
                b"export function init() { throw new Error('echarts test stub'); }\n")


def sync_builtins(client: Client, realm: str = MASTER) -> dict:
    """POST /builtins/sync; checks the report shape (all six arrays, in this order) and returns it."""
    resp = expect(client.post(api(realm, "/builtins/sync")), 200, what="POST /builtins/sync")
    body = resp.body
    check(isinstance(body, dict) and list(body) == SYNC_KEYS,
          f"sync report members {list(body) if isinstance(body, dict) else resp.short()}, expected {SYNC_KEYS}")
    for key in SYNC_KEYS:
        check(isinstance(body[key], list), f"sync report {key} is not an array: {body[key]!r}")
    check(body["failed"] == [], f"built-ins failed to sync: {body['failed']}")
    check(body["skipped"] == [], f"user widgets hold built-in names in realm {realm}: {body['skipped']}")
    return body


def builtin_rows(client: Client, realm: str = MASTER) -> dict:
    """Built-in widgets of the list (by name) as the client sees them."""
    resp = expect(client.get(api(realm, "/widgets")), 200, what=f"widget list as {client.label}")
    check(isinstance(resp.body, list), "widget list is not an array")
    return {r["name"]: r for r in resp.body if isinstance(r, dict) and r.get("name") in BUILTINS}


def builtin(client: Client, name: str, realm: str = MASTER) -> dict:
    row = builtin_rows(client, realm).get(name)
    check(row is not None, f"built-in {name} not listed for {client.label} in {realm}")
    return expect(get_widget(client, realm, row["id"]), 200, what=f"GET built-in {name}").body


def echarts_libraries(client: Client, realm: str = MASTER) -> list[dict]:
    resp = expect(client.get(api(realm, "/libraries")), 200, what="list libraries")
    return [r for r in resp.body if isinstance(r, dict) and r.get("packageName") == "echarts"]


@test
def test_builtin_sync_publishes_the_import_free_widgets(ctx: Ctx):
    sync_builtins(ctx.admin)
    rows = builtin_rows(ctx.admin)
    for name in IMPORT_FREE_BUILTINS:
        r = rows.get(name)
        check(r is not None, f"{name} not listed after sync")
        check(r.get("isBuiltin") is True and r.get("version", 0) >= 1 and r.get("status") == "PUBLISHED",
              f"{name}: isBuiltin {r.get('isBuiltin')}, version {r.get('version')}, status {r.get('status')}")
        check(r.get("dependencies") == [], f"{name}: dependencies {r.get('dependencies')!r}")
    check(len(rows) == len(BUILTINS) == 8, f"eight built-ins expected, listed: {sorted(rows)}")
    check(all(rows[n].get("isContainer") is True for n in CONTAINER_BUILTINS), "the three containers are containers")
    check(all(rows[n].get("isContainer") is False for n in IMPORT_FREE_BUILTINS if n not in CONTAINER_BUILTINS),
          "a leaf built-in is a container")
    check("echarts-chart" in rows and rows["echarts-chart"].get("isBuiltin") is True, "echarts-chart is installed")
    seen = builtin_rows(ctx.reader)
    for name in IMPORT_FREE_BUILTINS:
        check(name in seen, f"reader does not see {name}")
        wid = seen[name]["id"]
        full = expect(get_widget(ctx.reader, MASTER, wid), 200, what=f"reader GET {name}").body
        check("draft" not in full, f"reader sees the draft of {name}")
        pub = full.get("published") or {}
        check((pub.get("manifest") or {}).get("name") == name, f"{name}: published manifest name")
        props = (pub.get("manifest") or {}).get("properties") or {}
        check(props and all(k[:1].isupper() for k in props), f"{name}: property names are capitalised: {list(props)}")
        mod = expect(ctx.reader.get(api(MASTER, f"/widgets/{wid}/module.js")), 200, what=f"{name} module.js")
        check(mod.raw == (pub.get("code") or "").encode("utf-8"), f"{name}: module.js differs from published code")
        check(b"export const manifest" in mod.raw and b"export default class" in mod.raw, f"{name}: module exports")
        css = expect(ctx.reader.get(api(MASTER, f"/widgets/{wid}/style.css")), 200, what=f"{name} style.css")
        check(css.raw == (pub.get("css") or "").encode("utf-8"), f"{name}: style.css differs from published css")


@test
def test_builtin_sync_twice_changes_nothing(ctx: Ctx):
    sync_builtins(ctx.admin)
    second = sync_builtins(ctx.admin)
    for key in ("installed", "updated", "published"):
        check(second[key] == [], f"second sync {key}: {second[key]}")


@test
def test_builtin_sync_needs_write_admin(ctx: Ctx):
    expect(ctx.reader.post(api(MASTER, "/builtins/sync")), 403, what="reader POST /builtins/sync")
    expect(ctx.editor.post(api(MASTER, "/builtins/sync")), 403, what="editor POST /builtins/sync")
    expect(ctx.anon.post(api(MASTER, "/builtins/sync")), (401, 403), what="anonymous POST /builtins/sync")


@test
def test_builtin_other_realm_gets_its_own_copies(ctx: Ctx):
    # The first widget list of a realm installs the built-ins lazily (or they exist from an earlier start).
    other = builtin_rows(ctx.other, OTHER)
    master = builtin_rows(ctx.admin)
    for name in IMPORT_FREE_BUILTINS:
        check(name in other, f"{name} missing in realm {OTHER}")
        check(other[name].get("isBuiltin") is True and other[name].get("version", 0) >= 1,
              f"{OTHER}/{name}: isBuiltin {other[name].get('isBuiltin')}, version {other[name].get('version')}")
        check(other[name].get("realm") == OTHER and other[name]["id"] != master.get(name, {}).get("id"),
              f"{name}: realm {OTHER} has its own row")


@test
def test_builtin_is_read_only(ctx: Ctx):
    sync_builtins(ctx.admin)
    for name in ("flex-container", "echarts-chart"):
        w = builtin(ctx.admin, name)
        wid, revision = w["id"], w["revision"]
        calls = [
            ("save draft", lambda: ctx.admin.put(api(MASTER, f"/widgets/{wid}/draft"),
                                                 {"revision": revision, "displayName": "Changed"})),
            ("publish", lambda: ctx.admin.post(api(MASTER, f"/widgets/{wid}/publish"), {"revision": revision})),
            ("deprecate", lambda: ctx.admin.post(api(MASTER, f"/widgets/{wid}/deprecate"), {"revision": revision})),
            ("delete", lambda: ctx.admin.delete(api(MASTER, f"/widgets/{wid}"))),
        ]
        for what, call in calls:
            resp = expect(call(), 409, "CONFLICT", what=f"{what} of built-in {name}")
            check("read only" in str(resp.body.get("message", "")), f"{what}: message {resp.body.get('message')!r}")
            expect_detail_path_equals(resp, name, what=f"{what} of built-in {name}")
        after = builtin(ctx.admin, name)
        check(after["revision"] == revision and after["displayName"] == w["displayName"]
              and after["version"] == w["version"] and after["status"] == w["status"],
              f"{name} changed by a refused call")


@test
def test_builtin_clone_is_editable(ctx: Ctx):
    sync_builtins(ctx.admin)
    src = builtin(ctx.admin, "button")
    new_name = ctx.name("w")
    c = expect(ctx.admin.post(api(MASTER, f"/widgets/{src['id']}/clone"), {"name": new_name}), 201,
               what="clone a built-in").body
    check(c.get("isBuiltin") is False and c.get("version") == 0 and c.get("status") == "DRAFT",
          f"clone isBuiltin {c.get('isBuiltin')}, version {c.get('version')}, status {c.get('status')}")
    draft = c.get("draft") or {}
    check(draft.get("code") == src["draft"]["code"] and draft.get("css") == src["draft"]["css"], "clone copies code")
    check((draft.get("manifest") or {}).get("name") == new_name, "clone manifest name rewritten")
    saved = expect(ctx.admin.put(api(MASTER, f"/widgets/{c['id']}/draft"),
                                 {"revision": c["revision"], "displayName": "My button"}), 200,
                   what="save the clone's draft").body
    p = publish_widget(ctx.admin, MASTER, saved)
    check(p.get("version") == 1 and p.get("status") == "PUBLISHED" and p.get("isBuiltin") is False,
          f"clone publish: version {p.get('version')}, status {p.get('status')}")


@test
def test_builtin_view_with_flex_container_and_button_publishes(ctx: Ctx):
    sync_builtins(ctx.admin)
    content = doc(root_node("root", "flex-container",
                            [node("btn-1", "button", props={"Label": "[[btn.refresh]]", "Variant": "outlined"}),
                             node("box-1", "flex-container", [node("btn-2", "button")], props={"Direction": "row"})],
                            props={"Direction": "column", "Gap": 12}))
    m = create_view(ctx, content=content)
    p = publish_view(ctx.editor, MASTER, m).body
    check(p.get("status") == "PUBLISHED" and p.get("version") == 1, f"publish: {p.get('status')}, {p.get('version')}")
    child = doc(root_node("root", "flex-container", [node("btn-1", "button", [node("x", "button")])]))
    bad = create_view(ctx, content=child)
    resp = publish_view(ctx.editor, MASTER, bad, 400)
    expect_detail_path_equals(resp, "content.UI.Widgets[0].Widgets", what="child under the button")


@test
def test_builtin_echarts_chart_pending_until_echarts_is_uploaded(ctx: Ctx):
    libs = echarts_libraries(ctx.admin)
    for left in [lib for lib in libs if lib.get("version") == ECHARTS_STUB_VERSION]:
        # A stub left behind by an interrupted run: remove it first.
        expect(ctx.admin.delete(api(MASTER, f"/libraries/{left['id']}")), 204, what="remove a left-over stub")
    real = [lib for lib in libs if lib.get("version") != ECHARTS_STUB_VERSION]
    if real:
        print(f"    note: realm {MASTER} has echarts {[lib.get('version') for lib in real]}; the pending part of "
              f"this test does not apply and the stub is not uploaded")
        report = sync_builtins(ctx.admin)
        check("echarts-chart" not in [p["name"] for p in report["pending"]], "echarts-chart pending despite echarts")
        w = builtin(ctx.admin, "echarts-chart")
        check(w["version"] >= 1 and w["status"] == "PUBLISHED", "echarts-chart not published despite echarts")
        return

    report = sync_builtins(ctx.admin)
    pending = {p.get("name"): p.get("missing") for p in report["pending"]}
    check(pending.get("echarts-chart") == ["echarts"], f"pending {report['pending']}")
    check("echarts-chart" not in report["published"], "published without echarts")
    before = builtin(ctx.admin, "echarts-chart")
    check(before.get("isBuiltin") is True, "echarts-chart is a built-in")
    if before["version"] == 0:
        check(before["status"] == "DRAFT", f"status {before['status']}")
        check("echarts-chart" not in builtin_rows(ctx.reader), "reader sees the unpublished echarts-chart")
        expect(get_widget(ctx.reader, MASTER, before["id"]), 404, "NOT_FOUND", what="reader GET of the DRAFT")
    else:
        # Published in an earlier run against the stub: a built-in keeps its version when the library goes away.
        check(before["status"] == "PUBLISHED", f"status {before['status']}")

    lib = upload_lib(ctx, pkg="echarts", version=ECHARTS_STUB_VERSION, file="echarts.esm.js", content=ECHARTS_STUB)
    try:
        # The upload itself ran the sync.
        after = builtin(ctx.admin, "echarts-chart")
        check(after["status"] == "PUBLISHED" and after["version"] >= 1,
              f"after upload: status {after['status']}, version {after['version']}")
        if before["version"] == 0:
            check(after["version"] == 1, f"first publish gives version 1, got {after['version']}")
        check(after["dependencies"] == [f"echarts@{ECHARTS_STUB_VERSION}"], f"dependencies {after['dependencies']}")
        again = sync_builtins(ctx.admin)
        check("echarts-chart" not in [p["name"] for p in again["pending"]] and "echarts-chart" not in again["published"],
              f"sync after the upload: {again}")
        mod = expect(ctx.reader.get(api(MASTER, f"/widgets/{after['id']}/module.js")), 200, what="chart module.js")
        check(b"from 'echarts'" in mod.raw, "module.js imports echarts by its bare name")
        row = find_library(ctx.admin, MASTER, lib["id"])
        check(row is not None and "echarts-chart" in (row.get("usedByWidgets") or []),
              f"usedByWidgets {row and row.get('usedByWidgets')}")
    finally:
        # Built-ins do not block a library delete; the suite never leaves the stub behind.
        expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}")), 204, what="delete the echarts stub")
    kept = builtin(ctx.admin, "echarts-chart")
    check(kept["status"] == "PUBLISHED" and kept["version"] == after["version"],
          f"after removing the library: status {kept['status']}, version {kept['version']} (expected kept)")
    check(kept["dependencies"] == [f"echarts@{ECHARTS_STUB_VERSION}"], f"dependencies kept {kept['dependencies']}")
    last = sync_builtins(ctx.admin)
    check({p.get("name"): p.get("missing") for p in last["pending"]}.get("echarts-chart") == ["echarts"],
          f"pending again after the delete: {last['pending']}")
    check(echarts_libraries(ctx.admin) == [], "an echarts library is left behind")


# ---------------------------------------------------------------------------------------------------------------
# concurrency


def _parallel(fn_a, fn_b) -> list[Response]:
    barrier = threading.Barrier(2)
    results: list = [None, None]

    def run(i, fn):
        barrier.wait()
        try:
            results[i] = fn()
        except Exception as err:  # noqa: BLE001 (reported as a failure below)
            results[i] = err

    threads = [threading.Thread(target=run, args=(0, fn_a)), threading.Thread(target=run, args=(1, fn_b))]
    for t in threads:
        t.start()
    for t in threads:
        t.join(120)
    for r in results:
        check(isinstance(r, Response), f"parallel request failed: {r!r}")
    return results


@test
def test_conc_widget_parallel_draft_saves(ctx: Ctx):
    w = create_widget(ctx)
    path = api(MASTER, f"/widgets/{w['id']}/draft")
    ctx.admin.token()
    revision = w["revision"]
    for rnd in range(3):
        a, b = _parallel(lambda: ctx.admin.put(path, {"revision": revision, "displayName": f"A{rnd}"}),
                         lambda: ctx.admin.put(path, {"revision": revision, "displayName": f"B{rnd}"}))
        statuses = sorted([a.status, b.status])
        check(statuses == [200, 409], f"round {rnd}: statuses {statuses}")
        loser = a if a.status == 409 else b
        expect(loser, 409, "CONFLICT", what=f"round {rnd} loser")
        winner = a if a.status == 200 else b
        revision = winner.body["revision"]
        check(revision == w["revision"] + rnd + 1, f"round {rnd}: revision {revision}")


@test
def test_conc_view_parallel_saves(ctx: Ctx):
    m = create_view(ctx)
    path = api(MASTER, f"/views/{m['id']}")
    ctx.editor.token()
    revision = m["revision"]
    for rnd in range(3):
        a, b = _parallel(lambda: ctx.editor.put(path, {"revision": revision, "displayName": f"A{rnd}"}),
                         lambda: ctx.editor.put(path, {"revision": revision, "displayName": f"B{rnd}"}))
        statuses = sorted([a.status, b.status])
        check(statuses == [200, 409], f"round {rnd}: statuses {statuses}")
        loser = a if a.status == 409 else b
        expect(loser, 409, "CONFLICT", what=f"round {rnd} loser")
        revision = (a if a.status == 200 else b).body["revision"]


# ---------------------------------------------------------------------------------------------------------------
# views: navigation rules (docs/navigation.md, "Layouts and the view slot", reserved names)


@test
def test_view_reserved_names_refused(ctx: Ctx):
    for reserved in ("menus", "run", "new", "localization", "themes", "states"):
        resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(reserved)), 400, "VALIDATION_FAILED",
                      what=f"create view {reserved}")
        expect_detail_path_equals(resp, "name", what=f"create view {reserved}")
        messages = [d.get("message", "") for d in resp.body["details"] if d.get("path") == "name"]
        check(any("reserved" in m for m in messages), f"message for {reserved} does not say reserved: {messages}")
    src = create_view(ctx)
    resp = expect(ctx.editor.post(api(MASTER, f"/views/{src['id']}/clone"), {"name": "run"}), 400,
                  "VALIDATION_FAILED", what="clone to a reserved name")
    expect_detail_path_equals(resp, "name", what="clone to a reserved name")


@test
def test_view_layout_nesting_refused(ctx: Ctx):
    layout = create_view(ctx, viewType="LAYOUT")
    for view_type in ("LAYOUT", "DIALOG"):
        resp = expect(ctx.editor.post(api(MASTER, "/views"),
                                      view_body(ctx.name("m"), viewType=view_type, layoutViewId=layout["id"])),
                      400, "VALIDATION_FAILED", what=f"{view_type} with a layout")
        expect_detail_path_equals(resp, "layoutViewId", what=f"{view_type} with a layout")
    page = create_view(ctx, viewType="PAGE", layoutViewId=layout["id"])
    path = api(MASTER, f"/views/{page['id']}")
    resp = expect(ctx.editor.put(path, {"revision": page["revision"], "viewType": "LAYOUT"}), 400,
                  "VALIDATION_FAILED", what="PAGE with a layout becomes a LAYOUT")
    expect_detail_path_equals(resp, "layoutViewId", what="PAGE with a layout becomes a LAYOUT")
    other = create_view(ctx, viewType="LAYOUT")
    resp = expect(ctx.editor.put(api(MASTER, f"/views/{other['id']}"),
                                 {"revision": other["revision"], "layoutViewId": layout["id"]}),
                  400, "VALIDATION_FAILED", what="a LAYOUT gets a layout")
    expect_detail_path_equals(resp, "layoutViewId", what="a LAYOUT gets a layout")
    ok = expect(ctx.editor.put(path, {"revision": page["revision"], "viewType": "LAYOUT", "layoutViewId": ""}), 200,
                what="becomes a LAYOUT and clears its layout").body
    check(ok.get("viewType") == "LAYOUT" and "layoutViewId" not in ok, "type change with the layout cleared")


@test
def test_view_runtime_by_name(ctx: Ctx):
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    layout = create_view(ctx, viewType="LAYOUT")
    page = create_view(ctx, viewType="PAGE", layoutViewId=layout["id"], parameters=PARAMS)
    path = api(MASTER, f"/views/by-name/{page['name']}/runtime")
    expect(ctx.reader.get(path), 404, "NOT_FOUND", what="reader: DRAFT page by name")
    draft = expect(ctx.editor.get(path), 200, what="editor: DRAFT page by name (exact name resolution)").body
    check(draft.get("id") == page["id"] and draft.get("status") == "DRAFT", "editor resolves the exact name")
    publish_view(ctx.editor, MASTER, page)
    body = expect(ctx.reader.get(path), 200, what="reader: published page by name").body
    check(body.get("id") == page["id"] and body.get("name") == page["name"], "id and name")
    check(body.get("viewType") == "PAGE" and body.get("parameters") == PARAMS, "viewType and parameters")
    check(body.get("content") == DEFAULT_CONTENT, "content")
    # The layout is still a DRAFT: its name is given anyway, the reader cannot read the layout itself.
    check(body.get("layout") == {"id": layout["id"], "name": layout["name"]}, f"layout {body.get('layout')!r}")
    expect(ctx.reader.get(api(MASTER, f"/views/by-name/{layout['name']}/runtime")), 404, "NOT_FOUND",
           what="reader: DRAFT layout by name")
    plain = expect(ctx.editor.get(api(MASTER, f"/views/by-name/{layout['name']}/runtime")), 200).body
    check("layout" not in plain, "no layout member for a view without layout")
    expect(ctx.reader.get(api(MASTER, f"/views/by-name/{ctx.prefix}-no-such-view/runtime")), 404, "NOT_FOUND",
           what="unknown name")
    expect(ctx.reader.get(api(MASTER, "/views/by-name/Not%20A%20Name/runtime")), 404, "NOT_FOUND",
           what="name that does not match the pattern")
    expect(ctx.other.get(api(OTHER, f"/views/by-name/{page['name']}/runtime")), 404, "NOT_FOUND",
           what="the name in another realm")


# `layoutTemplate()` of view-studio/frontend/src/pages/views-page.ts, as the views page sends it with POST /views.
LAYOUT_TEMPLATE = {
    "schemaVersion": 1,
    "UI": {
        "Properties": {"Id": "view-root", "Type": "flex-container", "Area": "View", "Direction": "column", "Gap": 0},
        "Widgets": [
            {"Properties": {"Id": "header", "Type": "flex-container", "Area": "UI", "DisplayLabel": "Header",
                            "Direction": "row", "Gap": 8, "Padding": 12},
             "Widgets": [{"Properties": {"Id": "title", "Type": "value-display", "Area": "UI",
                                         "DisplayLabel": "Page title", "Label": ""}, "Widgets": []}]},
            {"Properties": {"Id": "body", "Type": "flex-container", "Area": "UI", "DisplayLabel": "Body",
                            "Direction": "row", "Gap": 0, "FlexGrow": 1},
             "Widgets": [
                 {"Properties": {"Id": "menu", "Type": "menu-nav", "Area": "UI", "DisplayLabel": "Menu",
                                 "Width": "220px"}, "Widgets": []},
                 {"Properties": {"Id": "slot", "Type": "view-slot", "Area": "UI", "DisplayLabel": "View slot",
                                 "FlexGrow": 1}, "Widgets": []},
             ]},
        ],
    },
    "Data": {},
    "DataBindings": [{"Id": "b-title", "SourceArea": "Location", "SourceId": "Location", "SourceProperty": "title",
                      "SourceBaseType": "STRING", "TargetArea": "UI", "TargetId": "title", "TargetProperty": "Value",
                      "TargetBaseType": "ANY"}],
    "Events": [],
}

# Path of the template's slot (rule 20 reports it there).
TEMPLATE_SLOT_TYPE = "content.UI.Widgets[1].Widgets[1].Properties.Type"


def with_slots(count: int) -> dict:
    """The layout template with `count` view slots in its body row."""
    content = copy.deepcopy(LAYOUT_TEMPLATE)
    body = content["UI"]["Widgets"][1]["Widgets"]
    body[:] = [w for w in body if w["Properties"]["Type"] != "view-slot"]
    body += [node(f"slot{i}", "view-slot") for i in range(1, count + 1)]
    return content


@test
def test_view_layout_template_and_slot_rules(ctx: Ctx):
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    layout = create_view(ctx, viewType="LAYOUT", content=LAYOUT_TEMPLATE)
    check(layout.get("content") == LAYOUT_TEMPLATE, "the template is stored as sent")
    published = publish_view(ctx.editor, MASTER, layout).body
    check(published.get("status") == "PUBLISHED", "the template publishes as a LAYOUT")
    for count in (0, 2):
        bad = create_view(ctx, viewType="LAYOUT", content=with_slots(count))
        resp = publish_view(ctx.editor, MASTER, bad, 400)
        expect(resp, 400, "VALIDATION_FAILED", what=f"layout with {count} slots")
        expect_detail_path_equals(resp, "content.UI", what=f"layout with {count} slots")
    for view_type in ("PAGE", "DIALOG"):
        bad = create_view(ctx, viewType=view_type, content=LAYOUT_TEMPLATE)
        resp = publish_view(ctx.editor, MASTER, bad, 400)
        expect(resp, 400, "VALIDATION_FAILED", what=f"{view_type} with a slot")
        expect_detail_path_equals(resp, TEMPLATE_SLOT_TYPE, what=f"{view_type} with a slot")
    page = create_view(ctx, viewType="PAGE", content=with_slots(0))
    publish_view(ctx.editor, MASTER, page)


def navigate_page(target: str, sources: dict | None = None, bindings: list | None = None) -> dict:
    """A page with a button that runs a NAVIGATE source `Go` and labels bound to the Location area."""
    data = sources if sources is not None else {
        "Go": {"Id": "ds1", "SourceType": "NAVIGATE", "Config": {"view": target, "replace": False, "target": "slot",
                                                                  "params": {"assetId": "a7", "zoom": 2, "live": True}},
               "AutoLoad": False, "LiveWebSocket": False, "RefreshIntervalSec": 0, "Parameters": {}},
        "Web": {"Id": "ds2", "SourceType": "NAVIGATE", "Config": {"url": "https://example.org/help", "newTab": True}},
        "Back": {"Id": "ds3", "SourceType": "NAVIGATE", "Config": {"back": True}},
    }
    return doc(
        root_node("root", "flex-container", [node("go", "button"), node("title", "value-display"),
                                             node("asset", "value-display")]),
        data=data,
        bindings=bindings if bindings is not None else [
            binding("b1", ("Location", "Location", "title", "STRING"), ("UI", "title", "Value", "ANY")),
            binding("b2", ("Location", "Location", "params.assetId", "ANY"), ("UI", "asset", "Value", "ANY")),
            binding("b3", ("Location", "Location", "view", "STRING"), ("Data", "Go", "Parameters.from", "ANY")),
        ],
        events=[event("e1", ("UI", "go", "Clicked"), ("Data", "Go", "Execute"))],
    )


@test
def test_view_navigate_and_location(ctx: Ctx):
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    target = create_view(ctx, viewType="PAGE", parameters=PARAMS)
    page = create_view(ctx, viewType="PAGE", content=navigate_page(target["name"]))
    publish_view(ctx.editor, MASTER, page)
    path = api(MASTER, f"/views/{page['id']}")
    revision = expect(get_view(ctx.editor, MASTER, page["id"]), 200).body["revision"]

    def save(content: dict, status: int, what: str) -> Response:
        nonlocal revision
        resp = expect(ctx.editor.put(path, {"revision": revision, "content": content}), status,
                      "VALIDATION_FAILED" if status == 400 else None, what=what)
        if status == 200:
            revision = resp.body["revision"]
        return resp

    # Save checks: the members of Config and the Location area.
    def nav_source(config: dict) -> dict:
        return {"Go": {"Id": "ds1", "SourceType": "NAVIGATE", "Config": config}}

    for config, detail in (({"view": target["name"], "method": "GET"}, "content.Data.Go.Config.method"),
                           ({"view": target["name"], "target": "dialog"}, "content.Data.Go.Config.target"),
                           ({"view": target["name"], "newTab": "yes"}, "content.Data.Go.Config.newTab"),
                           ({"view": target["name"], "params": {"debug": 1}}, "content.Data.Go.Config.params.debug"),
                           ({"view": target["name"], "params": {"x": {"y": 1}}}, "content.Data.Go.Config.params.x")):
        resp = save(navigate_page(target["name"], sources=nav_source(config), bindings=[]), 400, f"save {config}")
        expect_detail_path_equals(resp, detail, what=f"save {config}")
    resp = save(navigate_page(target["name"], bindings=[
        binding("b1", ("UI", "go", "Label", "STRING"), ("Location", "Location", "title", "STRING"))]), 400,
        "Location as a target")
    expect_detail_path_equals(resp, "content.DataBindings[0].TargetArea", what="Location as a target")
    resp = save(navigate_page(target["name"], bindings=[
        binding("b1", ("Location", "Location", "nope", "STRING"), ("UI", "title", "Value", "ANY"))]), 400,
        "unknown Location field")
    expect_detail_path_equals(resp, "content.DataBindings[0].SourceProperty", what="unknown Location field")

    # Publish checks (rule 21): each of these saves, then publishing is refused.
    for config, detail in (({}, "content.Data.Go.Config"),
                           ({"view": target["name"], "url": "/x"}, "content.Data.Go.Config"),
                           ({"url": "javascript:alert(1)"}, "content.Data.Go.Config.url"),
                           ({"url": "//evil.example/x"}, "content.Data.Go.Config.url"),
                           ({"view": "Not A Name"}, "content.Data.Go.Config.view")):
        save(navigate_page(target["name"], sources=nav_source(config), bindings=[]), 200, f"save {config}")
        resp = expect(ctx.editor.post(api(MASTER, f"/views/{page['id']}/publish"), {"revision": revision}), 400,
                      "VALIDATION_FAILED", what=f"publish {config}")
        expect_detail_path_equals(resp, detail, what=f"publish {config}")
    # An unknown view name is not a publish error (the builder warns; the runtime reports it).
    save(navigate_page(f"{ctx.prefix}-no-such-view"), 200, "unknown target view")
    expect(ctx.editor.post(api(MASTER, f"/views/{page['id']}/publish"), {"revision": revision}), 200,
           what="publish with an unknown target view")


# ---------------------------------------------------------------------------------------------------------------
# menus (docs/navigation.md, "Menus")


def view_item(item_id: str, view_name: str, **extra) -> dict:
    item = {"id": item_id, "label": extra.pop("label", f"Item {item_id}"), "linkType": "VIEW",
            "destination": view_name}
    item.update(extra)
    return item


def menu_ref(item_id: str, menu_name: str, **extra) -> dict:
    item = {"id": item_id, "label": f"Menu {item_id}", "linkType": "MENU", "destination": menu_name}
    item.update(extra)
    return item


def link_item(item_id: str, url: str, **extra) -> dict:
    item = {"id": item_id, "label": f"Link {item_id}", "linkType": "HYPERLINK", "destination": url}
    item.update(extra)
    return item


def menu_body(name: str, items: list | None = None, **extra) -> dict:
    body = {"name": name, "label": f"Test {name}"}
    if items is not None:
        body["items"] = items
    body.update(extra)
    return body


def create_menu(ctx: Ctx, client: Client | None = None, realm: str = MASTER, name: str | None = None,
                items: list | None = None, **extra) -> dict:
    client = client or ctx.editor
    name = name or ctx.name("menu")
    resp = expect(client.post(api(realm, "/menus"), menu_body(name, items, **extra)), 201, what="create menu")
    check(isinstance(resp.body, dict) and resp.body.get("id"), "create menu: no id in response")
    return resp.body


def effective(client: Client, realm: str, name: str, **kw) -> Response:
    return client.get(api(realm, f"/menus/{name}/effective"), **kw)


def eff_ids(items) -> list[str]:
    """Ids of an effective menu's items, depth first."""
    out = []
    for item in items or []:
        out.append(item.get("id"))
        out += eff_ids(item.get("items"))
    return out


def published_simple_view(ctx: Ctx, client: Client, realm: str) -> dict:
    """A published view with the default content (root `flex-container`, a built-in)."""
    admin = ctx.admin if realm == MASTER else ctx.other
    expect(admin.post(api(realm, "/builtins/sync")), 200, what=f"built-in sync in {realm}")
    view = create_view(ctx, client, realm)
    return publish_view(client, realm, view).body


@test
def test_menu_crud(ctx: Ctx):
    name = ctx.name("menu")
    items = [view_item("i1", f"{ctx.prefix}-some-view", params={"line": "L1", "n": 2, "on": True}, isDefault=True),
             {"id": "i2", "label": "Reports", "linkType": "MENU", "items": [view_item("i2a", "daily-report")]},
             link_item("i3", "https://example.org/docs", target="_blank", allowedRoles=["read:assets"])]
    resp = expect(ctx.editor.post(api(MASTER, "/menus"),
                                  menu_body(name, items, icon="menu", allowedRoles=["read:insights"])), 201,
                  what="create")
    m = resp.body
    check((resp.header("location") or "").endswith(f"/menus/{m.get('id')}"), "Location header")
    expected = {"realm": MASTER, "name": name, "label": f"Test {name}", "icon": "menu",
                "allowedRoles": ["read:insights"], "revision": 1, "items": items}
    for key, value in expected.items():
        check(m.get(key) == value, f"{key} is {m.get(key)!r}, expected {value!r}")
    required = {"id", "realm", "name", "allowedRoles", "revision", "createdAt", "updatedAt", "items"}
    allowed = required | {"label", "icon", "createdBy", "updatedBy"}
    check(required <= set(m) <= allowed, f"full object members {sorted(m)}")
    got = expect(ctx.editor.get(api(MASTER, f"/menus/{m['id']}")), 200, what="get").body
    check(got == m, "GET differs from the create answer")
    rows = expect(ctx.editor.get(api(MASTER, f"/menus?q={name}")), 200, what="list").body
    check(m["id"] in [r.get("id") for r in rows], f"list ?q= misses the menu: {[r.get('name') for r in rows]}")
    check(all(name in r.get("name", "") for r in rows), "list ?q= returned a row that does not match")
    check(all("items" not in r for r in rows), "list rows contain items")
    path = api(MASTER, f"/menus/{m['id']}")
    r = expect(ctx.editor.put(path, {"revision": 1, "label": "Renamed"}), 200, what="save").body
    check(r.get("revision") == 2 and r.get("label") == "Renamed" and r.get("items") == items,
          f"after save: revision {r.get('revision')}, label {r.get('label')!r}, items unchanged")
    resp = expect(ctx.editor.put(path, {"revision": 1, "label": "Stale"}), 409, "CONFLICT", what="stale save")
    expect_detail_path_equals(resp, "revision", what="stale save")
    r = expect(ctx.editor.put(path, {"revision": 2, "label": "", "items": []}), 200, what="clear label").body
    check("label" not in r and r.get("items") == [] and r.get("revision") == 3, "label cleared, items replaced")
    expect(ctx.editor.delete(path), 204, what="delete")
    expect(ctx.editor.get(path), 404, "NOT_FOUND", what="GET after delete")
    expect(ctx.editor.delete(path), 404, "NOT_FOUND", what="second delete")


@test
def test_menu_documents_need_write(ctx: Ctx):
    m = create_menu(ctx, items=[view_item("i1", "some-view")])
    for what, resp in (("list", ctx.reader.get(api(MASTER, "/menus"))),
                       ("get", ctx.reader.get(api(MASTER, f"/menus/{m['id']}"))),
                       ("create", ctx.reader.post(api(MASTER, "/menus"), menu_body(ctx.name("menu")))),
                       ("update", ctx.reader.put(api(MASTER, f"/menus/{m['id']}"), {"revision": 1})),
                       ("delete", ctx.reader.delete(api(MASTER, f"/menus/{m['id']}"))),
                       ("preview", ctx.reader.post(api(MASTER, f"/menus/{m['id']}/preview"), {"roles": []}))):
        expect(resp, 403, what=f"reader {what}")
    expect(effective(ctx.norole, MASTER, m["name"]), 403, what="effective without R")
    expect(effective(ctx.reader, MASTER, m["name"]), 200, what="effective with R")


@test
def test_menu_validation(ctx: Ctx):
    deep = view_item("d6", "abc")
    for level in range(5, 0, -1):
        deep = {"id": f"d{level}", "label": "x", "linkType": "MENU", "items": [deep]}
    many_roles = [f"role{i}" for i in range(31)]
    cases = [
        ("javascript: URL", menu_body(ctx.name("menu"), [link_item("j", "javascript:alert(1)")]),
         "items[0].destination"),
        ("JavaScript: URL", menu_body(ctx.name("menu"), [link_item("j", "JavaScript:alert(document.cookie)")]),
         "items[0].destination"),
        ("data: URL", menu_body(ctx.name("menu"), [link_item("j", "data:text/html,<b>x</b>")]),
         "items[0].destination"),
        ("protocol relative URL", menu_body(ctx.name("menu"), [link_item("j", "//evil.example")]),
         "items[0].destination"),
        ("bad target", menu_body(ctx.name("menu"), [link_item("j", "/x", target="_top")]), "items[0].target"),
        ("duplicate item id", menu_body(ctx.name("menu"), [view_item("a", "abc"), view_item("a", "abc")]),
         "items[1].id"),
        ("bad item id", menu_body(ctx.name("menu"), [view_item("a b", "abc")]), "items[0].id"),
        ("two defaults", menu_body(ctx.name("menu"), [view_item("a", "abc", isDefault=True),
                                                      view_item("b", "abc", isDefault=True)]), "items[1].isDefault"),
        ("default on a link", menu_body(ctx.name("menu"), [link_item("a", "/x", isDefault=True)]),
         "items[0].isDefault"),
        ("inline and reference", menu_body(ctx.name("menu"), [menu_ref("a", "other", items=[])]),
         "items[0].destination"),
        ("nested params", menu_body(ctx.name("menu"), [view_item("a", "abc", params={"p": {"x": 1}})]),
         "items[0].params.p"),
        ("depth 6", menu_body(ctx.name("menu"), [deep]), "items[0].items[0].items[0].items[0].items[0].items"),
        ("unknown item member", menu_body(ctx.name("menu"), [view_item("a", "abc", color="red")]),
         "items[0].color"),
        ("blank label", menu_body(ctx.name("menu"), [view_item("a", "abc", label=" ")]), "items[0].label"),
        ("31 roles", menu_body(ctx.name("menu"), [], allowedRoles=many_roles), "allowedRoles"),
        ("bad name", menu_body("Bad Name", []), "name"),
        ("reserved name new", menu_body("new", []), "name"),
        ("unknown body member", menu_body(ctx.name("menu"), [], colour="red"), "colour"),
    ]
    for what, body, path in cases:
        resp = expect(ctx.editor.post(api(MASTER, "/menus"), body), 400, "VALIDATION_FAILED", what=what)
        expect_detail_path_equals(resp, path, what=what)
    m = create_menu(ctx, items=[])
    resp = expect(ctx.editor.put(api(MASTER, f"/menus/{m['id']}"),
                                 {"revision": m["revision"], "items": [link_item("j", "javascript:alert(1)")]}),
                  400, "VALIDATION_FAILED", what="javascript: URL on update")
    expect_detail_path_equals(resp, "items[0].destination", what="javascript: URL on update")
    stored = expect(ctx.editor.get(api(MASTER, f"/menus/{m['id']}")), 200).body
    check(stored.get("items") == [] and stored.get("revision") == m["revision"], "refused update changed the menu")


@test
def test_menu_duplicate_name_409(ctx: Ctx):
    m = create_menu(ctx)
    resp = expect(ctx.editor.post(api(MASTER, "/menus"), menu_body(m["name"], [])), 409, "CONFLICT",
                  what="duplicate menu name")
    expect_detail_path_equals(resp, "name", what="duplicate menu name")


@test
def test_menu_effective_roles_in_other_realm(ctx: Ctx):
    reader, assets = ctx.menu_users()
    view = published_simple_view(ctx, ctx.other, OTHER)
    draft = create_view(ctx, ctx.other, OTHER)
    items = [view_item("open", view["name"]),
             view_item("assets", view["name"], label="Assets only label", allowedRoles=["read:assets"]),
             view_item("admin", view["name"], label="Admin only label", allowedRoles=["write:admin"]),
             view_item("drafted", draft["name"], label="Draft view label"),
             link_item("docs", "https://example.org/docs", target="_blank")]
    m = create_menu(ctx, ctx.other, OTHER, items=items)
    expected = [(reader, ["open", "docs"]), (assets, ["open", "assets", "docs"]),
                (ctx.other, ["open", "admin", "docs"])]
    labels = {"assets": "Assets only label", "admin": "Admin only label", "drafted": "Draft view label"}
    for client, ids in expected:
        resp = expect(effective(client, OTHER, m["name"]), 200, what=f"effective as {client.label}")
        body = resp.body
        check(eff_ids(body.get("items")) == ids, f"{client.label}: ids {eff_ids(body.get('items'))}, expected {ids}")
        check(body.get("name") == m["name"] and body.get("defaultItemId") == "open",
              f"{client.label}: name or defaultItemId {body.get('defaultItemId')!r}")
        text = resp.raw.decode("utf-8")
        check("allowedRoles" not in text, f"{client.label}: allowedRoles in the answer")
        for hidden in set(labels) - set(ids):
            check(f'"{hidden}"' not in text and labels[hidden] not in text,
                  f"{client.label}: trace of hidden item {hidden} in {text}")
        etag = resp.header("etag")
        check(bool(etag), f"{client.label}: no ETag")
        cache = resp.header("cache-control") or ""
        check("private" in cache and "no-cache" in cache, f"{client.label}: Cache-Control {cache!r}")
        again = client.get_if_none_match(api(OTHER, f"/menus/{m['name']}/effective"), etag)
        expect(again, 304, what=f"{client.label}: If-None-Match")
    link = [i for i in expect(effective(reader, OTHER, m["name"]), 200).body["items"] if i["id"] == "docs"][0]
    check(link == {"id": "docs", "label": "Link docs", "linkType": "HYPERLINK",
                   "destination": "https://example.org/docs", "target": "_blank"}, f"hyperlink item {link!r}")


@test
def test_menu_effective_master_roles_and_super_user(ctx: Ctx):
    view = published_simple_view(ctx, ctx.editor, MASTER)
    nobody = f"{ctx.prefix}-no-such-role"
    items = [view_item("all", view["name"]),
             view_item("writers", view["name"], allowedRoles=["write:insights"]),
             view_item("nobody", view["name"], allowedRoles=[nobody])]
    def realm_roles(client: Client) -> set:
        return set((client.claims().get("realm_access") or {}).get("roles") or [])

    reader_realm_roles = sorted(realm_roles(ctx.reader) - {"admin"})
    realm_role = reader_realm_roles[0] if reader_realm_roles else None
    if realm_role:
        # A realm role of the reader's token grants an item the same way as a client role.
        items.append(view_item("realmrole", view["name"], allowedRoles=[realm_role]))
    else:
        print("  note: the reader's token has no realm roles; the realm role part is skipped")
    m = create_menu(ctx, items=items)
    for client, ids in ((ctx.reader, ["all"]), (ctx.editor, ["all", "writers"]),
                        (ctx.su, ["all", "writers", "nobody"])):
        want = list(ids)
        if realm_role and (client is ctx.su or realm_role in realm_roles(client)):
            want.append("realmrole")
        body = expect(effective(client, MASTER, m["name"]), 200, what=f"effective as {client.label}").body
        check(eff_ids(body.get("items")) == want, f"{client.label}: ids {eff_ids(body.get('items'))}, expected {want}")
    closed = create_menu(ctx, items=[view_item("x", view["name"])], allowedRoles=[nobody])
    body = expect(effective(ctx.reader, MASTER, closed["name"]), 200, what="menu not allowed: still 200").body
    check(body.get("items") == [] and "defaultItemId" not in body, f"menu not allowed: {body!r}")
    body = expect(effective(ctx.su, MASTER, closed["name"]), 200, what="super user").body
    check(eff_ids(body.get("items")) == ["x"], "super user sees the closed menu")


@test
def test_menu_preview_matches_effective(ctx: Ctx):
    view = published_simple_view(ctx, ctx.editor, MASTER)
    nobody = f"{ctx.prefix}-no-such-role"
    m = create_menu(ctx, items=[view_item("all", view["name"]),
                                view_item("writers", view["name"], allowedRoles=["write:insights"]),
                                view_item("nobody", view["name"], allowedRoles=[nobody])])
    preview = api(MASTER, f"/menus/{m['id']}/preview")
    for roles, client in ((["read:insights"], ctx.reader), (["read:insights", "write:insights"], ctx.editor)):
        p = expect(ctx.editor.post(preview, {"roles": roles, "superUser": False}), 200, what=f"preview {roles}").body
        e = expect(effective(client, MASTER, m["name"]), 200).body
        check(p == e, f"preview {roles} differs from the effective menu of {client.label}: {p} / {e}")
    p = expect(ctx.editor.post(preview, {"superUser": True}), 200, what="preview as super user").body
    check(p == expect(effective(ctx.su, MASTER, m["name"]), 200).body, "preview superUser differs from super user")
    check(eff_ids(p.get("items")) == ["all", "writers", "nobody"], f"super user preview {eff_ids(p.get('items'))}")
    p = expect(ctx.editor.post(preview, {}), 200, what="preview without roles").body
    check(eff_ids(p.get("items")) == ["all"], f"preview without roles {eff_ids(p.get('items'))}")
    p = expect(ctx.editor.post(preview, {"roles": [nobody]}), 200).body
    check(eff_ids(p.get("items")) == ["all", "nobody"], f"preview with the rare role {eff_ids(p.get('items'))}")
    for what, body, path in (("roles not an array", {"roles": "read:insights"}, "roles"),
                             ("role not a string", {"roles": [1]}, "roles[0]"),
                             ("superUser not a boolean", {"superUser": "yes"}, "superUser"),
                             ("unknown member", {"role": []}, "role")):
        resp = expect(ctx.editor.post(preview, body), 400, "VALIDATION_FAILED", what=what)
        expect_detail_path_equals(resp, path, what=what)
    expect(ctx.editor.post(api(MASTER, "/menus/00000000-0000-4000-8000-000000000000/preview"), {}), 404,
           "NOT_FOUND", what="preview of an unknown id")
    expect(ctx.editor.post(api(MASTER, "/menus/not-a-uuid/preview"), {}), 404, "NOT_FOUND", what="malformed id")


@test
def test_menu_cycle_between_two_menus(ctx: Ctx):
    view = published_simple_view(ctx, ctx.editor, MASTER)
    a_name, b_name = ctx.name("menu"), ctx.name("menu")
    a = create_menu(ctx, name=a_name, items=[view_item("a1", view["name"]), menu_ref("toB", b_name)])
    b = create_menu(ctx, name=b_name, items=[view_item("b1", view["name"]), menu_ref("toA", a_name)])
    body = expect(effective(ctx.reader, MASTER, a_name), 200, what="effective of a").body
    check(eff_ids(body.get("items")) == ["a1", "toB", "toB/b1"], f"a: {eff_ids(body.get('items'))}")
    check("toA" not in json.dumps(body), "the cycle back to a leaves no item")
    body = expect(effective(ctx.reader, MASTER, b_name), 200, what="effective of b").body
    check(eff_ids(body.get("items")) == ["b1", "toA", "toA/a1"], f"b: {eff_ids(body.get('items'))}")
    resp = expect(ctx.editor.delete(api(MASTER, f"/menus/{a['id']}")), 409, "IN_USE", what="delete a")
    expect_detail_path_equals(resp, b_name, what="delete a")
    resp = expect(ctx.editor.delete(api(MASTER, f"/menus/{b['id']}")), 409, "IN_USE", what="delete b")
    expect_detail_path_equals(resp, a_name, what="delete b")
    expect(ctx.editor.put(api(MASTER, f"/menus/{a['id']}"),
                          {"revision": a["revision"], "items": [view_item("a1", view["name"])]}), 200,
           what="break the cycle")
    expect(ctx.editor.delete(api(MASTER, f"/menus/{b['id']}")), 204, what="delete b afterwards")
    expect(ctx.editor.delete(api(MASTER, f"/menus/{a['id']}")), 204, what="delete a afterwards")


@test
def test_menu_delete_protection_counts_menu_references_only(ctx: Ctx):
    child = create_menu(ctx, items=[view_item("c1", "abc")])
    # A VIEW item whose destination happens to equal the menu's name does not reference the menu.
    create_menu(ctx, items=[view_item("v", child["name"])])
    parent = create_menu(ctx, items=[{"id": "g", "label": "Group", "linkType": "MENU",
                                      "items": [menu_ref("deep", child["name"])]}])
    resp = expect(ctx.editor.delete(api(MASTER, f"/menus/{child['id']}")), 409, "IN_USE",
                  what="delete a referenced menu")
    paths = [d.get("path") for d in resp.body["details"]]
    check(paths == [parent["name"]], f"blocking menus {paths}, expected only {parent['name']}")
    expect(ctx.editor.delete(api(MASTER, f"/menus/{parent['id']}")), 204, what="delete the parent")
    expect(ctx.editor.delete(api(MASTER, f"/menus/{child['id']}")), 204, what="delete the child afterwards")


@test
def test_menu_view_items_of_unpublished_views_omitted(ctx: Ctx):
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    draft = create_view(ctx)
    m = create_menu(ctx, items=[view_item("d", draft["name"], isDefault=True),
                                view_item("gone", f"{ctx.prefix}-no-such-view"),
                                {"id": "g", "label": "Group", "linkType": "MENU",
                                 "items": [view_item("g1", draft["name"])]}])
    body = expect(effective(ctx.editor, MASTER, m["name"]), 200, what="before publish").body
    check(body.get("items") == [] and "defaultItemId" not in body, f"before publish: {body!r}")
    publish_view(ctx.editor, MASTER, draft)
    body = expect(effective(ctx.reader, MASTER, m["name"]), 200, what="after publish").body
    check(eff_ids(body.get("items")) == ["d", "g", "g1"], f"after publish: {eff_ids(body.get('items'))}")
    check(body.get("defaultItemId") == "d", f"defaultItemId {body.get('defaultItemId')!r}")


@test
def test_menu_effective_unknown_and_other_realm(ctx: Ctx):
    expect(effective(ctx.reader, MASTER, f"{ctx.prefix}-no-such-menu"), 404, "NOT_FOUND", what="unknown name")
    expect(effective(ctx.reader, MASTER, "Not-A-Name"), 404, "NOT_FOUND", what="name off the pattern")
    foreign = create_menu(ctx, ctx.other, OTHER, items=[])
    expect(effective(ctx.reader, MASTER, foreign["name"]), 404, "NOT_FOUND", what="menu of another realm by name")
    expect(ctx.editor.get(api(MASTER, f"/menus/{foreign['id']}")), 404, "NOT_FOUND", what="foreign id")
    expect(ctx.editor.delete(api(MASTER, f"/menus/{foreign['id']}")), 404, "NOT_FOUND", what="foreign delete")
    rows = expect(ctx.editor.get(api(MASTER, f"/menus?q={foreign['name']}")), 200).body
    check(rows == [], "the list shows a menu of another realm")


# ---------------------------------------------------------------------------------------------------------------
# presentation: localization, themes and state definitions (docs/presentation.md)
#
# Localization rows belong to the realm, not to a run. Writes therefore go to the fixture realm OTHER and
# use run prefixed keys or the private use language id `qaa`; every test restores what it found: rows it created are
# deleted, keys it added to rows that existed are removed. Only the `default` row cannot be deleted (by contract): if
# a test had to create it, it stays with the keys it had before (none). The realm's default theme is only changed in
# OTHER and restored afterwards.


def l10n(realm: str, tail: str = "") -> str:
    return api(realm, "/localization" + (f"/{tail}" if tail else ""))


def patch(client: Client, path: str, body) -> Response:
    return client.request("PATCH", path, json_body=body)


def l10n_row(client: Client, realm: str, locale: str) -> dict | None:
    resp = expect(client.get(l10n(realm, locale)), (200, 404), what=f"GET /localization/{locale}")
    return resp.body if resp.status == 200 else None


def l10n_restore(client: Client, realm: str, locale: str, existed: bool, keys: list[str]) -> None:
    """Undo a test's writes to one locale: delete the row it created, or remove its keys from a row that existed."""
    row = l10n_row(client, realm, locale)
    if row is None:
        return
    if not existed and locale != "default":
        expect(client.delete(l10n(realm, f"{locale}?revision={row['revision']}")), 204, what=f"delete {locale}")
        return
    ours = [k for k in keys if k in row.get("tokens", {})]
    if ours:
        expect(patch(client, l10n(realm, locale), {"revision": row["revision"], "remove": ours}), 200,
               what=f"remove the test keys from {locale}")


def reader_of(ctx: Ctx, realm: str) -> Client:
    """A client with R only, if the fixtures have one in this realm; else the realm's admin."""
    if realm == MASTER:
        return ctx.reader
    return ctx.other_reader or ctx.other


@test
def test_l10n_system_default_and_refusals(ctx: Ctx):
    body = expect(ctx.reader.get(l10n(MASTER)), 200, what="list as reader").body
    locales = body.get("locales")
    check(isinstance(locales, list) and len(locales) >= 2, f"locales {locales!r}")
    first, second = locales[0], locales[1]
    check(first.get("locale") == "system" and first.get("readOnly") is True and first.get("keys", 0) >= 20,
          f"system first, read only, with the built-in keys: {first!r}")
    check(second.get("locale") == "default" and second.get("readOnly") is False, f"default second: {second!r}")
    ids = [x.get("locale") for x in locales[2:]]
    check(ids == sorted(ids), f"languages by id: {ids}")
    system = expect(ctx.reader.get(l10n(MASTER, "system")), 200, what="GET system").body
    check(system.get("readOnly") is True and system.get("revision") == 0, "system is read only, revision 0")
    check(system.get("tokens", {}).get("vs.table.next", {}).get("value") == "Next", "system holds vs.table.next")
    expect(ctx.reader.get(l10n(MASTER, "default")), 200, what="GET default (also before its row exists)")
    expect(ctx.reader.get(l10n(MASTER, "Not_A_Locale")), 404, "NOT_FOUND", what="locale off the pattern")
    for what, resp in (("PUT system", ctx.editor.put(l10n(MASTER, "system"), {"revision": 0, "tokens": {}})),
                       ("PATCH system", patch(ctx.editor, l10n(MASTER, "system"), {"revision": 0})),
                       ("DELETE system", ctx.editor.delete(l10n(MASTER, "system?revision=0"))),
                       ("DELETE default", ctx.editor.delete(l10n(MASTER, "default?revision=0")))):
        expect_detail_path_equals(expect(resp, 400, "VALIDATION_FAILED", what=what), "locale", what=what)
    resp = expect(ctx.editor.put(l10n(MASTER, "TR"), {"revision": 0, "tokens": {}}), 400, "VALIDATION_FAILED",
                  what="PUT with a bad locale id")
    expect_detail_path_equals(resp, "locale", what="PUT with a bad locale id")
    # A reader cannot write; nothing is written by these calls (the platform refuses them).
    for what, resp in (("PUT", ctx.reader.put(l10n(MASTER, "qaa"), {"revision": 0, "tokens": {}})),
                       ("PATCH", patch(ctx.reader, l10n(MASTER, "qaa"), {"revision": 0})),
                       ("DELETE", ctx.reader.delete(l10n(MASTER, "qaa?revision=1")))):
        expect(resp, 403, what=f"reader {what}")
    expect(ctx.norole.get(l10n(MASTER)), 403, what="list without R")
    expect(ctx.norole.get(l10n(MASTER, "effective")), 403, what="effective without R")


@test
def test_l10n_system_for_a_lookup_locale(ctx: Ctx):
    """GET /localization/system?locale=: the system layer as the lookup of that locale uses it (read only)."""
    english = expect(ctx.reader.get(l10n(MASTER, "system")), 200, what="GET system").body
    check(english.get("requested") == "default", f"without locale: default, got {english.get('requested')!r}")
    shipped = english.get("translations")
    check(isinstance(shipped, list) and "tr" in shipped, f"the shipped translations: {shipped!r}")
    english_tokens = english.get("tokens", {})
    tr = expect(ctx.reader.get(l10n(MASTER, "system?locale=tr")), 200, what="GET system?locale=tr").body
    check(tr.get("locale") == "system" and tr.get("readOnly") is True and tr.get("revision") == 0
          and tr.get("requested") == "tr", f"system table for tr: {dict((k, v) for k, v in tr.items() if k != 'tokens')!r}")
    tr_tokens = tr.get("tokens", {})
    check(set(tr_tokens) == set(english_tokens), "the same keys as the English table")
    translated = system_translation(["tr", "default"])
    wrong = [k for k, e in english_tokens.items()
             if tr_tokens.get(k, {}).get("value") != translated.get(k, e.get("value"))]
    check(not wrong, f"texts that are not the tr translation (or English where it has none): {wrong[:5]}")
    check(tr_tokens.get("vs.table.next", {}).get("value") == translated.get("vs.table.next"), "vs.table.next in tr")
    check(all(tr_tokens[k].get("context") == e.get("context") for k, e in english_tokens.items()),
          "the context stays the English one")
    tr_tr = expect(ctx.reader.get(l10n(MASTER, "system?locale=tr-TR")), 200, what="GET system?locale=tr-TR").body
    check(tr_tr.get("tokens") == tr_tokens, "tr-TR gets the tr translation through the chain")
    qaa = expect(ctx.reader.get(l10n(MASTER, "system?locale=qaa")), 200, what="GET system?locale=qaa").body
    check(qaa.get("tokens") == english_tokens, "a language without a translation gets the English texts")
    for bad in ("system", "TR", "x"):
        resp = expect(ctx.reader.get(l10n(MASTER, f"system?locale={bad}")), 400, "VALIDATION_FAILED",
                      what=f"system?locale={bad}")
        expect_detail_path_equals(resp, "locale", what=f"system?locale={bad}")
    expect(ctx.norole.get(l10n(MASTER, "system?locale=tr")), 403, what="system?locale= without R")


@test
def test_l10n_crud_stale_and_limits(ctx: Ctx):
    client, realm, loc = ctx.other, OTHER, "qaa"
    check(l10n_row(client, realm, loc) is None, f"locale {loc} exists in {realm}: delete the left-over first")
    k1, k2 = f"{ctx.prefix}.one", f"{ctx.prefix}.two"
    try:
        row = expect(client.put(l10n(realm, loc), {"revision": 0, "tokens": {k1: {"value": "A", "context": "c"}}}),
                     200, what="PUT revision 0 creates").body
        check(row == {"locale": loc, "revision": 1, "readOnly": False,
                      "tokens": {k1: {"value": "A", "context": "c"}}}, f"created row {row!r}")
        resp = expect(client.put(l10n(realm, loc), {"revision": 0, "tokens": {}}), 409, "CONFLICT",
                      what="revision 0 on an existing row")
        expect_detail_path_equals(resp, "revision", what="revision 0 on an existing row")
        row = expect(patch(client, l10n(realm, loc), {"revision": 1, "set": {k2: {"value": "B"}}, "remove": [k1]}),
                     200, what="PATCH").body
        check(row.get("revision") == 2 and row.get("tokens") == {k2: {"value": "B"}}, f"after PATCH {row!r}")
        resp = expect(patch(client, l10n(realm, loc), {"revision": 1, "set": {k1: {"value": "x"}}}), 409, "CONFLICT",
                      what="stale PATCH")
        expect_detail_path_equals(resp, "revision", what="stale PATCH")
        bad = [({"revision": 2, "tokens": {"a b": {"value": "x"}}}, "tokens"),
               ({"revision": 2, "tokens": {k1: {"value": "x" * 2001}}}, f"tokens.{k1}.value"),
               ({"revision": 2, "tokens": {k1: {"value": "x", "context": "c" * 501}}}, f"tokens.{k1}.context"),
               ({"revision": 2, "tokens": {k1: {"value": "x", "note": "n"}}}, f"tokens.{k1}.note"),
               ({"revision": 2, "tokens": {k1: "plain"}}, f"tokens.{k1}"),
               ({"revision": 2}, "tokens"),
               ({"revision": 2, "tokens": {}, "extra": 1}, "extra"),
               ({"revision": 2, "tokens": {f"k{i}": {"value": "v"} for i in range(5001)}}, "tokens")]
        for body, path in bad:
            resp = expect(client.put(l10n(realm, loc), body), 400, "VALIDATION_FAILED", what=f"invalid PUT ({path})")
            expect_details(resp, path, what=f"invalid PUT ({path})")
        resp = expect(patch(client, l10n(realm, loc), {"revision": 2, "set": {k1: {"value": "x"}}, "remove": [k1]}),
                      400, "VALIDATION_FAILED", what="a key in set and remove")
        expect_details(resp, "remove[0]", what="a key in set and remove")
        big = {"revision": 2, "tokens": {k1: {"value": "x" * (MiB + 10)}}}
        expect(client.put(l10n(realm, loc), big), 413, "TOO_LARGE", what="body over 1 MiB")
        listed = expect(client.get(l10n(realm)), 200).body["locales"]
        mine = [x for x in listed if x.get("locale") == loc]
        check(len(mine) == 1 and mine[0].get("keys") == 1 and mine[0].get("revision") == 2, f"listed: {mine!r}")
        expect_detail_path_equals(expect(client.delete(l10n(realm, loc)), 400, "VALIDATION_FAILED",
                                         what="DELETE without revision"), "revision")
        expect(client.delete(l10n(realm, f"{loc}?revision=1")), 409, "CONFLICT", what="stale DELETE")
        expect(client.delete(l10n(realm, f"{loc}?revision=2")), 204, what="DELETE")
        expect(client.get(l10n(realm, loc)), 404, "NOT_FOUND", what="GET after DELETE")
        expect(client.delete(l10n(realm, f"{loc}?revision=2")), 404, "NOT_FOUND", what="second DELETE")
        resp = expect(client.put(l10n(realm, loc), {"revision": 3, "tokens": {}}), 409, "CONFLICT",
                      what="a revision other than 0 for a missing row")
        expect_detail_path_equals(resp, "revision", what="a revision other than 0 for a missing row")
    finally:
        l10n_restore(client, realm, loc, False, [k1, k2])


@test
def test_l10n_effective_fallback_and_etag(ctx: Ctx):
    client, realm = ctx.other, OTHER
    reader = reader_of(ctx, realm)
    k1, k2, k3, missing = (f"{ctx.prefix}.k1", f"{ctx.prefix}.k2", f"{ctx.prefix}.k3", f"{ctx.prefix}.missing")
    keys = [k1, k2, k3]
    plan = {"tr-TR": {k1: "tr-TR one"},
            "tr": {k1: "tr one", k2: "tr two"},
            "default": {k1: "default one", k2: "default two", k3: "default three"}}
    before = {loc: l10n_row(client, realm, loc) for loc in plan}
    try:
        for loc, values in plan.items():
            revision = before[loc]["revision"] if before[loc] else 0
            expect(patch(client, l10n(realm, loc), {"revision": revision,
                                                     "set": {k: {"value": v} for k, v in values.items()}}),
                   200, what=f"PATCH {loc}")
        system = expect(client.get(l10n(realm, "system")), 200).body["tokens"]
        rows = {loc: l10n_row(client, realm, loc)["tokens"] for loc in plan}

        def expected(key: str, chain: list[str]):
            for loc in chain:
                if key in rows[loc]:
                    return rows[loc][key]["value"]
            translated = system_translation(chain)
            if key in translated:
                return translated[key]
            return system[key]["value"] if key in system else None

        path = l10n(realm, "effective?locale=tr-TR")
        resp = expect(reader.get(path), 200, what="effective tr-TR")
        eff = resp.body
        check(eff.get("requested") == "tr-TR" and eff.get("resolved") == "tr-TR", f"requested/resolved {eff!r}"[:300])
        tokens = eff.get("tokens", {})
        check(tokens.get(k1) == "tr-TR one", f"{k1} from tr-TR: {tokens.get(k1)!r}")
        check(tokens.get(k2) == "tr two", f"{k2} from tr: {tokens.get(k2)!r}")
        check(tokens.get(k3) == "default three", f"{k3} from default: {tokens.get(k3)!r}")
        chain = ["tr-TR", "tr", "default"]
        check(tokens.get("vs.table.next") == expected("vs.table.next", chain), "vs.table.next through the chain")
        check(tokens.get("vs.chart.empty") == expected("vs.chart.empty", chain), "vs.chart.empty through the chain")
        check(missing not in tokens, "a key found nowhere is not in the answer")
        locales = eff.get("locales", [])
        check(locales[:1] == ["default"] and {"tr", "tr-TR"} <= set(locales) and "system" not in locales,
              f"locales {locales}")
        etag = resp.header("etag")
        check(etag and etag.startswith('"'), f"ETag {etag!r}")
        check(resp.header("cache-control") == "private, no-cache", f"Cache-Control {resp.header('cache-control')!r}")
        expect(reader.get_if_none_match(path, etag), 304, what="If-None-Match")
        # tr-CY has no row: tr, then default.
        cy = expect(reader.get(l10n(realm, "effective?locale=tr-CY")), 200, what="effective tr-CY").body
        check(cy.get("resolved") == "tr" and cy["tokens"].get(k1) == "tr one" and cy["tokens"].get(k3) == "default three",
              f"tr-CY falls back to tr and default: {cy.get('resolved')!r}")
        plain = expect(reader.get(l10n(realm, "effective")), 200, what="effective without locale").body
        check(plain.get("requested") == "default" and plain.get("resolved") == "default"
              and plain["tokens"].get(k1) == "default one", "no locale is default")
        system_only = system.get("vs.table.next", {}).get("value")
        if "vs.table.next" not in rows["default"]:
            check(plain["tokens"].get("vs.table.next") == system_only, "system under default")
        expect_detail_path_equals(expect(reader.get(l10n(realm, "effective?locale=system")), 400,
                                         "VALIDATION_FAILED", what="locale system"), "locale")
        # A change gives a new ETag.
        row = l10n_row(client, realm, "tr-TR")
        expect(patch(client, l10n(realm, "tr-TR"), {"revision": row["revision"], "set": {k1: {"value": "changed"}}}),
               200, what="change tr-TR")
        again = expect(reader.get_if_none_match(path, etag), 200, what="old ETag after a change")
        check(again.body["tokens"].get(k1) == "changed" and again.header("etag") != etag, "new body and ETag")
    finally:
        for loc in plan:
            l10n_restore(client, realm, loc, before[loc] is not None, keys)


THEME_TOKENS = {"--vs-surface": "#12181f", "--or-app-color4": "#4d9d2a"}


def create_theme(ctx: Ctx, client: Client | None = None, realm: str = MASTER, name: str | None = None,
                 **extra) -> dict:
    client = client or ctx.editor
    body = {"name": name or ctx.name("theme"), "displayName": "Test theme", "tokens": dict(THEME_TOKENS)}
    body.update(extra)
    resp = expect(client.post(api(realm, "/themes"), body), 201, what="create theme")
    return resp.body


def theme_items(client: Client, realm: str, q: str) -> list[dict]:
    body = expect(client.get(api(realm, f"/themes?q={q}")), 200, what="list themes").body
    check(isinstance(body, dict) and isinstance(body.get("items"), list), f"list body {str(body)[:200]}")
    return body["items"]


@test
def test_theme_crud_and_roles(ctx: Ctx):
    name = ctx.name("theme")
    resp = expect(ctx.editor.post(api(MASTER, "/themes"),
                                  {"name": name, "displayName": "Night shift", "description": "d",
                                   "tokens": THEME_TOKENS}), 201, what="create")
    t = resp.body
    check((resp.header("location") or "").endswith(f"/themes/{t.get('id')}"), "Location header")
    for key, value in {"name": name, "displayName": "Night shift", "description": "d", "isDefault": False,
                       "tokens": THEME_TOKENS, "revision": 1}.items():
        check(t.get(key) == value, f"{key} is {t.get(key)!r}, expected {value!r}")
    check({"id", "createdAt", "updatedAt"} <= set(t), f"members {sorted(t)}")
    path = api(MASTER, f"/themes/{t['id']}")
    check(expect(ctx.reader.get(path), 200, what="reader GET").body == t, "GET equals the create answer")
    check(expect(ctx.reader.get(api(MASTER, f"/themes/by-name/{name}")), 200, what="by name").body == t, "by name")
    items = theme_items(ctx.reader, MASTER, name)
    check([i.get("id") for i in items] == [t["id"]], f"list ?q= {[i.get('name') for i in items]}")
    check(items[0].get("tokenCount") == 2 and items[0].get("usedBy") == 0 and "tokens" not in items[0],
          f"list item {items[0]!r}")
    expect(ctx.reader.get(api(MASTER, f"/themes/by-name/{ctx.prefix}-no-such-theme")), 404, "NOT_FOUND")
    expect(ctx.reader.get(api(MASTER, "/themes/not-a-uuid")), 404, "NOT_FOUND", what="malformed id")
    expect(ctx.other.get(api(OTHER, f"/themes/{t['id']}")), 404, "NOT_FOUND", what="id of another realm")
    for what, r in (("create", ctx.reader.post(api(MASTER, "/themes"), {"name": ctx.name("theme"),
                                                                         "displayName": "x"})),
                    ("update", ctx.reader.put(path, {"revision": 1})),
                    ("delete", ctx.reader.delete(f"{path}?revision=1"))):
        expect(r, 403, what=f"reader {what}")
    expect(ctx.norole.get(api(MASTER, "/themes")), 403, what="list without R")
    expect_detail_path_equals(expect(ctx.editor.post(api(MASTER, "/themes"), {"name": name, "displayName": "x"}),
                                     409, "CONFLICT", what="duplicate name"), "name")
    resp = expect(ctx.editor.post(api(MASTER, "/themes"), {"name": "new", "displayName": "x"}), 400,
                  "VALIDATION_FAILED", what="reserved name")
    expect_detail_path_equals(resp, "name", what="reserved name")
    expect_details(expect(ctx.editor.post(api(MASTER, "/themes"), {"name": ctx.name("theme")}), 400,
                          "VALIDATION_FAILED", what="no displayName"), "displayName")
    r = expect(ctx.editor.put(path, {"revision": 1, "displayName": "Renamed", "tokens": {"--vs-text": "#eeeeee"}}),
               200, what="save").body
    check(r.get("revision") == 2 and r.get("displayName") == "Renamed" and r.get("tokens") == {"--vs-text": "#eeeeee"}
          and r.get("description") == "d", f"after save {r!r}")
    expect_detail_path_equals(expect(ctx.editor.put(path, {"revision": 1, "displayName": "Stale"}), 409, "CONFLICT",
                                     what="stale save"), "revision")
    r = expect(ctx.editor.put(path, {"revision": 2, "description": ""}), 200, what="clear description").body
    check("description" not in r and r.get("revision") == 3, "description cleared")
    expect_detail_path_equals(expect(ctx.editor.delete(path), 400, "VALIDATION_FAILED",
                                     what="DELETE without revision"), "revision")
    expect_detail_path_equals(expect(ctx.editor.delete(f"{path}?revision=2"), 409, "CONFLICT", what="stale DELETE"),
                              "revision")
    expect(ctx.editor.delete(f"{path}?revision=3"), 204, what="DELETE")
    expect(ctx.editor.get(path), 404, "NOT_FOUND", what="GET after DELETE")


@test
def test_theme_token_rules(ctx: Ctx):
    refused = {"--vs-surface": "url(https://example.org/x.png)", "--vs-text": "EXPRESSION(alert(1))",
               "--vs-border": "red; background: blue", "--vs-radius": "4px}", "--vs-font-family": "@import x",
               "--vs-a": "javascript:alert(1)", "--vs-b": "a\nb", "--vs-c": "x" * 201, "--vs-d": " #fff",
               "--vs-e": "<b>", "--vs-f": "image-set(\"x.png\" 1x)", "--foo-bar": "#fff", "--vs-g": 4}
    for token, value in refused.items():
        resp = expect(ctx.editor.post(api(MASTER, "/themes"), {"name": ctx.name("theme"), "displayName": "x",
                                                               "tokens": {token: value}}),
                      400, "VALIDATION_FAILED", what=f"token {token}: {str(value)[:30]!r}")
        expect_detail_path_equals(resp, f"tokens.{token}", what=f"token {token}")
    many = {f"--vs-t{i}": "1px" for i in range(201)}
    expect_detail_path_equals(expect(ctx.editor.post(api(MASTER, "/themes"), {"name": ctx.name("theme"),
                                                                               "displayName": "x", "tokens": many}),
                                     400, "VALIDATION_FAILED", what="201 tokens"), "tokens")
    t = create_theme(ctx, tokens={f"--vs-t{i}": "1px" for i in range(200)})
    check(len(t.get("tokens", {})) == 200, "200 tokens are accepted")
    resp = expect(ctx.editor.put(api(MASTER, f"/themes/{t['id']}"),
                                 {"revision": t["revision"], "tokens": {"--vs-surface": "URL(x)"}}),
                  400, "VALIDATION_FAILED", what="url( on update")
    expect_detail_path_equals(resp, "tokens.--vs-surface", what="url( on update")


@test
def test_theme_on_views_runtime_and_in_use(ctx: Ctx):
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    t = create_theme(ctx)
    for bad in (str(uuid.uuid4()), "not-a-uuid"):
        resp = expect(ctx.editor.post(api(MASTER, "/views"), view_body(ctx.name("m"), themeId=bad)), 400,
                      "VALIDATION_FAILED", what=f"unknown themeId {bad}")
        expect_detail_path_equals(resp, "themeId", what="unknown themeId")
    foreign = create_theme(ctx, ctx.other, OTHER)
    expect_detail_path_equals(expect(ctx.editor.post(api(MASTER, "/views"),
                                                     view_body(ctx.name("m"), themeId=foreign["id"])),
                                     400, "VALIDATION_FAILED", what="theme of another realm"), "themeId")
    view = create_view(ctx, themeId=t["id"])
    check(view.get("themeId") == t["id"], f"themeId {view.get('themeId')!r}")
    view = publish_view(ctx.editor, MASTER, view).body
    short = {"id": t["id"], "name": t["name"], "revision": t["revision"], "tokens": THEME_TOKENS}
    for path in (api(MASTER, f"/views/by-name/{view['name']}/runtime"), api(MASTER, f"/views/{view['id']}/runtime")):
        body = expect(ctx.reader.get(path), 200, what=f"reader runtime {path}").body
        check(body.get("id") == view["id"] and body.get("theme") == short, f"theme member {body.get('theme')!r}")
    check(theme_items(ctx.reader, MASTER, t["name"])[0].get("usedBy") == 1, "usedBy counts the view")
    tpath = api(MASTER, f"/themes/{t['id']}")
    resp = expect(ctx.editor.delete(f"{tpath}?revision={t['revision']}"), 409, "IN_USE", what="delete in use")
    # docs/packaging.md, "Delete protection": the usedBy entries are those of GET /usage.
    used = resp.body.get("usedBy") or []
    check(len(used) == 1 and resp.body.get("count") == 1, f"usedBy {used!r}")
    check({k: used[0].get(k) for k in ("kind", "id", "name", "displayName", "role")}
          == {"kind": "view", "id": view["id"], "name": view["name"], "displayName": view["displayName"],
              "role": "theme"} and used[0].get("paths") == ["themeId"], f"usedBy {used!r}")
    expect_detail_path_equals(resp, view["name"], what="delete in use")
    expect(ctx.editor.get(tpath), 200, what="the theme is still there")
    expect(ctx.editor.delete(f"{tpath}?revision={t['revision']}&force=maybe"), 400, "VALIDATION_FAILED",
           what="force must be a boolean")
    expect(ctx.editor.delete(f"{tpath}?revision={t['revision']}&force=true"), 204, what="forced delete")
    after = expect(get_view(ctx.editor, MASTER, view["id"]), 200).body
    check("themeId" not in after, "the view falls back to no theme")
    body = expect(ctx.reader.get(api(MASTER, f"/views/{view['id']}/runtime")), 200).body
    check("theme" not in body, "no theme member without a theme")
    # themeId on update: set, then "" clears it.
    t2 = create_theme(ctx)
    r = expect(ctx.editor.put(api(MASTER, f"/views/{view['id']}"), {"revision": after["revision"],
                                                                    "themeId": t2["id"]}), 200, what="set").body
    check(r.get("themeId") == t2["id"], "themeId set on update")
    r = expect(ctx.editor.put(api(MASTER, f"/views/{view['id']}"), {"revision": r["revision"], "themeId": ""}), 200,
               what="clear").body
    check("themeId" not in r, "\"\" clears themeId")


@test
def test_theme_single_default_per_realm(ctx: Ctx):
    client, realm = ctx.other, OTHER
    reader = reader_of(ctx, realm)
    orig = expect(reader.get(api(realm, "/themes/default")), (200, 204), what="default theme before").body
    orig = orig if isinstance(orig, dict) and orig.get("id") else None
    try:
        a = create_theme(ctx, client, realm, isDefault=True)
        check(a.get("isDefault") is True, "a is the default")
        got = expect(reader.get(api(realm, "/themes/default")), 200, what="default is a").body
        check(got == {"id": a["id"], "name": a["name"], "revision": a["revision"], "tokens": THEME_TOKENS},
              f"short form {got!r}")
        b = create_theme(ctx, client, realm, isDefault=True)
        a_now = expect(client.get(api(realm, f"/themes/{a['id']}")), 200).body
        check(a_now.get("isDefault") is False and a_now.get("revision") == a["revision"] + 1,
              f"a lost the flag (revision + 1): {a_now.get('isDefault')!r}, {a_now.get('revision')!r}")
        check(expect(reader.get(api(realm, "/themes/default")), 200).body.get("id") == b["id"], "default is b")
        defaults = [i for i in theme_items(client, realm, "") if i.get("isDefault")]
        check([d.get("id") for d in defaults] == [b["id"]], f"exactly one default: {[d.get('name') for d in defaults]}")
        r = expect(client.put(api(realm, f"/themes/{a['id']}"), {"revision": a_now["revision"], "isDefault": True}),
                   200, what="a again").body
        check(r.get("isDefault") is True, "a is the default again")
        b_now = expect(client.get(api(realm, f"/themes/{b['id']}")), 200).body
        check(b_now.get("isDefault") is False, "b lost the flag")
        expect(client.put(api(realm, f"/themes/{a['id']}"), {"revision": r["revision"], "isDefault": False}), 200)
        expect(reader.get(api(realm, "/themes/default")), 204, what="no default theme")
    finally:
        if orig is not None:
            cur = client.get(api(realm, f"/themes/{orig['id']}"))
            if cur.status == 200 and not cur.body.get("isDefault"):
                expect(client.put(api(realm, f"/themes/{orig['id']}"), {"revision": cur.body["revision"],
                                                                        "isDefault": True}),
                       200, what="restore the realm's default theme")


STATE_RULES = [
    {"op": "lt", "value": 60, "label": "Low", "style": {"tone": "critical", "icon": "alert", "badge": True}},
    {"op": "between", "value": 60, "value2": 80, "label": "[[state.fair]]", "style": {"tone": "warning"}},
    {"op": "default", "label": "Good", "style": {"color": "#1b5e20", "background": "#e8f5e9"}},
]


@test
def test_state_crud_rules_and_etag(ctx: Ctx):
    name = ctx.name("state")
    resp = expect(ctx.editor.post(api(MASTER, "/states"), {"name": name, "displayName": "Pressure levels",
                                                           "baseType": "NUMBER", "rules": STATE_RULES}),
                  201, what="create")
    s = resp.body
    check((resp.header("location") or "").endswith(f"/states/{s.get('id')}"), "Location header")
    for key, value in {"name": name, "displayName": "Pressure levels", "baseType": "NUMBER", "rules": STATE_RULES,
                       "revision": 1}.items():
        check(s.get(key) == value, f"{key} is {s.get(key)!r}")
    path = api(MASTER, f"/states/{s['id']}")
    check(expect(ctx.reader.get(path), 200).body == s, "reader GET")
    check(expect(ctx.reader.get(api(MASTER, f"/states/by-name/{name}")), 200).body == s, "by name")
    items = expect(ctx.reader.get(api(MASTER, f"/states?q={name}")), 200).body.get("items")
    check(len(items) == 1 and items[0].get("ruleCount") == 3 and "rules" not in items[0], f"list {items!r}")
    bad = [({"baseType": "DATETIME"}, "baseType"),
           ({"rules": [{"op": "contains", "value": "x"}]}, "rules[0].op"),
           ({"rules": [{"op": "default"}, {"op": "lt", "value": 1}]}, "rules[0].op"),
           ({"rules": [{"op": "lt", "value": "60"}]}, "rules[0].value"),
           ({"rules": [{"op": "between", "value": 9, "value2": 1}]}, "rules[0].value2"),
           ({"rules": [{"op": "default", "style": {"color": "red"}}]}, "rules[0].style.color"),
           ({"rules": [{"op": "default", "style": {"color": "url(x)"}}]}, "rules[0].style.color"),
           ({"rules": [{"op": "default", "style": {"tone": "danger"}}]}, "rules[0].style.tone"),
           ({"rules": [{"op": "default", "style": {"font": "x"}}]}, "rules[0].style.font"),
           ({"rules": [{"op": "default", "label": "x" * 121}]}, "rules[0].label"),
           ({"rules": []}, "rules"),
           ({"rules": [{"op": "eq", "value": i} for i in range(51)]}, "rules"),
           ({"name": "new"}, "name")]
    for change, detail in bad:
        body = {"name": ctx.name("state"), "displayName": "x", "baseType": "NUMBER", "rules": STATE_RULES}
        body.update(change)
        resp = expect(ctx.editor.post(api(MASTER, "/states"), body), 400, "VALIDATION_FAILED", what=f"invalid {detail}")
        expect_details(resp, detail, what=f"invalid {detail}")
    strings = {"name": ctx.name("state"), "displayName": "Modes", "baseType": "STRING",
               "rules": [{"op": "in", "value": ["RUN", "IDLE"], "ignoreCase": True, "style": {"tone": "good"}},
                         {"op": "default", "style": {"background": "var(--vs-state-neutral-bg)"}}]}
    expect(ctx.editor.post(api(MASTER, "/states"), strings), 201, what="STRING definition")
    for what, r in (("create", ctx.reader.post(api(MASTER, "/states"), {"name": ctx.name("state")})),
                    ("update", ctx.reader.put(path, {"revision": 1})),
                    ("delete", ctx.reader.delete(f"{path}?revision=1"))):
        expect(r, 403, what=f"reader {what}")
    expect_detail_path_equals(expect(ctx.editor.post(api(MASTER, "/states"), {"name": name, "displayName": "x",
                                                                               "baseType": "NUMBER",
                                                                               "rules": STATE_RULES}),
                                     409, "CONFLICT", what="duplicate name"), "name")
    expect_details(expect(ctx.editor.put(path, {"revision": 1, "baseType": "STRING"}), 400, "VALIDATION_FAILED",
                          what="base type change that the stored rules do not fit"), "rules[0].op")
    full = api(MASTER, "/states?full=true")
    resp = expect(ctx.reader.get(full), 200, what="full list")
    mine = [i for i in resp.body.get("items", []) if i.get("id") == s["id"]]
    check(len(mine) == 1 and mine[0].get("rules") == STATE_RULES, "full items carry the rules")
    etag = resp.header("etag")
    check(etag and resp.header("cache-control") == "private, no-cache", f"ETag {etag!r}")
    expect(ctx.reader.get_if_none_match(full, etag), 304, what="If-None-Match")
    expect(ctx.reader.get(api(MASTER, "/states?full=maybe")), 400, "VALIDATION_FAILED", what="full must be a boolean")
    r = expect(ctx.editor.put(path, {"revision": 1, "rules": STATE_RULES[:1]}), 200, what="save").body
    check(r.get("revision") == 2 and r.get("rules") == STATE_RULES[:1], "rules replaced")
    expect(ctx.reader.get_if_none_match(full, etag), 200, what="old ETag after a change")
    expect_detail_path_equals(expect(ctx.editor.put(path, {"revision": 1, "displayName": "x"}), 409, "CONFLICT",
                                     what="stale save"), "revision")
    expect_detail_path_equals(expect(ctx.editor.delete(path), 400, "VALIDATION_FAILED", what="no revision"),
                              "revision")
    expect(ctx.editor.delete(f"{path}?revision=1"), 409, "CONFLICT", what="stale DELETE")
    expect(ctx.editor.delete(f"{path}?revision=2"), 204, what="DELETE")
    expect(ctx.editor.get(path), 404, "NOT_FOUND", what="GET after DELETE")
    expect(ctx.other.get(api(OTHER, f"/states/by-name/{name}")), 404, "NOT_FOUND", what="name in another realm")


@test
def test_presentation_publish_ignores_unknown_references(ctx: Ctx):
    """docs/presentation.md: tokens in labels and titles, unknown keys, states and themes do not block a publish."""
    expect(ctx.admin.post(api(MASTER, "/builtins/sync")), 200, what="built-in sync")
    content = copy.deepcopy(DEFAULT_CONTENT)
    content["UI"]["Widgets"] = [{"Properties": {"Id": "v1", "Type": "value-display", "Area": "UI",
                                                "Label": f"[[{ctx.prefix}.unknown]]",
                                                "State": f"{ctx.prefix}-no-such-state"}, "Widgets": []}]
    view = create_view(ctx, content=content, displayName=f"[[{ctx.prefix}.title]]")
    check(view.get("displayName") == f"[[{ctx.prefix}.title]]", "a token as display name")
    publish_view(ctx.editor, MASTER, view)
    create_menu(ctx, items=[view_item("i1", view["name"], label=f"[[{ctx.prefix}.menu]]")])


# ---------------------------------------------------------------------------------------------------------------
# dependencies, usage, delete protection, export and import (docs/packaging.md)


def usage(client: Client, realm: str, kind: str, ref: str) -> Response:
    return client.get(api(realm, f"/usage?kind={kind}&ref={urllib.parse.quote(ref, safe='')}"))


def dependencies(client: Client, realm: str, kind: str, ref: str, deep: bool = True) -> Response:
    return client.get(api(realm, f"/dependencies?kind={kind}&ref={ref}&deep={'true' if deep else 'false'}"))


def _user_names(body: dict) -> list[str]:
    return [u.get("name") for u in body.get("usedBy") or []]


def _pkg_site(ctx: Ctx, client: Client | None = None, realm: str = MASTER) -> dict:
    """A small published site: a state, a theme, a menu, a layout (menu-nav + view-slot) and a page that uses them."""
    client = client or ctx.editor
    admin = ctx.admin if realm == MASTER else ctx.other
    expect(admin.post(api(realm, "/builtins/sync")), 200, what=f"built-in sync in {realm}")
    state = expect(client.post(api(realm, "/states"), {"name": ctx.name("state"), "displayName": "Levels",
                                                       "baseType": "NUMBER", "rules": STATE_RULES}),
                   201, what="create state").body
    theme = create_theme(ctx, client, realm)
    page_name = ctx.name("page")
    menu = create_menu(ctx, client, realm, items=[view_item("home", page_name)])
    layout = create_view(ctx, client, realm, viewType="LAYOUT", content=doc(root_node("root", "flex-container", [
        node("menu", "menu-nav", props={"Menu": menu["name"]}),
        node("slot", "view-slot", props={"DefaultView": page_name})])))
    page = create_view(ctx, client, realm, name=page_name, layoutViewId=layout["id"], themeId=theme["id"],
                       content=doc(root_node("root", "flex-container", [
                           node("v", "value-display", props={"State": state["name"]})])))
    layout = publish_view(client, realm, layout).body
    page = publish_view(client, realm, page).body
    return {"state": state, "theme": theme, "menu": menu, "layout": layout, "page": page}


@test
def test_pkg_usage(ctx: Ctx):
    site = _pkg_site(ctx)
    page, layout, menu, state, theme = (site[k] for k in ("page", "layout", "menu", "state", "theme"))
    body = expect(usage(ctx.reader, MASTER, "state", state["name"]), 200, what="usage of a state").body
    check(body.get("target") == {"kind": "state", "ref": state["name"], "exists": True}, f"target {body.get('target')}")
    users = {u["name"]: u for u in body.get("usedBy") or []}
    check(page["name"] in users, f"the page uses the state: {list(users)}")
    u = users[page["name"]]
    check(u.get("kind") == "view" and u.get("id") == page["id"] and u.get("role") == "state"
          and u.get("paths") == ["content.UI.Widgets[0].Properties.State"] and u.get("viewType") == "PAGE"
          and u.get("status") == "PUBLISHED", f"usage entry {u}")
    check(body.get("count") == len(body.get("usedBy")), "count")
    expected = [("menu", menu["name"], layout["name"], "menu"), ("view", layout["name"], page["name"], "layout"),
                ("theme", theme["name"], page["name"], "theme"), ("view", page["name"], menu["name"], "navigation"),
                ("view", page["name"], layout["name"], "navigation"), ("widget", "value-display", page["name"], "widget")]
    for kind, ref, user, role in expected:
        b = expect(usage(ctx.reader, MASTER, kind, ref), 200, what=f"usage of {kind} {ref}").body
        roles = {x["name"]: x.get("role") for x in b.get("usedBy") or []}
        check(roles.get(user) == role, f"{kind} {ref}: expected {user} with role {role}, got {roles}")
    b = expect(usage(ctx.reader, MASTER, "state", ctx.name("nothing")), 200, what="unknown state").body
    check(b.get("target", {}).get("exists") is False and b.get("usedBy") == [] and b.get("count") == 0, f"{b}")
    expect(usage(ctx.reader, MASTER, "realm", "master"), 400, "VALIDATION_FAILED", what="unknown kind")
    expect(usage(ctx.reader, MASTER, "view", "Not A Name"), 400, "VALIDATION_FAILED", what="bad ref")
    expect(usage(ctx.norole, MASTER, "view", page["name"]), 403, what="no role")
    expect(usage(ctx.other, OTHER, "state", state["name"]), 200, what="the other realm")
    check(expect(usage(ctx.other, OTHER, "state", state["name"]), 200).body.get("usedBy") == [],
          "the other realm sees no user")
    # The list additions.
    menus = expect(ctx.editor.get(api(MASTER, f"/menus?q={menu['name']}")), 200, what="list menus").body
    rows = menus if isinstance(menus, list) else menus.get("items", [])
    row = next((r for r in rows if r.get("name") == menu["name"]), None)
    check(row is not None and row.get("itemCount") == 1 and row.get("usedBy") == 1, f"menu row {row}")
    states = expect(ctx.reader.get(api(MASTER, f"/states?q={state['name']}")), 200, what="list states").body
    check(states.get("items", [{}])[0].get("usedBy") == 1, f"state row {states}")


@test
def test_pkg_dependencies(ctx: Ctx):
    site = _pkg_site(ctx)
    page, layout, menu, state, theme = (site[k] for k in ("page", "layout", "menu", "state", "theme"))
    body = expect(dependencies(ctx.reader, MASTER, "view", page["name"]), 200, what="deep dependencies").body
    check(body.get("root") == {"kind": "view", "name": page["name"]}, f"root {body.get('root')}")
    items = {(i["kind"], i["ref"]): i for i in body.get("items") or []}
    for key in (("view", layout["name"]), ("menu", menu["name"]), ("state", state["name"]), ("theme", theme["name"]),
                ("widget", "flex-container"), ("widget", "value-display"), ("widget", "menu-nav"),
                ("widget", "view-slot"), ("localizationKey", "state.fair")):
        check(key in items, f"{key} in the closure: {sorted(items)}")
    check(("view", page["name"]) not in items, "the root is not listed")
    lay = items[("view", layout["name"])]
    check(lay.get("role") == "layout" and lay.get("missing") is False and lay.get("viewType") == "LAYOUT",
          f"layout item {lay}")
    check(any(v.get("name") == page["name"] and v.get("paths") == ["layoutViewId"] for v in lay.get("via") or []),
          f"via {lay.get('via')}")
    check(items[("widget", "value-display")].get("builtin") is True, "built-in flag")
    check(isinstance(body.get("missingCount"), int), "missingCount")
    shallow = expect(dependencies(ctx.reader, MASTER, "view", page["name"], deep=False), 200).body
    keys = {(i["kind"], i["ref"]) for i in shallow.get("items") or []}
    check(("menu", menu["name"]) not in keys and ("view", layout["name"]) in keys, f"direct only: {sorted(keys)}")
    expect(dependencies(ctx.reader, MASTER, "view", ctx.name("nothing")), 404, "NOT_FOUND", what="unknown root")
    expect(dependencies(ctx.reader, MASTER, "theme", theme["name"]), 400, "VALIDATION_FAILED", what="kind theme")
    expect(dependencies(ctx.reader, MASTER, "menu", menu["name"]), 404, "NOT_FOUND", what="menus need W")
    m = expect(dependencies(ctx.editor, MASTER, "menu", menu["name"]), 200, what="menu as editor").body
    check(any(i["kind"] == "view" and i["ref"] == page["name"] and i.get("role") == "navigation"
              for i in m.get("items") or []), f"menu items {m.get('items')}")


@test
def test_pkg_in_use_and_force_per_kind(ctx: Ctx):
    site = _pkg_site(ctx)
    page, layout, menu, state, theme = (site[k] for k in ("page", "layout", "menu", "state", "theme"))
    cases = [("state", api(MASTER, f"/states/{state['id']}"), state["revision"], page["name"], "State definition"),
             ("theme", api(MASTER, f"/themes/{theme['id']}"), theme["revision"], page["name"], "Theme"),
             ("menu", api(MASTER, f"/menus/{menu['id']}"), None, layout["name"], "Menu"),
             ("view", api(MASTER, f"/views/{layout['id']}"), None, page["name"], "View")]
    for kind, path, revision, user, label in cases:
        q = f"?revision={revision}" if revision is not None else ""
        resp = expect(ctx.editor.delete(path + q), 409, "IN_USE", what=f"delete a {kind} in use")
        check(user in _user_names(resp.body) and resp.body.get("count", 0) >= 1, f"{kind} usedBy {resp.body}")
        check(resp.body.get("message") == f"{label} is used", f"message {resp.body.get('message')!r}")
        expect_detail_path_equals(resp, user, what=f"delete a {kind} in use")
        expect(ctx.editor.get(path), 200, what=f"the {kind} is still there")
        sep = "&" if q else "?"
        expect(ctx.editor.delete(f"{path}{q}{sep}force=maybe"), 400, "VALIDATION_FAILED", what="force must be a boolean")
        expect(ctx.editor.delete(f"{path}{q}{sep}force=true"), 204, what=f"forced delete of the {kind}")
    after = expect(get_view(ctx.editor, MASTER, page["id"]), 200).body
    check("layoutViewId" not in after and "themeId" not in after, "the page lost its layout and theme")
    # Widgets and libraries (A).
    pkg = ctx.name("lib")
    lib = upload_lib(ctx, pkg=pkg, version="1.0.0")
    name = ctx.name("w")
    man = make_manifest(name)
    w = create_widget(ctx, name=name, man=man, code=make_code(man, imports=f"import * as lib from '{pkg}';"))
    publish_widget(ctx.admin, MASTER, w)
    view = create_view(ctx, content=doc(root_node("root", "flex-container", [node("n1", name)])))
    resp = expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}")), 409, "IN_USE", what="used library")
    check(_user_names(resp.body) == [name] and resp.body["usedBy"][0].get("kind") == "widget", f"{resp.body}")
    resp = expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}")), 409, "IN_USE", what="used widget")
    check(_user_names(resp.body) == [view["name"]] and resp.body["usedBy"][0].get("status") == "DRAFT", f"{resp.body}")
    expect(ctx.admin.delete(api(MASTER, f"/libraries/{lib['id']}?force=true")), 204, what="forced library delete")
    expect(ctx.admin.delete(api(MASTER, f"/widgets/{w['id']}?force=true")), 204, what="forced widget delete")
    expect(ctx.editor.delete(api(MASTER, f"/views/{view['id']}")), 204, what="the view itself is not in use")


@test
def test_pkg_menu_by_name_and_unsaved_preview(ctx: Ctx):
    view = published_simple_view(ctx, ctx.editor, MASTER)
    m = create_menu(ctx, items=[view_item("a", view["name"])])
    body = expect(ctx.editor.get(api(MASTER, f"/menus/by-name/{m['name']}")), 200, what="by name").body
    check(body.get("id") == m["id"] and body.get("items") == m["items"], f"by name {body}")
    expect(ctx.reader.get(api(MASTER, f"/menus/by-name/{m['name']}")), 403, what="by name needs W")
    expect(ctx.editor.get(api(MASTER, f"/menus/by-name/{ctx.name('nothing')}")), 404, "NOT_FOUND", what="unknown")
    expect(ctx.other.get(api(OTHER, f"/menus/by-name/{m['name']}")), 404, "NOT_FOUND", what="other realm")
    unsaved = dict(body)
    unsaved["items"] = [view_item("a", view["name"]), view_item("w", view["name"], allowedRoles=["write:insights"])]
    p = expect(ctx.editor.post(api(MASTER, "/menus/preview"), {"menu": unsaved, "roles": ["read:insights"]}), 200,
               what="unsaved preview").body
    check(eff_ids(p.get("items")) == ["a"], f"reader items {eff_ids(p.get('items'))}")
    p = expect(ctx.editor.post(api(MASTER, "/menus/preview"), {"menu": unsaved, "superUser": True}), 200).body
    check(eff_ids(p.get("items")) == ["a", "w"], f"super user items {eff_ids(p.get('items'))}")
    resp = expect(ctx.editor.post(api(MASTER, "/menus/preview"), {"menu": {"items": [{"id": "x"}]}}), 400,
                  "VALIDATION_FAILED", what="invalid unsaved menu")
    check(all(str(d.get("path", "")).startswith("menu") for d in resp.body.get("details", [])), f"{resp.body}")
    expect(ctx.editor.post(api(MASTER, "/menus/preview"), {"roles": []}), 400, "VALIDATION_FAILED", what="no menu")
    expect(ctx.reader.post(api(MASTER, "/menus/preview"), {"menu": unsaved}), 403, what="preview needs W")


def _track_imported(ctx: Ctx, realm: str, items: list) -> None:
    """Imported objects come back with 200, not 201: register them for the clean-up by name."""
    paths = {"view": "/views", "menu": "/menus", "widget": "/widgets", "theme": "/themes", "state": "/states"}
    for item in items:
        kind, name = item.get("kind"), item.get("name")
        if kind not in paths or item.get("action") != "CREATE":
            continue
        resp = ctx.other.get(api(realm, f"{paths[kind]}?q={name}"))
        rows = resp.body if isinstance(resp.body, list) else (resp.body or {}).get("items", [])
        for r in rows or []:
            if isinstance(r, dict) and r.get("name") == name and r.get("id"):
                ctx.track(api(realm, f"{paths[kind]}/{r['id']}"), r["id"])


@test
def test_pkg_export_and_import_into_another_realm(ctx: Ctx):
    site = _pkg_site(ctx)
    page, layout, menu, state, theme = (site[k] for k in ("page", "layout", "menu", "state", "theme"))
    w = published_widget(ctx)
    extra = create_view(ctx, content=doc(root_node("root", "flex-container", [node("n1", w["name"])])))
    extra = publish_view(ctx.editor, MASTER, extra).body
    roots = [{"kind": "view", "name": page["name"]}, {"kind": "view", "name": extra["name"]}]
    plan = expect(ctx.editor.post(api(MASTER, "/export/plan"), {"roots": roots}), 200, what="export plan").body
    names = {(i["kind"], i["name"]) for i in plan.get("items") or []}
    for key in (("view", page["name"]), ("view", layout["name"]), ("view", extra["name"]), ("menu", menu["name"]),
                ("theme", theme["name"]), ("state", state["name"]), ("widget", w["name"]), ("widget", "menu-nav")):
        check(key in names, f"{key} in the export plan: {sorted(names)}")
    check(plan.get("problems") == [], f"problems {plan.get('problems')}")
    check("menu-nav" in [b.get("name") for b in plan.get("requires", {}).get("builtins", [])], "requires.builtins")
    check(isinstance(plan.get("totalBytes"), int) and plan["totalBytes"] > 0, "totalBytes")
    expect(ctx.reader.post(api(MASTER, "/export/plan"), {"roots": roots}), 403, what="export needs W")
    expect(ctx.editor.post(api(MASTER, "/export/plan"), {"roots": [{"kind": "view", "name": ctx.name("nothing")}]}),
           400, "VALIDATION_FAILED", what="unknown root")
    resp = expect(ctx.editor.post(api(MASTER, "/export"), {"roots": roots, "name": f"{ctx.prefix}-bundle"}), 200,
                  what="export")
    check((resp.header("content-type") or "").startswith("application/zip"), f"type {resp.header('content-type')}")
    check(f'{ctx.prefix}-bundle.vsbundle.zip' in (resp.header("content-disposition") or ""), "file name")
    bundle = resp.raw
    with zipfile.ZipFile(io.BytesIO(bundle)) as z:
        entries = z.namelist()
        check(entries[0] == "bundle.json", f"first entry {entries[:3]}")
        check(f"views/{page['name']}.json" in entries and f"widgets/{w['name']}/widget.js" in entries, f"{entries}")
        manifest = json.loads(z.read("bundle.json"))
        check(manifest.get("format") == "view-studio-bundle" and manifest.get("formatVersion") == 1, "format")
        for entry in entries:
            text = z.read(entry).decode("utf-8", "replace")
            check(page["id"] not in text and layout["id"] not in text, f"no ids in {entry}")

    # Import into the other realm (the other realm's admin: R/W/A there).
    target = ctx.other
    expect(target.post(api(OTHER, "/builtins/sync")), 200, what="built-in sync in the other realm")
    expect(ctx.editor.post_raw(api(OTHER, "/import/plan"), bundle, "application/zip"), REALM_REJECTED,
           what="a master token cannot import into the other realm")
    expect(ctx.reader.post_raw(api(MASTER, "/import/plan"), bundle, "application/zip"), 403, what="import needs W")
    expect(target.post_raw(api(OTHER, "/import/plan"), b"this is not a zip file", "application/zip"), 400,
           "VALIDATION_FAILED", what="not a ZIP")
    expect(target.post_raw(api(OTHER, "/import/plan?mode=merge"), bundle, "application/zip"), 400,
           "VALIDATION_FAILED", what="unknown mode")
    p = expect(target.post_raw(api(OTHER, "/import/plan"), bundle, "application/zip"), 200, what="import plan").body
    actions = {(i["kind"], i["name"]): i["action"] for i in p.get("items") or []}
    for key in (("view", page["name"]), ("view", layout["name"]), ("view", extra["name"]), ("menu", menu["name"]),
                ("theme", theme["name"]), ("state", state["name"]), ("widget", w["name"])):
        check(actions.get(key) == "CREATE", f"{key}: {actions.get(key)} ({actions})")
    check(p.get("canImport") is True, f"canImport; problems {p.get('problems')}")
    expect(target.get(api(OTHER, f"/menus/by-name/{menu['name']}")), 404, "NOT_FOUND", what="the plan writes nothing")
    try:
        r = expect(target.post_raw(api(OTHER, "/import"), bundle, "application/zip"), 200, what="import").body
    finally:
        _track_imported(ctx, OTHER, p.get("items") or [])
    check(r.get("imported") is True, f"imported {r}")
    rt = expect(target.get(api(OTHER, f"/views/by-name/{page['name']}/runtime")), 200, what="imported page").body
    check(rt.get("layout", {}).get("name") == layout["name"], f"layout resolved by name: {rt.get('layout')}")
    check(rt.get("theme", {}).get("name") == theme["name"], f"theme resolved by name: {rt.get('theme')}")
    m = expect(target.get(api(OTHER, f"/menus/by-name/{menu['name']}")), 200, what="imported menu").body
    check(m.get("items") == menu["items"], f"menu items {m.get('items')}")
    # Idempotent: a second import changes nothing.
    again = expect(target.post_raw(api(OTHER, "/import?mode=overwrite"), bundle, "application/zip"), 200,
                   what="second import").body
    bad = [(i["kind"], i["name"], i["action"]) for i in again.get("items") or []
           if i["action"] not in ("SAME", "MERGE") or (i["action"] == "MERGE" and i.get("added", 0) + i.get("changed", 0))]
    check(bad == [], f"second import: {bad}")
    m2 = expect(target.get(api(OTHER, f"/menus/by-name/{menu['name']}")), 200).body
    check(m2.get("revision") == m.get("revision"), "the menu was not written again")
    # Delete protection in the target realm, too.
    expect(target.delete(api(OTHER, f"/menus/{m['id']}")), 409, "IN_USE", what="imported menu in use")


# ---------------------------------------------------------------------------------------------------------------
# Keys of widget code (manifest localizationKeys) and declared references (properties.*.references)


@test
def test_refs_manifest_localization_keys_and_references_validation(ctx: Ctx):
    ok = _body_with_props(ctx, {"States": {"baseType": "JSON", "references": "state"},
                                "Target": {"baseType": "STRING", "references": "view"}},
                          localizationKeys=["p6.title", "p6.status.*"])
    expect(ctx.admin.post(api(MASTER, "/widgets"), ok), 201, what="valid localizationKeys and references")
    cases = [({"localizationKeys": "p6.*"}, {}, "manifest.localizationKeys"),
             ({"localizationKeys": ["bad key"]}, {}, "manifest.localizationKeys[0]"),
             ({"localizationKeys": ["a", "a"]}, {}, "manifest.localizationKeys[1]"),
             ({"localizationKeys": ["*"]}, {}, "manifest.localizationKeys[0]"),
             ({"localizationKeys": [f"k{i}" for i in range(201)]}, {}, "manifest.localizationKeys"),
             ({}, {"baseType": "JSON", "references": "widget"}, "manifest.properties.p.references"),
             ({}, {"baseType": "NUMBER", "references": "state"}, "manifest.properties.p.references")]
    for extra, prop, path in cases:
        props = {"p": prop} if prop else {"p": {"baseType": "STRING"}}
        resp = _post_invalid_widget(ctx, _body_with_props(ctx, props, **extra), "manifest")
        expect_detail_path_equals(resp, path, what=f"invalid {extra or prop}")


@test
def test_refs_widget_code_keys_in_usage_dependencies_and_export(ctx: Ctx):
    client, realm = ctx.admin, MASTER
    exact, prefixed, coded = f"{ctx.prefix}.p6exact", f"{ctx.prefix}.p6set.one", f"{ctx.prefix}.p6code"
    keys = [exact, prefixed, coded]
    before = l10n_row(client, realm, "default")
    try:
        expect(patch(client, l10n(realm, "default"), {"revision": before["revision"] if before else 0,
                                                       "set": {k: {"value": k} for k in keys}}),
               200, what="add the test keys")
        name = ctx.name("w")
        man = make_manifest(name, localizationKeys=[exact, f"{ctx.prefix}.p6set.*"])
        code = make_code(man).replace("root.textContent = 'v1';", f"root.textContent = ctx.t('{coded}', 'x');")
        w = publish_widget(client, realm, create_widget(ctx, client, realm, name=name, man=man, code=code))
        deps = expect(dependencies(ctx.reader, realm, "widget", w["name"], deep=False), 200,
                      what="dependencies of the widget").body
        items = {i["ref"]: i for i in deps.get("items") or [] if i["kind"] == "localizationKey"}
        check(set(items) == set(keys), f"keys of the widget: {sorted(items)}")
        check(items[coded]["via"][0].get("paths") == ["code"], f"code path {items[coded]}")
        check(items[prefixed]["via"][0].get("paths") == ["manifest.localizationKeys[1]"], f"prefix {items[prefixed]}")
        for key, path in ((coded, "code"), (exact, "manifest.localizationKeys[0]"),
                          (prefixed, "manifest.localizationKeys[1]")):
            u = expect(usage(ctx.reader, realm, "localizationKey", key), 200, what=f"usage of {key}").body
            users = {x["name"]: x for x in u.get("usedBy") or []}
            check(name in users and users[name].get("kind") == "widget" and users[name].get("role") == "text"
                  and users[name].get("paths") == [path], f"usage of {key}: {users.get(name)}")
        sys_key = next(iter(expect(client.get(l10n(realm, "system")), 200).body["tokens"]))
        u = expect(usage(ctx.reader, realm, "localizationKey", sys_key), 200).body
        check(all(not x.get("builtin") for x in u.get("usedBy") or []), "built-ins are never key users")
        plan = expect(ctx.editor.post(api(realm, "/export"), {"roots": [{"kind": "widget", "name": name}],
                                                              "includeDependencies": False}), 200, what="export").raw
        with zipfile.ZipFile(io.BytesIO(plan)) as z:
            texts = json.loads(z.read("localization/default.json"))
        check(set(texts) == set(keys), f"exported keys {sorted(texts)}")
    finally:
        l10n_restore(client, realm, "default", before is not None, keys)


@test
def test_refs_declared_state_references_of_a_custom_widget(ctx: Ctx):
    state = expect(ctx.editor.post(api(MASTER, "/states"), {"name": ctx.name("state"), "displayName": "Levels",
                                                             "baseType": "NUMBER", "rules": STATE_RULES}),
                   201, what="create state").body
    name = ctx.name("w")
    published_widget(ctx, name=name, man=make_manifest(name, props={
        "States": {"baseType": "JSON", "references": "state", "isBindingTarget": False}}))
    view = create_view(ctx, content=doc(root_node("root", "flex-container", [
        node("n1", name, props={"States": {"temperature": state["name"], "Label": "Not A Name"}})])))
    u = expect(usage(ctx.editor, MASTER, "state", state["name"]), 200, what="usage of the state (a DRAFT view needs W)").body
    users = {x["name"]: x for x in u.get("usedBy") or []}
    check(view["name"] in users and users[view["name"]].get("paths") == [
        "content.UI.Widgets[0].Properties.States.temperature"], f"usage {users.get(view['name'])}")
    resp = expect(ctx.editor.delete(api(MASTER, f"/states/{state['id']}?revision={state['revision']}")), 409, "IN_USE",
                  what="a state named inside a JSON property is in use")
    check(view["name"] in _user_names(resp.body), f"usedBy {resp.body}")


# ---------------------------------------------------------------------------------------------------------------
# clean-up and runner

_KIND_PATH = {"menu": "/menus", "view": "/views", "widget": "/widgets", "library": "/libraries", "theme": "/themes",
              "state": "/states"}
_KIND_ORDER = {"menu": 0, "view": 1, "widget": 2, "library": 3, "theme": 4, "state": 5}
# Kinds whose DELETE needs `?revision=` (docs/presentation.md, "Themes" and "State definitions"). Every clean-up delete uses `force=true`: an
# object in use answers 409 (docs/packaging.md, "Delete protection") IN_USE, and the run's objects use each other.
_VERSIONED = {"theme", "state"}


def _delete(client: Client, realm: str, kind: str, obj_id: str) -> Response:
    path = api(realm, f"{_KIND_PATH[kind]}/{obj_id}")
    if kind not in _VERSIONED:
        return client.delete(f"{path}?force=true")
    resp = client.get(path)
    if resp.status != 200 or not isinstance(resp.body, dict) or "revision" not in resp.body:
        return resp
    return client.delete(f"{path}?revision={resp.body['revision']}&force=true")


def _empty_menu(client: Client, realm: str, obj_id: str) -> None:
    """Remove the items of a menu so that it no longer blocks the delete of a menu it references."""
    resp = client.get(api(realm, f"/menus/{obj_id}"))
    if resp.status == 200 and isinstance(resp.body, dict) and "revision" in resp.body:
        client.put(api(realm, f"/menus/{obj_id}"), {"revision": resp.body["revision"], "items": []})


def _sweep_candidates(ctx: Ctx) -> list[tuple[str, str, str]]:
    """Objects of this run that were not tracked (found by the run prefix)."""
    found = []
    for realm in (MASTER, OTHER):
        client = ctx.cleaner(realm)
        for kind in ("menu", "view", "widget"):
            resp = client.get(api(realm, f"{_KIND_PATH[kind]}?q={ctx.prefix}"))
            if resp.status == 200 and isinstance(resp.body, list):
                found += [(kind, realm, r["id"]) for r in resp.body
                          if isinstance(r, dict) and str(r.get("name", "")).startswith(ctx.prefix) and r.get("id")]
        for kind in ("theme", "state"):
            resp = client.get(api(realm, f"{_KIND_PATH[kind]}?q={ctx.prefix}"))
            items = resp.body.get("items") if resp.status == 200 and isinstance(resp.body, dict) else None
            if isinstance(items, list):
                found += [(kind, realm, r["id"]) for r in items
                          if isinstance(r, dict) and str(r.get("name", "")).startswith(ctx.prefix) and r.get("id")]
        resp = client.get(api(realm, "/libraries"))
        if resp.status == 200 and isinstance(resp.body, list):
            found += [("library", realm, r["id"]) for r in resp.body
                      if isinstance(r, dict) and ctx.prefix in str(r.get("packageName", "")) and r.get("id")]
    return found


def cleanup(ctx: Ctx) -> list[str]:
    """Delete everything this run created. Returns a list of left-overs (empty on success)."""
    pending = list(dict.fromkeys(ctx.created))
    leftovers: list[str] = []
    swept = False
    # Several passes: a master view can only go after its pages, a widget after its views, and so on.
    for _ in range(8):
        if not pending:
            if swept:
                return []
            swept = True
            pending = _sweep_candidates(ctx)  # objects whose creation was not tracked
            if not pending:
                return []
        pending.sort(key=lambda x: _KIND_ORDER[x[0]])
        remaining, leftovers = [], []
        for kind, realm, obj_id in pending:
            resp = _delete(ctx.cleaner(realm), realm, kind, obj_id)
            if resp.status == 409 and kind == "menu":
                # Menus of this run that reference each other (a cycle): empty this one and try again.
                _empty_menu(ctx.cleaner(realm), realm, obj_id)
                resp = _delete(ctx.cleaner(realm), realm, kind, obj_id)
            if resp.status in (204, 404):
                continue
            remaining.append((kind, realm, obj_id))
            leftovers.append(f"{kind} {realm}/{obj_id}: HTTP {resp.status} {resp.short(120)}")
        pending = remaining
    return leftovers


def main() -> int:
    parser = argparse.ArgumentParser(description="View Studio API tests")
    parser.add_argument("-k", action="append", default=[], metavar="SUBSTRING",
                        help="run only tests whose name contains this substring (repeatable)")
    parser.add_argument("--keep", action="store_true", help="do not delete what the tests created")
    parser.add_argument("--list", action="store_true", help="list test names and exit")
    args = parser.parse_args()

    selected = [(n, f) for n, f in TESTS if not args.k or any(k in n for k in args.k)]
    if args.list:
        for name, _ in selected:
            print(name)
        return 0
    if not selected:
        print("no test matches the filter")
        return 1

    run = random.choice(string.ascii_lowercase) + "".join(random.choices(string.ascii_lowercase + string.digits, k=4))
    try:
        ctx = Ctx(run)
    except (RuntimeError, KeyError) as err:
        print(f"FAIL setup: {err}")
        return 1
    print(f"run prefix: {ctx.prefix}-   server: {ctx.base}   tests: {len(selected)}")
    try:
        info = ctx.su.get(api(MASTER, "/info"))
        print(f"preflight: GET /api/master/view-studio/info as super user -> HTTP {info.status}"
              + ("" if info.status == 200 else " (extension not reachable; tests will fail)"))
    except OSError as err:
        print(f"preflight: server not reachable: {err}")

    passed = failed = 0
    started = time.time()
    try:
        for name, fn in selected:
            t0 = time.time()
            try:
                fn(ctx)
            except Fail as err:
                failed += 1
                print(f"FAIL {name}: {' '.join(str(err).split())}")
            except Exception as err:  # noqa: BLE001 (any error is a test failure)
                failed += 1
                where = traceback.extract_tb(err.__traceback__)[-1]
                print(f"FAIL {name}: {type(err).__name__}: {' '.join(str(err).split())} "
                      f"(at line {where.lineno})")
            else:
                passed += 1
                print(f"PASS {name} ({time.time() - t0:.1f}s)")
    finally:
        if args.keep:
            print(f"--keep: {len(ctx.created)} created object(s) left in place (prefix {ctx.prefix}-)")
            cleanup_ok = True
        else:
            leftovers = cleanup(ctx)
            cleanup_ok = not leftovers
            if leftovers:
                print(f"FAIL cleanup: {len(leftovers)} object(s) could not be deleted: " + "; ".join(leftovers[:5]))
            else:
                print(f"cleanup: deleted everything created by this run ({len(ctx.created)} tracked object(s))")
    total = passed + failed
    print(f"summary: {passed} passed, {failed} failed, {total} total in {time.time() - started:.0f}s")
    return 0 if failed == 0 and cleanup_ok else 1


if __name__ == "__main__":
    sys.exit(main())
