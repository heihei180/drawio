#!/usr/bin/env bash
# =============================================================================
# drawio full clean build for CI pipelines (Aliyun Codeup Flow / GitHub Actions
# / any Linux shell runner).
#
# Everything is rebuilt from source on every run, so it does not matter which
# files changed in the commit:
#   1. frontend: Ant + Closure Compiler rebuild of src/main/webapp/js/*.min.js
#   2. backend : npm ci --omit=dev + syntax check
#   3. artifact: release/drawio-release.tar.gz (src/main/webapp + server)
#
# Build environment requirements:
#   - Node.js 20/22 + npm
#   - JDK 8+ (java / JAVA_HOME)
#   - Apache Ant 1.10+ (ant on PATH or ANT_HOME=...)
#   See ci/Dockerfile.build for a ready-made image with all of the above.
#
# Usage:  bash scripts/ci-build.sh
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

log() { echo "[ci-build] $*"; }

# --- 1) Tool checks ----------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
	echo "[ci-build] ERROR: node not found in PATH" >&2
	exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
	echo "[ci-build] ERROR: npm not found in PATH" >&2
	exit 1
fi

if [ -n "${ANT_HOME:-}" ] && [ -x "$ANT_HOME/bin/ant" ]; then
	ANT_BIN="$ANT_HOME/bin/ant"
elif [ -x "$ANT_HOME/bin/ant.bat" ]; then
	ANT_BIN="$ANT_HOME/bin/ant.bat"
else
	ANT_BIN="$(command -v ant || true)"
fi

if [ -z "$ANT_BIN" ] || [ ! -x "$ANT_BIN" ]; then
	echo "[ci-build] ERROR: ant not found (install Ant 1.10+ or set ANT_HOME)" >&2
	exit 1
fi

log "node $(node -v), npm $(npm -v)"
log "$($ANT_BIN -version | head -1)"
log "$(java -version 2>&1 | head -1)"

# UTF-8 is required: without it the merge step fails on emoji in shapes.js
export ANT_OPTS="-Dfile.encoding=UTF-8"

# --- 2) Frontend: full rebuild of all bundles --------------------------------
log "Building frontend bundles (ant app)..."
(
	cd etc/build
	"$ANT_BIN" app
)

for f in app.min.js viewer.min.js viewer-static.min.js extensions.min.js \
	orgchart.min.js shapes-14-6-5.min.js stencils.min.js integrate.min.js; do
	if [ ! -s "src/main/webapp/js/$f" ]; then
		echo "[ci-build] ERROR: missing frontend output src/main/webapp/js/$f" >&2
		exit 1
	fi
done
log "Frontend bundles OK (src/main/webapp/js/*.min.js)"

# --- 3) Backend: production dependencies + syntax check ----------------------
log "Installing backend dependencies (npm ci --omit=dev)..."
(
	cd server
	npm ci --omit=dev --no-audit --no-fund
)
for f in server/src/*.js server/src/routes/*.js server/scripts/*.js; do
	node --check "$f"
done
log "Backend OK (server/)"

# --- 4) Package deploy artifact ----------------------------------------------
rm -rf release
mkdir -p release
log "Packaging release/drawio-release.tar.gz ..."
tar -czf release/drawio-release.tar.gz src/main/webapp server

log "Artifact ready: release/drawio-release.tar.gz"
ls -lh release/drawio-release.tar.gz
log "DONE"
