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
# Shared settings of the deploy scripts (sourced by deploy.sh, deploy-frontend.sh and patch-manager-index.sh, not
# run on its own). See README.md in this folder for the variables.
#
# Settings come from the environment. An optional file deploy.local.env next to this script (git-ignored, one
# VS_NAME=value per line, '#' comments) supplies values that are not set in the environment; the environment wins.

VS_DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

vs_load_local_env() {
  local file="$VS_DEPLOY_DIR/deploy.local.env" line key value
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in '' | '#'*) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    if [ "$key" = "$line" ] || ! [[ "$key" =~ ^VS_[A-Z0-9_]+$ ]]; then
      echo "deploy.local.env: ignoring a line that is not VS_NAME=value" >&2
      continue
    fi
    case "$value" in
      \"*\") value="${value:1:${#value}-2}" ;;
      \'*\') value="${value:1:${#value}-2}" ;;
    esac
    if [ -z "${!key+x}" ]; then export "$key=$value"; fi
  done < "$file"
}
vs_load_local_env

# ssh: run on the Docker host over SSH (key authentication, no password prompt); local: run on this machine.
VS_DEPLOY_MODE="${VS_DEPLOY_MODE:-ssh}"
# Prefix for the commands that need root on the Docker host (docker, install, mv in the deployment folder). Set it to
# an empty value when the deploying user may run them directly (for example a member of the docker group who owns
# the deployment folder).
VS_DEPLOY_SUDO="${VS_DEPLOY_SUDO-sudo}"
VS_DEPLOY_CONTAINER="${VS_DEPLOY_CONTAINER:-openremote-manager-1}"
VS_SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)

# vs_need <variable> <message>: exits with the message when the variable is unset or empty.
vs_need() {
  if [ -z "${!1:-}" ]; then
    echo "$2" >&2
    echo "(see view-studio/deploy/README.md)" >&2
    exit 1
  fi
}

# Checks the connection settings and sets VS_REMOTE (user@host, or "local").
vs_require_connection() {
  case "$VS_DEPLOY_MODE" in
    ssh)
      vs_need VS_DEPLOY_HOST "VS_DEPLOY_HOST is not set: the Docker host that runs the OpenRemote Manager (or VS_DEPLOY_MODE=local)"
      vs_need VS_DEPLOY_USER "VS_DEPLOY_USER is not set: the SSH user on $VS_DEPLOY_HOST (key authentication)"
      VS_REMOTE="$VS_DEPLOY_USER@$VS_DEPLOY_HOST"
      ;;
    local) VS_REMOTE="local" ;;
    *) echo "VS_DEPLOY_MODE must be 'ssh' or 'local', not '$VS_DEPLOY_MODE'" >&2; exit 1 ;;
  esac
  case "$VS_DEPLOY_SUDO" in
    sudo | '') ;;
    *) echo "VS_DEPLOY_SUDO must be 'sudo' or empty, not '$VS_DEPLOY_SUDO'" >&2; exit 1 ;;
  esac
}

# vs_root_path <variable> <path below VS_DEPLOY_ROOT>: sets the variable to $VS_DEPLOY_ROOT/<path> unless it is
# already set (each derived folder can be given on its own).
vs_root_path() {
  if [ -n "${!1:-}" ]; then return 0; fi
  vs_need VS_DEPLOY_ROOT "VS_DEPLOY_ROOT is not set: the folder on the Docker host that is mounted into the Manager container as /deployment (or set $1)"
  printf -v "$1" '%s/%s' "${VS_DEPLOY_ROOT%/}" "$2"
}

# The remote side always calls `sudo`; without VS_DEPLOY_SUDO it is defined as a plain pass-through.
vs_sudo_prelude() {
  if [ -z "$VS_DEPLOY_SUDO" ]; then printf '%s\n' 'sudo() { "$@"; }'; fi
}

# vs_run [args...]: runs the bash script read from stdin on the Docker host with the given arguments.
vs_run() {
  { vs_sudo_prelude; cat; } | if [ "$VS_DEPLOY_MODE" = "local" ]; then
    bash -s -- "$@"
  else
    ssh "${VS_SSH_OPTS[@]}" "$VS_REMOTE" bash -s -- "$@"
  fi
}

# vs_run_command <command>: runs one shell command on the Docker host; stdin is passed through unchanged.
vs_run_command() {
  local cmd="$1"
  if [ -z "$VS_DEPLOY_SUDO" ]; then cmd='sudo() { "$@"; }; '"$cmd"; fi
  if [ "$VS_DEPLOY_MODE" = "local" ]; then
    bash -c "$cmd"
  else
    ssh "${VS_SSH_OPTS[@]}" "$VS_REMOTE" "$cmd"
  fi
}

# vs_copy <local file> <path on the Docker host>
# scp gets the local file as ./<name> from inside its folder: a local path is then never mistaken for host:path (as a
# Windows path D:/... would be), and neither a /d/... path nor a space in the folder name reaches scp.
vs_copy() {
  if [ "$VS_DEPLOY_MODE" = "local" ]; then
    cp "$1" "$2"
  else
    (cd "$(dirname "$1")" && scp "${VS_SSH_OPTS[@]}" -q "./$(basename "$1")" "$VS_REMOTE:$2")
  fi
}
