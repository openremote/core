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
# Copies the OpenRemote Manager JARs that the View Studio backend compiles against into view-studio/backend/lib
# (git-ignored). Nothing from that folder is redistributed: build.sh only compiles against it, and the extension JAR
# contains View Studio's own classes and resources. The JARs are those of /opt/app/lib, the Manager's class path.
#
# Usage: bash view-studio/scripts/fetch-manager-libs.sh [<version>]                    (default 1.36.0)
#        bash view-studio/scripts/fetch-manager-libs.sh --from-container [<version>]
#
# Two sources:
#   image (default)    the official Manager Docker image, read with the local Docker CLI (needs access to a Docker
#                      daemon on this machine; the image is pulled if it is not present).
#   --from-container   the running Manager container on the Docker host of your installation, reached like the
#                      deploy scripts reach it (over SSH by default; no Docker needed on this machine). The host
#                      runs `docker cp` from the container into a temporary folder and sends the files back as a
#                      tar stream over the same SSH connection. Settings come from the environment or from
#                      view-studio/deploy/deploy.local.env, exactly as for the deploy scripts (deploy/README.md):
#                      VS_DEPLOY_MODE, VS_DEPLOY_HOST, VS_DEPLOY_USER, VS_DEPLOY_SUDO, VS_DEPLOY_CONTAINER. The
#                      container must run the requested version: the copy is refused when it holds no
#                      openremote-model-<version>.jar.
#
# Environment (optional):
#   VS_MANAGER_IMAGE     image repository (image source only)   (default openremote/manager)
#   VS_MANAGER_LIB_DIR   destination folder; a relative path is relative to the current directory
#                                                               (default view-studio/backend/lib)
set -euo pipefail

SOURCE="image"
VERSION=""
for arg in "$@"; do
  case "$arg" in
    --from-container) SOURCE="container" ;;
    -h | --help) sed -n '/^# Copies the OpenRemote Manager JARs/,/^set -euo pipefail/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $arg (supported: --from-container)" >&2; exit 2 ;;
    *)
      [ -z "$VERSION" ] || { echo "only one version may be given" >&2; exit 2; }
      VERSION="$arg"
      ;;
  esac
done
VERSION="${VERSION:-1.36.0}"
[[ "$VERSION" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || { echo "invalid version '$VERSION'" >&2; exit 2; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${VS_MANAGER_LIB_DIR:-$DIR/../backend/lib}"
if command -v cygpath > /dev/null 2>&1; then DEST="$(cygpath -u -- "$DEST")"; fi

if [ "$SOURCE" = "image" ]; then
  IMAGE="${VS_MANAGER_IMAGE:-openremote/manager}:$VERSION"
  command -v docker > /dev/null 2>&1 || {
    echo "docker is not on the PATH; without Docker on this machine, copy the JARs from the running Manager" >&2
    echo "container instead: bash view-studio/scripts/fetch-manager-libs.sh --from-container $VERSION" >&2
    exit 1
  }
  if ! docker image inspect "$IMAGE" > /dev/null 2>&1; then
    echo "pulling $IMAGE"
    docker pull "$IMAGE"
  fi
else
  # shellcheck source=../deploy/common.sh
  . "$DIR/../deploy/common.sh"
  vs_require_connection
  [[ "$VS_DEPLOY_CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] \
    || { echo "invalid VS_DEPLOY_CONTAINER '$VS_DEPLOY_CONTAINER'" >&2; exit 2; }
  if [ "$VS_DEPLOY_MODE" = "ssh" ]; then
    command -v ssh > /dev/null 2>&1 || { echo "ssh is not on the PATH" >&2; exit 1; }
  fi
fi

mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd)"
STAGE="$DEST/.fetch.$$"
cid=""
cleanup() {
  if [ -n "$cid" ]; then docker rm -f "$cid" > /dev/null 2>&1 || true; fi
  rm -rf "$STAGE"
}
trap cleanup EXIT
mkdir -p "$STAGE"

if [ "$SOURCE" = "image" ]; then
  FROM="$IMAGE"
  cid="$(docker create "$IMAGE")"
  # Copy into the current directory (a relative destination), and keep Git Bash on Windows from rewriting the
  # container path "<id>:/opt/app/lib/." as a Windows path.
  (cd "$STAGE" && MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' docker cp "$cid:/opt/app/lib/." .)
else
  FROM="container $VS_DEPLOY_CONTAINER on $VS_REMOTE"
  echo "copying /opt/app/lib from $FROM"
  # The remote script writes only the tar stream to stdout; its messages go to stderr. The temporary folder on the
  # Docker host is removed when the script ends, also after an error.
  vs_run "$VS_DEPLOY_CONTAINER" <<'REMOTE_FETCH' | (cd "$STAGE" && tar -xf -)
set -euo pipefail
container="$1"
tmp="$(mktemp -d)"
trap 'sudo rm -rf "$tmp"' EXIT
echo "image of $container: $(sudo docker inspect -f '{{.Config.Image}}' "$container")" >&2
sudo docker cp "$container:/opt/app/lib/." "$tmp/" >&2
sudo tar -C "$tmp" -cf - .
REMOTE_FETCH
fi

shopt -s nullglob
jars=("$STAGE"/*.jar)
shopt -u nullglob
if [ "${#jars[@]}" -eq 0 ]; then
  echo "no JARs found in $FROM:/opt/app/lib" >&2
  exit 1
fi
if [ "$SOURCE" = "container" ] && [ ! -f "$STAGE/openremote-model-$VERSION.jar" ]; then
  echo "$FROM does not run Manager $VERSION (no openremote-model-$VERSION.jar in /opt/app/lib); found:" >&2
  (cd "$STAGE" && ls openremote-model-*.jar 2>/dev/null || echo "(no openremote-model JAR)") | sed 's/^/  /' >&2
  echo "nothing was changed in $DEST" >&2
  exit 1
fi

# Replace the JARs of an earlier run; other files in the folder are left alone.
find "$DEST" -maxdepth 1 -type f -name '*.jar' -delete
mv "${jars[@]}" "$DEST"/
echo "copied ${#jars[@]} JARs from $FROM to $DEST"
