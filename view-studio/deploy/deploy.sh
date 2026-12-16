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
# Deploy the View Studio extension JAR to an OpenRemote Manager running in Docker.
#
# Steps: copy view-studio/backend/build/view-studio-extension-<version>.jar to the extensions directory of the
# Manager, remove older view-studio-extension-*.jar files there (nothing else), restart only the Manager container,
# wait until it is healthy, print the Manager log lines about View Studio.
#
# Usage: deploy/deploy.sh [--no-restart] [--help]
#
# Environment (or deploy/deploy.local.env; details in deploy/README.md):
#   VS_DEPLOY_HOST       Docker host of the Manager             (required in ssh mode)
#   VS_DEPLOY_USER       ssh user on that host, key auth only   (required in ssh mode)
#   VS_DEPLOY_ROOT       host folder mounted as /deployment     (required unless VS_DEPLOY_TARGET is set)
#   VS_DEPLOY_TARGET     extensions directory on the host       (default $VS_DEPLOY_ROOT/manager/extensions)
#   VS_DEPLOY_MODE       ssh or local                           (default ssh)
#   VS_DEPLOY_SUDO       sudo or empty                          (default sudo)
#   VS_DEPLOY_CONTAINER  Manager container name                 (default openremote-manager-1)
#   VS_DEPLOY_TIMEOUT    seconds to wait for healthy            (default 180)
#
# Exit codes: 0 success, 1 usage or local error, 2 remote copy failed, 3 container did not become healthy.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESTART=1
for arg in "$@"; do
  case "$arg" in
    --no-restart) RESTART=0 ;;
    -h|--help) sed -n '/^# Deploy the View Studio/,/^# Exit codes/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 1 ;;
  esac
done

# shellcheck source=common.sh
. "$SCRIPT_DIR/common.sh"
vs_require_connection
vs_root_path VS_DEPLOY_TARGET manager/extensions
TARGET="$VS_DEPLOY_TARGET"
CONTAINER="$VS_DEPLOY_CONTAINER"
TIMEOUT="${VS_DEPLOY_TIMEOUT:-180}"
BUILD_DIR="$SCRIPT_DIR/../backend/build"

# Exactly one extension JAR (sources, javadoc and plain archives are ignored).
shopt -s nullglob
jars=()
for f in "$BUILD_DIR"/view-studio-extension-*.jar; do
  case "$f" in
    *-sources.jar|*-javadoc.jar|*-plain.jar) ;;
    *) jars+=("$f") ;;
  esac
done
shopt -u nullglob
if [ "${#jars[@]}" -eq 0 ]; then
  echo "no view-studio-extension-*.jar in $BUILD_DIR; build the backend first" >&2
  exit 1
fi
if [ "${#jars[@]}" -gt 1 ]; then
  echo "more than one extension JAR in $BUILD_DIR, remove the old ones:" >&2
  printf '  %s\n' "${jars[@]}" >&2
  exit 1
fi
JAR="${jars[0]}"
JAR_NAME="$(basename "$JAR")"
case "$JAR_NAME" in
  *[!A-Za-z0-9._-]*) echo "unexpected characters in JAR name: $JAR_NAME" >&2; exit 1 ;;
esac
echo "deploying $JAR_NAME to $VS_REMOTE:$TARGET"

REMOTE_TMP="/tmp/$JAR_NAME.upload.$$"
if ! vs_copy "$JAR" "$REMOTE_TMP"; then
  echo "copy to $VS_REMOTE failed" >&2
  exit 2
fi

# Install the new JAR, then remove older View Studio JARs only.
if ! vs_run "$REMOTE_TMP" "$TARGET" "$JAR_NAME" <<'REMOTE_INSTALL'
set -euo pipefail
tmp="$1"; target="$2"; name="$3"
trap 'rm -f "$tmp"' EXIT
if ! sudo test -d "$target"; then
  echo "target directory $target does not exist on the server" >&2
  exit 1
fi
sudo install -m 0644 "$tmp" "$target/$name"
sudo find "$target" -maxdepth 1 -type f -name 'view-studio-extension-*.jar' ! -name "$name" -print -delete \
  | sed 's/^/removed /'
echo "installed $target/$name"
REMOTE_INSTALL
then
  echo "installing the JAR on $VS_REMOTE failed" >&2
  exit 2
fi

if [ "$RESTART" -eq 0 ]; then
  echo "--no-restart: container $CONTAINER not restarted; the new JAR is loaded at the next restart"
  echo "recent Manager log lines about View Studio:"
  vs_run "$CONTAINER" <<'REMOTE_LOGS' || true
set -uo pipefail
sudo docker logs --tail 2000 "$1" 2>&1 | grep -E -i 'viewstudio|view_studio|view studio' || echo "(none)"
REMOTE_LOGS
  exit 0
fi

# Restart only the Manager container, wait for healthy, print the relevant log lines.
set +e
vs_run "$CONTAINER" "$TIMEOUT" <<'REMOTE_RESTART'
set -uo pipefail
container="$1"; timeout="$2"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "restarting $container"
if ! sudo docker restart "$container" >/dev/null; then
  echo "docker restart $container failed" >&2
  exit 3
fi
start=$(date +%s)
state=""
while :; do
  state="$(sudo docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck:{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo unknown)"
  case "$state" in
    healthy|no-healthcheck:running) break ;;
  esac
  if [ $(( $(date +%s) - start )) -ge "$timeout" ]; then
    break
  fi
  sleep 3
done
elapsed=$(( $(date +%s) - start ))
echo "Manager log lines about View Studio since $since:"
sudo docker logs --since "$since" "$container" 2>&1 | grep -E -i 'viewstudio|view_studio|view studio' || echo "(none)"
case "$state" in
  healthy) echo "$container is healthy after ${elapsed}s" ;;
  no-healthcheck:running) echo "$container has no health check; it is running after ${elapsed}s" ;;
  *) echo "$container did not become healthy within ${timeout}s (state: $state)" >&2; exit 3 ;;
esac
REMOTE_RESTART
status=$?
set -e
if [ "$status" -ne 0 ]; then
  echo "deployment finished with errors (exit $status)" >&2
  exit 3
fi
echo "deployment complete"
