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

"""Create (idempotently) the realm and the service users used by the View Studio API tests.

What it does, using the super service user (settings as described in `vs_client.py` and README.md):
- the test realm `vs_client.FIXTURE_REALM` ("View Studio Test"), enabled, created only if missing;
- service users (client credentials) with client roles of client `openremote`, see FIXTURE_USERS;
- every fixture user must be able to obtain a token whose `openremote` client roles are exactly the expected ones
  and which has no realm role `admin` (super user); otherwise the script fails loudly;
- ids and secrets go to `view-studio/tests/.fixtures.json` (git ignored). Only names and roles are printed.

It never deletes anything and never touches users other than the fixture users (`vs_client.FIXTURE_USER_PREFIX`).

Usage:
    python provision_fixtures.py           create or repair the fixtures, then verify them
    python provision_fixtures.py --check   only verify that every fixture user gets a token with the right roles

OpenRemote API facts this script relies on (verified against 1.36.0 by OpenAPI and read-only calls):
- `GET /api/master/realm` and `POST /api/master/realm` (super user only) list and create realms;
- `POST /api/master/user/query` needs `"predicateType": "string"` in username predicates, and a service user is
  matched on its Keycloak user name `service-account-<name>` (the response shows `<name>`);
- `POST /api/{realm}/user/{realm}/users` with `"serviceAccount": true` creates a Keycloak client `<name>` with a
  service account; query results and `GET /user/{realm}/{id}` include its `secret` for a super user caller;
- `PUT /api/{realm}/user/{realm}/userRoles/{id}/openremote` replaces the client roles (array of role names);
- `GET /api/{realm}/user/{realm}/userRealmRoles/{id}` lists the directly assigned realm roles.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone

import vs_client
from vs_client import Client, FIXTURES_FILE, decode_claims, super_client

TEST_REALM = vs_client.FIXTURE_REALM
TEST_REALM_DISPLAY_NAME = "View Studio Test"
CLIENT = "openremote"
R, W, A = "read:insights", "write:insights", "write:admin"

FIXTURE_USERS = [
    # name, realm, client roles
    (vs_client.fixture_user("reader"), "master", [R]),
    (vs_client.fixture_user("editor"), "master", [R, W]),
    (vs_client.fixture_user("admin"), "master", [R, W, A]),
    (vs_client.fixture_user("norole"), "master", ["read:assets"]),
    (vs_client.fixture_user("other-admin"), TEST_REALM, [R, W, A]),
    # Two more role sets in the test realm for the effective menu checks.
    (vs_client.fixture_user("other-reader"), TEST_REALM, [R]),
    (vs_client.fixture_user("other-assets"), TEST_REALM, [R, "read:assets"]),
]


class ProvisioningError(Exception):
    pass


def manager_api(path_realm: str, path: str) -> str:
    # The super user token is bound to realm master, so every administrative call goes through /api/master.
    return f"/api/{path_realm}{path}"


# Realm


def ensure_realm(su: Client) -> None:
    resp = su.get(manager_api("master", "/realm"))
    if resp.status != 200 or not isinstance(resp.body, list):
        raise ProvisioningError(f"GET /realm answered HTTP {resp.status}")
    existing = {r.get("name"): r for r in resp.body}
    realm = existing.get(TEST_REALM)
    if realm is not None:
        if not realm.get("enabled", False):
            raise ProvisioningError(f"realm {TEST_REALM} exists but is disabled; enable it in the Manager first")
        print(f"realm {TEST_REALM}: exists")
        return
    resp = su.post(manager_api("master", "/realm"),
                   {"name": TEST_REALM, "displayName": TEST_REALM_DISPLAY_NAME, "enabled": True})
    if resp.status not in (200, 204):
        raise ProvisioningError(f"creating realm {TEST_REALM} answered HTTP {resp.status}: {resp.short()}")
    # Realm creation also sets up the `openremote` client and its roles; wait until the realm answers.
    deadline = time.time() + 60
    while time.time() < deadline:
        resp = su.get(manager_api("master", f"/realm/{TEST_REALM}"))
        roles = su.get(manager_api("master", f"/user/{TEST_REALM}/{CLIENT}/roles"))
        if resp.status == 200 and roles.status == 200 and isinstance(roles.body, list) and roles.body:
            print(f"realm {TEST_REALM}: created")
            return
        time.sleep(2)
    raise ProvisioningError(f"realm {TEST_REALM} was created but did not become ready within 60 s")


# Users


def find_service_user(su: Client, realm: str, name: str) -> dict | None:
    query = {
        "realmPredicate": {"name": realm},
        "usernames": [{"predicateType": "string", "match": "EXACT", "value": f"service-account-{name}"}],
        "serviceUsers": True,
    }
    resp = su.post(manager_api("master", "/user/query"), query)
    if resp.status != 200 or not isinstance(resp.body, list):
        raise ProvisioningError(f"user query in {realm} answered HTTP {resp.status}: {resp.short()}")
    matches = [u for u in resp.body if u.get("username") == name and u.get("serviceAccount")]
    if len(matches) > 1:
        raise ProvisioningError(f"more than one service user named {name} in {realm}")
    return matches[0] if matches else None


def check_realm_roles(su: Client, realm: str, user_id: str, name: str) -> None:
    resp = su.get(manager_api("master", f"/user/{realm}/userRealmRoles/{user_id}"))
    if resp.status != 200 or not isinstance(resp.body, list):
        raise ProvisioningError(f"reading realm roles of {name} answered HTTP {resp.status}")
    if "admin" in resp.body:
        raise ProvisioningError(f"{name} has the realm role admin (super user); remove it before testing")


def ensure_user(su: Client, name: str, realm: str, roles: list[str], known_secret: str | None) -> dict:
    user = find_service_user(su, realm, name)
    if user is None:
        resp = su.post(manager_api("master", f"/user/{realm}/users"),
                       {"username": name, "serviceAccount": True, "enabled": True})
        if resp.status not in (200, 204):
            raise ProvisioningError(f"creating {name} in {realm} answered HTTP {resp.status}: {resp.short()}")
        user = find_service_user(su, realm, name)
        if user is None:
            raise ProvisioningError(f"{name} was created but cannot be found")
        action = "created"
    else:
        action = "exists"
    if not user.get("enabled", True):
        raise ProvisioningError(f"{name} in {realm} is disabled; enable it in the Manager first")
    user_id = user["id"]

    roles_path = manager_api("master", f"/user/{realm}/userRoles/{user_id}/{CLIENT}")
    resp = su.get(roles_path)
    if resp.status != 200 or not isinstance(resp.body, list):
        raise ProvisioningError(f"reading client roles of {name} answered HTTP {resp.status}")
    if sorted(resp.body) != sorted(roles):
        resp = su.put(roles_path, roles)
        if resp.status not in (200, 204):
            raise ProvisioningError(f"setting client roles of {name} answered HTTP {resp.status}: {resp.short()}")
        action += ", roles set"
    check_realm_roles(su, realm, user_id, name)

    secret = user.get("secret")
    if not secret:
        resp = su.get(manager_api("master", f"/user/{realm}/{user_id}"))
        secret = resp.body.get("secret") if resp.status == 200 and isinstance(resp.body, dict) else None
    if not secret:
        secret = known_secret
    if not secret:
        raise ProvisioningError(f"no client secret available for {name}")
    print(f"user {name} ({realm}): {action}")
    return {"realm": realm, "id": user_id, "clientId": name, "secret": secret, "roles": sorted(roles)}


# Verification


def verify_user(name: str, entry: dict, base: str) -> list[str]:
    """Return a list of problems (empty when the user is fine)."""
    problems = []
    client = Client(name, entry["realm"], entry["clientId"], entry["secret"], base)
    try:
        claims = decode_claims(client.token())
    except RuntimeError as err:
        return [str(err)]
    if claims.get("iss", "").rstrip("/").split("/")[-1] != entry["realm"]:
        problems.append(f"token issuer is not realm {entry['realm']}")
    realm_roles = set((claims.get("realm_access") or {}).get("roles") or [])
    if "admin" in realm_roles:
        problems.append("token has realm role admin (super user)")
    client_roles = sorted(((claims.get("resource_access") or {}).get(CLIENT) or {}).get("roles") or [])
    if client_roles != sorted(entry["roles"]):
        problems.append(f"client roles in token are {client_roles}, expected {sorted(entry['roles'])}")
    return problems


def verify_all(fixtures: dict) -> int:
    failures = 0
    for name, realm, roles in FIXTURE_USERS:
        entry = fixtures.get("users", {}).get(name)
        if entry is None:
            print(f"FAIL {name}: missing in {FIXTURES_FILE.name}")
            failures += 1
            continue
        if sorted(entry.get("roles", [])) != sorted(roles) or entry.get("realm") != realm:
            print(f"FAIL {name}: fixture file does not match the expected realm or roles")
            failures += 1
            continue
        problems = verify_user(name, entry, fixtures["baseUrl"])
        if problems:
            failures += 1
            print(f"FAIL {name} ({realm}): " + "; ".join(problems))
        else:
            print(f"OK   {name} ({realm}): {', '.join(sorted(roles))}")
    return failures


# Main


def load_existing() -> dict:
    if FIXTURES_FILE.exists():
        try:
            return json.loads(FIXTURES_FILE.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
    return {}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="only verify the existing fixtures")
    args = parser.parse_args()

    base = vs_client.base_url()
    if args.check:
        fixtures = load_existing()
        if not fixtures:
            print(f"FAIL: {FIXTURES_FILE} missing or unreadable; run without --check first")
            return 1
        fixtures["baseUrl"] = fixtures.get("baseUrl") or base
        failures = verify_all(fixtures)
        print("check: " + ("all fixture users OK" if not failures else f"{failures} problem(s)"))
        return 1 if failures else 0

    su = super_client()
    old = load_existing().get("users", {})
    try:
        ensure_realm(su)
        users = {}
        for name, realm, roles in FIXTURE_USERS:
            users[name] = ensure_user(su, name, realm, roles, (old.get(name) or {}).get("secret"))
    except ProvisioningError as err:
        print(f"FAIL: {err}")
        return 1

    fixtures = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "baseUrl": base,
        "testRealm": TEST_REALM,
        "users": users,
    }
    FIXTURES_FILE.write_text(json.dumps(fixtures, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {FIXTURES_FILE.name} (contains secrets; git ignored)")

    failures = verify_all(fixtures)
    if failures:
        print(f"FAIL: {failures} fixture user(s) do not have the expected token claims")
        return 1
    print("provisioning complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
