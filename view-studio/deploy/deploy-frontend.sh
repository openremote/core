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
# Builds the frontend and replaces <VS_DEPLOY_ROOT>/manager/app/view-studio on the Docker host (served by the Manager
# as /view-studio/) with dist/ + manager-boot.js, then points the Manager index.html at the new build
# (patch-manager-index.sh). No Manager restart is needed.
#
# Cache busting (docs/architecture.md, "Manager integration"): the Manager serves the folder without cache headers, so every stable file
# name is loaded with ?v=<build id>. The build writes the id to dist/build-id.txt; this script writes it into the
# deployed copy of manager-boot.js (which then imports manager-shell.js?v=<id>), and patch-manager-index.sh puts it
# on the manager-boot.js?v=<id> line of the Manager index.html.
#
# Usage: deploy-frontend.sh [--no-build] [--no-patch]
# Environment as in deploy.sh (see deploy/README.md); the app folder can be given directly as VS_DEPLOY_APP_TARGET.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; FE="$DIR/../frontend"
BUILD=1; PATCH=1
for arg in "$@"; do
  case "$arg" in
    --no-build) BUILD=0 ;;
    --no-patch) PATCH=0 ;;
    *) echo "unknown option: $arg (supported: --no-build, --no-patch)" >&2; exit 2 ;;
  esac
done
# shellcheck source=common.sh
. "$DIR/common.sh"
vs_require_connection
vs_root_path VS_DEPLOY_APP_TARGET manager/app/view-studio
TARGET="$VS_DEPLOY_APP_TARGET"
[[ "$TARGET" =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "VS_DEPLOY_APP_TARGET must be an absolute path without spaces or quotes: '$TARGET'" >&2; exit 2; }

[ "$BUILD" = "0" ] || (cd "$FE" && npm run build --silent)
[ -f "$FE/dist/index.html" ] || { echo "no dist/index.html" >&2; exit 1; }
[ -f "$FE/dist/build-id.txt" ] || { echo "no dist/build-id.txt (build with the current vite.config.ts)" >&2; exit 1; }
BUILD_ID="$(tr -d '\r\n' < "$FE/dist/build-id.txt")"
[[ "$BUILD_ID" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || { echo "invalid build id '$BUILD_ID'" >&2; exit 1; }
# The deployed copy of manager-boot.js imports manager-shell.js?v=<build id>.
sed "s#^\\(  var BUILD_ID = \\)\"\";#\\1\"$BUILD_ID\";#" "$DIR/manager-boot.js" > "$FE/dist/manager-boot.js"
[ "$(grep -c "^  var BUILD_ID = \"$BUILD_ID\";" "$FE/dist/manager-boot.js")" = "1" ] \
  || { echo "could not write the build id into manager-boot.js" >&2; exit 1; }
tar -C "$FE/dist" -czf - . | vs_run_command "set -e; t=\$(mktemp -d); tar -xzf - -C \$t; sudo rm -rf '$TARGET.new'; sudo mv \$t '$TARGET.new'; sudo chmod -R a+rX '$TARGET.new'; sudo rm -rf '$TARGET.old'; if sudo test -d '$TARGET'; then sudo mv '$TARGET' '$TARGET.old'; fi; sudo mv '$TARGET.new' '$TARGET'; sudo rm -rf '$TARGET.old'; sudo ls '$TARGET' | tr '\n' ' '"
echo; echo "frontend $BUILD_ID deployed to $VS_REMOTE:$TARGET"
if [ "$PATCH" = "1" ]; then
  bash "$DIR/patch-manager-index.sh" "$BUILD_ID"
else
  echo "Manager index.html NOT updated: run patch-manager-index.sh $BUILD_ID (until then the Manager loads the old id)"
fi
