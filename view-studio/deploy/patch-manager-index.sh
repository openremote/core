#!/usr/bin/env bash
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
#
# Regenerates the patched Manager index.html from the image's own file (run after every OpenRemote upgrade; run by
# deploy-frontend.sh after every frontend deployment). The only change is one <script> line before </head>:
#
#   <script src="/view-studio/manager-boot.js?v=<build id>"></script>
#
# The build id (docs/architecture.md, "Manager integration") makes the browser load the manager-boot.js of the current deployment even
# though the Manager serves the folder without cache headers. The pristine file is read from the image every time
# and any existing manager-boot.js line is removed first, so rerunning the script replaces the line, never adds one.
#
# The patched file is written to <VS_DEPLOY_ROOT>/manager/ui/index.html (or VS_DEPLOY_UI_DIR/index.html), which the
# Compose override binds over /opt/web/manager/index.html in the Manager container (see deploy/README.md).
#
# Usage: patch-manager-index.sh [<build id> | --remove]   (environment as in deploy.sh, see deploy/README.md)
#          without an argument the id is read from <app folder>/build-id.txt on the Docker host
#        patch-manager-index.sh --render <index.html> <build id>   (local, no ssh: prints the patched file; for tests)
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Shared by the local --render mode and the remote run (sent ahead of the remote script).
PATCH_FN='
valid_build_id() { [[ "$1" =~ ^[A-Za-z0-9._-]{1,64}$ ]]; }
patch_index() { # $1: pristine index.html, $2: build id; writes the patched file to stdout
  sed -e "s#<script src=\"/view-studio/manager-boot\.js[^\"]*\"></script>##g" \
      -e "s#</head>#<script src=\"/view-studio/manager-boot.js?v=$2\"></script></head>#" "$1"
}
boot_lines() { grep -o "/view-studio/manager-boot\.js" "$1" | wc -l | tr -d " "; }
'
eval "$PATCH_FN"

MODE="${1:-}"
if [ "$MODE" = "--render" ]; then
  [ $# -eq 3 ] && valid_build_id "$3" || { echo "usage: $0 --render <index.html> <build id>" >&2; exit 2; }
  patch_index "$2" "$3"
  exit 0
fi
if [ -n "$MODE" ] && [ "$MODE" != "--remove" ] && ! valid_build_id "$MODE"; then
  echo "invalid build id '$MODE' (expected [A-Za-z0-9._-]{1,64}, or --remove)" >&2; exit 2
fi

# shellcheck source=common.sh
. "$DIR/common.sh"
vs_require_connection
vs_root_path VS_DEPLOY_APP_TARGET manager/app/view-studio
vs_root_path VS_DEPLOY_UI_DIR manager/ui

{ printf '%s\n' "$PATCH_FN"; cat <<'REMOTE'
set -euo pipefail
container="$1"; mode="$2"; appdir="$3"; dir="$4"
sudo mkdir -p "$dir"
image="$(sudo docker inspect -f '{{.Config.Image}}' "$container")"
# Read the pristine file from the image, not from the (possibly already patched) running container.
# index.html is a single-file bind mount: rewrite it in place (same inode). A replaced file (install, mv) would
# stay invisible to the running container until its next restart.
write_in_place() {
  if sudo test -f "$2"; then sudo cp --no-preserve=all "$1" "$2"; else sudo install -m 0644 "$1" "$2"; fi
  sudo chmod 0644 "$2"
}
sudo docker run --rm --entrypoint cat "$image" /opt/web/manager/index.html > /tmp/vs-index.html
if [ "$mode" = "--remove" ]; then
  write_in_place /tmp/vs-index.html "$dir/index.html"; echo "restored pristine index.html"
else
  id="$mode"; [ "$id" != "@auto" ] || id=""
  [ -n "$id" ] || id="$(sudo cat "$appdir/build-id.txt" 2>/dev/null | tr -d '\r\n' || true)"
  valid_build_id "$id" || { echo "no valid build id: pass one or deploy the frontend first ($appdir/build-id.txt)" >&2; exit 1; }
  grep -q '</head>' /tmp/vs-index.html || { echo "unexpected index.html: no </head>" >&2; exit 1; }
  patch_index /tmp/vs-index.html "$id" > /tmp/vs-index.patched
  [ "$(boot_lines /tmp/vs-index.patched)" = "1" ] || { echo "patch failed: expected exactly one manager-boot.js line" >&2; exit 1; }
  write_in_place /tmp/vs-index.patched "$dir/index.html"; echo "patched index.html for image $image (manager-boot.js?v=$id)"
fi
rm -f /tmp/vs-index.html /tmp/vs-index.patched
REMOTE
} | vs_run "$VS_DEPLOY_CONTAINER" "${MODE:-@auto}" "$VS_DEPLOY_APP_TARGET" "$VS_DEPLOY_UI_DIR"
