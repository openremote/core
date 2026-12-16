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

"""Small HTTP client for the View Studio API tests (Python 3.12 standard library only).

Settings (see README.md):
- the server and the super service user come from the environment variables `VS_BASE_URL`, `VS_SERVICE_USER` and
  `VS_SERVICE_SECRET`; settings missing there are read from a KEY=value file: the file named by `VS_ENV_FILE`, else
  `view-studio/tests/.env`, else the `.env` two folders above this one (the root of a working tree that contains
  `view-studio/`). In a file the keys may also be called `url`, `OR_SERVICE_USER` and `OR_SERVICE_SECRET`;
- the fixture users come from `view-studio/tests/.fixtures.json`, written by `provision_fixtures.py`; their names are
  defined once, below (`FIXTURE_REALM`, `FIXTURE_USER_PREFIX`).

The client never prints secrets or tokens and never raises on an HTTP error status: every call returns a
`Response` with `status`, `headers`, `body` (parsed JSON when possible, else text) and `raw` (bytes).
"""
from __future__ import annotations

import base64
import json
import os
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
FIXTURES_FILE = TESTS_DIR / ".fixtures.json"

# Names of the live test fixtures created by provision_fixtures.py: the second realm and the prefix of the service
# users (`<prefix>reader`, `<prefix>editor`, ...). Renaming them needs a new provisioning run (README.md).
FIXTURE_REALM = "vstest"
FIXTURE_USER_PREFIX = "vs-test-"


def fixture_user(role: str) -> str:
    """Name of a fixture service user, e.g. fixture_user("reader")."""
    return FIXTURE_USER_PREFIX + role


# The settings (keys of the returned dict) and the names they may have in the environment and in a settings file.
# Only these names are ever read.
_SETTINGS = {
    "url": ("VS_BASE_URL", "url"),
    "OR_SERVICE_USER": ("VS_SERVICE_USER", "OR_SERVICE_USER"),
    "OR_SERVICE_SECRET": ("VS_SERVICE_SECRET", "OR_SERVICE_SECRET"),
}


def env_file() -> Path | None:
    """The settings file: `VS_ENV_FILE`, else `tests/.env`, else the `.env` two folders up; None if there is none."""
    given = os.environ.get("VS_ENV_FILE")
    if given:
        path = Path(given)
        if not path.is_file():
            raise RuntimeError(f"VS_ENV_FILE names a file that does not exist: {path}")
        return path
    for path in (TESTS_DIR / ".env", TESTS_DIR.parent.parent / ".env"):
        if path.is_file():
            return path
    return None


def load_env() -> dict:
    env = {key: os.environ.get(names[0], "").strip() for key, names in _SETTINGS.items()}
    path = None if all(env.values()) else env_file()
    if path is not None:
        wanted = {name for names in _SETTINGS.values() for name in names}
        values = {}
        for line in path.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = line.split("=", 1)
                key = key.strip()
                if key in wanted:
                    values[key] = value.strip()
        for key, names in _SETTINGS.items():
            if not env[key]:
                env[key] = next((values[n] for n in names if values.get(n)), "")
    missing = [names[0] for key, names in _SETTINGS.items() if not env[key]]
    if missing:
        where = f" or in {path}" if path is not None else " or in a settings file (VS_ENV_FILE, tests/.env)"
        raise RuntimeError(f"missing settings: {', '.join(missing)}; set them in the environment{where}")
    return env


def base_url() -> str:
    return load_env()["url"].rstrip("/")


def decode_claims(token: str) -> dict:
    """Decode the payload of a JWT without verifying it (only used to inspect role claims)."""
    part = token.split(".")[1]
    part += "=" * (-len(part) % 4)
    return json.loads(base64.urlsafe_b64decode(part.encode("ascii")))


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Report redirects as they are instead of following them."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# Test servers often use a self-signed certificate; it is accepted (the suite targets a disposable server).
_SSL_CONTEXT = ssl._create_unverified_context()
_OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler(context=_SSL_CONTEXT), _NoRedirect())


@dataclass
class Response:
    status: int
    headers: dict = field(default_factory=dict)  # lower case header name -> value
    raw: bytes = b""
    body: object = None

    def header(self, name: str, default=None):
        return self.headers.get(name.lower(), default)

    def short(self, limit: int = 300) -> str:
        """Short printable form of the body for failure messages."""
        if isinstance(self.body, (dict, list)):
            text = json.dumps(self.body, ensure_ascii=True)
        elif isinstance(self.body, str):
            text = self.body
        else:
            text = repr(self.raw[:limit])
        text = " ".join(text.split())
        return text if len(text) <= limit else text[:limit] + "..."


def _make_response(status: int, headers, raw: bytes) -> Response:
    hdrs = {}
    if headers is not None:
        for name, value in headers.items():
            key = name.lower()
            hdrs[key] = value if key not in hdrs else hdrs[key] + ", " + value
    body: object = None
    if raw:
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            text = None
        if text is not None:
            ctype = hdrs.get("content-type", "")
            if "json" in ctype or text[:1] in ("{", "["):
                try:
                    body = json.loads(text)
                except json.JSONDecodeError:
                    body = text
            else:
                body = text
    return Response(status=status, headers=hdrs, raw=raw, body=body)


def raw_request(method: str, url: str, data: bytes | None = None, headers: dict | None = None,
                timeout: float = 120) -> Response:
    """Send one request; never raises on an HTTP status (network errors still raise)."""
    req = urllib.request.Request(url, data=data, method=method)
    for name, value in (headers or {}).items():
        req.add_header(name, value)
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            return _make_response(resp.status, resp.headers, resp.read())
    except urllib.error.HTTPError as err:
        try:
            raw = err.read()
        except Exception:  # noqa: BLE001 (body of an error response may be unreadable)
            raw = b""
        return _make_response(err.code, err.headers, raw)


class Client:
    """One identity: a service user that obtains tokens with client credentials, or no identity at all."""

    def __init__(self, label: str, token_realm: str | None, client_id: str | None, secret: str | None,
                 base: str | None = None):
        self.label = label
        self.token_realm = token_realm
        self._client_id = client_id
        self._secret = secret
        self.base = (base or base_url()).rstrip("/")
        self._token = None
        self._expiry = 0.0
        self._lock = threading.Lock()

    def __repr__(self) -> str:  # never shows the secret
        return f"Client({self.label!r}, realm={self.token_realm!r})"

    # Token handling

    def token(self) -> str | None:
        if self._client_id is None:
            return None
        with self._lock:
            if self._token and time.time() < self._expiry - 20:
                return self._token
            form = urllib.parse.urlencode({
                "grant_type": "client_credentials",
                "client_id": self._client_id,
                "client_secret": self._secret,
            }).encode("ascii")
            url = f"{self.base}/auth/realms/{self.token_realm}/protocol/openid-connect/token"
            resp = raw_request("POST", url, form, {"Content-Type": "application/x-www-form-urlencoded"}, 30)
            if resp.status != 200 or not isinstance(resp.body, dict) or "access_token" not in resp.body:
                # The response of a failed token request does not contain secrets; keep it short anyway.
                raise RuntimeError(f"token request for {self.label} failed with HTTP {resp.status}")
            self._token = resp.body["access_token"]
            self._expiry = time.time() + float(resp.body.get("expires_in", 60))
            return self._token

    def claims(self) -> dict:
        tok = self.token()
        return decode_claims(tok) if tok else {}

    # Requests

    def url(self, path: str) -> str:
        if path.startswith("http://") or path.startswith("https://"):
            return path
        return self.base + path

    def request(self, method: str, path: str, *, json_body=None, data: bytes | None = None,
                content_type: str | None = None, headers: dict | None = None, timeout: float = 120) -> Response:
        """`path` is absolute on the server (for example `/api/master/view-studio/info`)."""
        hdrs = {"Accept": "application/json, */*;q=0.1"}
        if json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            content_type = content_type or "application/json"
        if content_type is not None:
            hdrs["Content-Type"] = content_type
        elif data is not None:
            hdrs["Content-Type"] = "application/octet-stream"
        tok = self.token()
        if tok:
            hdrs["Authorization"] = f"Bearer {tok}"
        hdrs.update(headers or {})
        if data is None and method in ("POST", "PUT"):
            data = b""
        return raw_request(method, self.url(path), data, hdrs, timeout)

    def get(self, path: str, **kw) -> Response:
        return self.request("GET", path, **kw)

    def get_if_none_match(self, path: str, etag: str, **kw) -> Response:
        headers = dict(kw.pop("headers", None) or {})
        headers["If-None-Match"] = etag
        return self.request("GET", path, headers=headers, **kw)

    def post(self, path: str, body=None, **kw) -> Response:
        return self.request("POST", path, json_body=body, **kw)

    def put(self, path: str, body=None, **kw) -> Response:
        return self.request("PUT", path, json_body=body, **kw)

    def put_raw(self, path: str, data: bytes, content_type: str | None, **kw) -> Response:
        return self.request("PUT", path, data=data, content_type=content_type, **kw)

    def post_raw(self, path: str, data: bytes, content_type: str | None, **kw) -> Response:
        """POST raw bytes (for example a View Studio bundle, `application/zip`)."""
        return self.request("POST", path, data=data, content_type=content_type, **kw)

    def delete(self, path: str, **kw) -> Response:
        return self.request("DELETE", path, **kw)


def anonymous(base: str | None = None) -> Client:
    return Client("anonymous", None, None, None, base)


def super_client(base: str | None = None) -> Client:
    env = load_env()
    return Client("super", "master", env["OR_SERVICE_USER"], env["OR_SERVICE_SECRET"], base or env["url"])


def load_fixtures() -> dict:
    if not FIXTURES_FILE.exists():
        raise RuntimeError(f"{FIXTURES_FILE} not found; run provision_fixtures.py first")
    return json.loads(FIXTURES_FILE.read_text(encoding="utf-8"))


def fixture_client(name: str, fixtures: dict | None = None, base: str | None = None) -> Client:
    fx = fixtures or load_fixtures()
    user = fx["users"].get(name)
    if user is None:
        raise RuntimeError(f"fixture user {name} missing in {FIXTURES_FILE.name}; run provision_fixtures.py")
    return Client(name, user["realm"], user["clientId"], user["secret"], base or fx.get("baseUrl"))


def api(realm: str, path: str = "") -> str:
    """Path of a View Studio endpoint, for example api('master', '/widgets')."""
    return f"/api/{realm}/view-studio{path}"
