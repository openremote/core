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
# Builds the View Studio extension JAR and runs the unit tests.
#
#   bash view-studio/backend/build.sh [--skip-tests]
#
# Compiles against the OpenRemote Manager JARs only (no other dependencies). They are taken from the first of:
#   $VS_MANAGER_LIB_DIR            if set; a relative path is relative to the directory the script is run from
#   lib/                           (this folder) filled by ../scripts/fetch-manager-libs.sh from the Manager image
#   ../../backend/lib              a Manager JAR folder kept next to view-studio/ in a larger working tree
# Works from any directory, in Git Bash on Windows and on Linux or macOS. VS_MANAGER_LIB_DIR may be given in any form
# the shell understands (relative, /d/... or D:/... in Git Bash, with spaces when quoted); every path handed to javac,
# java and node is converted to the form the native tools expect. Exits non-zero if the Manager JARs are missing or
# incomplete, or if compilation, the JAR check or any test fails.
set -euo pipefail

SKIP_TESTS=0
for arg in "$@"; do
  case "$arg" in
    --skip-tests) SKIP_TESTS=1 ;;
    *) echo "Unknown option: $arg (supported: --skip-tests)" >&2; exit 2 ;;
  esac
done

# Windows (Git Bash, MSYS2, Cygwin): the JDK and Node are native Windows programs. They get absolute paths in mixed
# form (D:/dir/file, from cygpath -m) and ';' between class path entries, and the shell's own argument conversion is
# switched off so it cannot rewrite them a second time. Elsewhere paths are passed unchanged with ':' between entries.
if command -v cygpath > /dev/null 2>&1; then
  HAS_CYGPATH=1
  SEP=";"
  export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
else
  HAS_CYGPATH=0
  SEP=":"
fi
# native_path <path>: the path as the JDK and Node expect it on this platform.
native_path() {
  if [ "$HAS_CYGPATH" = "1" ]; then cygpath -m -- "$1"; else printf '%s\n' "$1"; fi
}
# posix_path <path>: the path as this shell expects it (accepts D:\dir and D:/dir in Git Bash).
posix_path() {
  if [ "$HAS_CYGPATH" = "1" ]; then cygpath -u -- "$1"; else printf '%s\n' "$1"; fi
}

# A relative VS_MANAGER_LIB_DIR is resolved against the caller's directory, before changing to the script's folder.
LIB_DIR_GIVEN=""
if [ -n "${VS_MANAGER_LIB_DIR:-}" ]; then
  LIB_DIR_GIVEN="$(posix_path "$VS_MANAGER_LIB_DIR")"
  if [ ! -d "$LIB_DIR_GIVEN" ]; then
    echo "VS_MANAGER_LIB_DIR is not a folder: $VS_MANAGER_LIB_DIR (resolved from $(pwd))" >&2
    exit 1
  fi
  LIB_DIR_GIVEN="$(cd "$LIB_DIR_GIVEN" && pwd)"
fi

cd "$(dirname "${BASH_SOURCE[0]}")"

VERSION="0.1.0"
JAR="build/view-studio-extension-${VERSION}.jar"
if [ -n "$LIB_DIR_GIVEN" ]; then
  LIB_DIR="$LIB_DIR_GIVEN"
elif ls lib/*.jar > /dev/null 2>&1; then
  LIB_DIR="$(pwd)/lib"
elif [ -d ../../backend/lib ]; then
  LIB_DIR="$(cd ../../backend/lib && pwd)"
else
  LIB_DIR="$(pwd)/lib"
fi

lib_hint() {
  echo "Fill view-studio/backend/lib with 'bash view-studio/scripts/fetch-manager-libs.sh 1.36.0' (needs Docker) or" >&2
  echo "'bash view-studio/scripts/fetch-manager-libs.sh --from-container 1.36.0' (over SSH, see view-studio/SETUP.md)," >&2
  echo "or set VS_MANAGER_LIB_DIR to a folder with the JARs of /opt/app/lib of the openremote/manager:1.36.0 image." >&2
}
if ! ls "$LIB_DIR"/*.jar > /dev/null 2>&1; then
  echo "No Manager JARs in $LIB_DIR." >&2
  lib_hint
  exit 1
fi
# The JARs the sources import from directly (the rest of the folder is needed for their own dependencies). A folder
# that lacks one of them is not a copy of /opt/app/lib; javac would report hundreds of missing packages instead.
missing=()
for pattern in openremote-model- openremote-container- openremote-manager- jackson-core- jackson-databind- \
  jackson-annotations- jakarta.ws.rs-api- jakarta.annotation-api- jakarta.servlet-api- hibernate-core- \
  micrometer-core-; do
  if ! ls "$LIB_DIR/$pattern"[0-9]*.jar > /dev/null 2>&1; then missing+=("$pattern*.jar"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "The Manager JAR folder $LIB_DIR lacks: ${missing[*]}" >&2
  lib_hint
  exit 1
fi
echo "== Manager JARs: $LIB_DIR"
# Class path wildcard (every JAR of the folder) in the native form; quoted at every use, so spaces are kept.
LIB="$(native_path "$LIB_DIR")/*"

# All lint categories are errors except "path": several Manager JARs carry Class-Path manifest
# entries for JARs that are not there (calimero, usb4java, slf4j, log4j, ...), and javac reports each of them as a
# "bad path element" warning. Those come from the platform JARs, not from our code, so only that category is off.
# An empty -sourcepath stops javac from compiling the .java sources that some Manager JARs contain (openremote-model
# does); without it, platform classes such as org/openremote/model/Container.class would end up in our JAR.
JAVAC_OPTS=(--release 21 -encoding UTF-8 -proc:none -Xlint:all,-path -Werror -implicit:none -sourcepath "")

rm -rf build
mkdir -p build/classes build/test-classes

echo "== Compiling main sources"
find src/main/java -name '*.java' | sort > build/main-sources.txt
javac "${JAVAC_OPTS[@]}" -cp "$LIB" -d build/classes @build/main-sources.txt
cp -r src/main/resources/. build/classes/

echo "== Creating $JAR"
jar --create --file "$JAR" -C build/classes .
jar --list --file "$JAR" | grep -v '/$' > build/jar-contents.txt
for required in \
  META-INF/services/org.openremote.model.ContainerService \
  db/V001__init.sql \
  db/V002__presentation.sql \
  i18n/system.json \
  i18n/system.tr.json \
  org/viewstudio/ViewStudioService.class \
  org/viewstudio/builtin/BuiltinWidgets.class; do
  if ! grep -qx "$required" build/jar-contents.txt; then
    echo "JAR check failed: $required missing" >&2
    exit 1
  fi
done
if grep -q '^org/viewstudio/testing/\|Test\.class$' build/jar-contents.txt; then
  echo "JAR check failed: test classes in the JAR" >&2
  exit 1
fi
for name in flex-container grid-container value-display button text-input data-table echarts-chart absolute-container \
  view-slot menu-nav locale-select theme-select; do
  for file in widget.js widget.css manifest.json; do
    if ! grep -qx "builtin/$name/$file" build/jar-contents.txt; then
      echo "JAR check failed: builtin/$name/$file missing" >&2
      exit 1
    fi
  done
done
if grep -v '^META-INF/\|^db/\|^builtin/\|^i18n/\|^org/viewstudio/' build/jar-contents.txt; then
  echo "JAR check failed: entries outside org/viewstudio, builtin, db, i18n and META-INF (listed above)" >&2
  exit 1
fi
# The migrations must stay byte-identical to their documented copies (internal contracts folder of the working tree)
# when that folder is present.
for migration in V001__init.sql V002__presentation.sql; do
  CONTRACT="../../docs/view-studio/contracts/$migration"
  if [ -f "$CONTRACT" ] && ! cmp -s "$CONTRACT" "src/main/resources/db/$migration"; then
    echo "db/$migration differs from $CONTRACT" >&2
    exit 1
  fi
done
echo "JAR ok: $(wc -l < build/jar-contents.txt | tr -d ' ') entries"

if [ "$SKIP_TESTS" = "1" ]; then
  echo "== Tests skipped"
  exit 0
fi

echo "== Compiling tests"
find src/test/java -name '*.java' | sort > build/test-sources.txt
javac "${JAVAC_OPTS[@]}" -cp "build/classes${SEP}${LIB}" -d build/test-classes @build/test-sources.txt
if [ -d src/test/resources ]; then
  cp -r src/test/resources/. build/test-classes/
fi

echo "== Running tests"
java -cp "build/test-classes${SEP}build/classes${SEP}${LIB}" org.viewstudio.testing.TestRunner

# Optional: the browserless smoke test of the built-in widgets (src/test/js/builtin_smoke.mjs) and the test of the
# example widget (../examples/hello-widget, same fake DOM). They run when node is on the PATH and then fail the build
# like any other test; without node they are skipped and say so.
if command -v node > /dev/null 2>&1; then
  echo "== Widget smoke test (node $(node --version))"
  node src/test/js/builtin_smoke.mjs
  echo "== Example widget test (examples/hello-widget)"
  node --test --test-reporter=spec ../examples/hello-widget/test/widget.test.mjs
else
  echo "== Widget smoke test SKIPPED: node is not on the PATH (the built-in widgets were not loaded under Node)"
fi
