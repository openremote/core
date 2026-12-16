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

"""Remove a set of API test fixtures from the server: a test realm and the fixture service users of realm `master`.

Used once when the fixture names change (the old realm and users are left behind by a rename), or to clean up a
server after testing. It never touches realm `master` itself, never deletes a user whose name does not start
with the given prefix, never deletes the super service user, and prints names only, never secrets.

Usage:
    python remove_fixtures.py --realm oldtest --prefix old-test-          list what would be deleted (dry run)
    python remove_fixtures.py --realm oldtest --prefix old-test- --delete delete it

Settings as for the other test tools (VS_BASE_URL, VS_SERVICE_USER, VS_SERVICE_SECRET or a settings file, see
README.md). The service users of the test realm go with the realm; the ones in `master` are deleted one by one.

OpenRemote API used (1.36.0): `POST /api/master/user/query` (service users of a realm), `DELETE
/api/master/user/master/users/{id}`, `GET /api/master/realm`, `DELETE /api/master/realm/{name}` (super user only).
This tool was not run against a server when it was written: check the dry run first, and verify the result in the
Manager (Users and Realms) afterwards.
"""
from __future__ import annotations

import argparse
import re
import sys

import vs_client
from vs_client import super_client


def master_service_users(su, prefix: str) -> list[dict]:
    query = {"realmPredicate": {"name": "master"}, "serviceUsers": True}
    resp = su.post("/api/master/user/query", query)
    if resp.status != 200 or not isinstance(resp.body, list):
        raise SystemExit(f"FAIL: user query in master answered HTTP {resp.status}: {resp.short()}")
    return [u for u in resp.body if u.get("serviceAccount") and str(u.get("username", "")).startswith(prefix)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--realm", required=True, help="the test realm to delete (never master)")
    parser.add_argument("--prefix", required=True, help="name prefix of the fixture users in master, e.g. vs-test-")
    parser.add_argument("--delete", action="store_true", help="really delete (default: dry run)")
    args = parser.parse_args()

    if args.realm == "master" or not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,62}", args.realm):
        print("FAIL: --realm must be a test realm name, not master")
        return 2
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,30}-", args.prefix):
        print("FAIL: --prefix must look like 'name-' (at least 4 characters, ending with '-')")
        return 2
    super_user = vs_client.load_env()["OR_SERVICE_USER"]
    if super_user.startswith(args.prefix):
        print("FAIL: the super service user's name starts with that prefix; refusing")
        return 2

    su = super_client()
    users = master_service_users(su, args.prefix)
    resp = su.get("/api/master/realm")
    if resp.status != 200 or not isinstance(resp.body, list):
        print(f"FAIL: GET /realm answered HTTP {resp.status}")
        return 1
    realm_exists = any(r.get("name") == args.realm for r in resp.body)

    mode = "deleting" if args.delete else "would delete (dry run, add --delete)"
    print(f"{mode}: realm {args.realm} ({'exists' if realm_exists else 'not found'}), "
          f"{len(users)} service user(s) in master: {', '.join(sorted(u['username'] for u in users)) or '-'}")
    if not args.delete:
        return 0

    failures = 0
    for user in users:
        resp = su.delete(f"/api/master/user/master/users/{user['id']}")
        ok = resp.status in (200, 204)
        failures += not ok
        print(f"{'OK  ' if ok else 'FAIL'} user {user['username']} (master): HTTP {resp.status}")
    if realm_exists:
        resp = su.delete(f"/api/master/realm/{args.realm}")
        ok = resp.status in (200, 204)
        failures += not ok
        print(f"{'OK  ' if ok else 'FAIL'} realm {args.realm}: HTTP {resp.status}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
