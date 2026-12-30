#!/usr/bin/env bash
# =============================================================================
# 服务端源码构建 + 发布脚本（每次执行都从源码全量重建，不信任仓库里的 *.min.js）
#
# 运行位置：部署服务器上的仓库根目录（如 /opt/drawio）
# 服务器需要：Node.js 20/22 + npm、JDK 8+、Apache Ant 1.10+、git、MySQL
#
# 执行内容：
#   0. GIT_PULL=1 时先 git pull --ff-only 拉取最新源码
#   1. 删除已提交的生成产物（app.min.js / viewer*.min.js / extensions.min.js 等），
#      用 Ant + Closure Compiler 从 src/main/webapp/js/diagramly 等源码全量重建
#   2. cd server && npm ci --omit=dev，并语法检查全部后端文件
#   3. 读取 /etc/drawio/server.env，执行 npm run init-db（幂等建表/升级/默认用户）
#   4. systemctl restart drawio-server，并轮询 /api/health 确认启动成功
#
# 用法：
#   sudo GIT_PULL=1 bash scripts/server-build.sh                  # 拉代码并全量构建发布
#   sudo bash scripts/server-build.sh                             # 用当前目录源码构建发布
# 可选环境变量：
#   GIT_PULL=1         执行前先 git pull --ff-only
#   ENV_FILE=...       环境变量文件，默认 /etc/drawio/server.env
#   SERVICE_NAME=...   systemd 服务名，默认 drawio-server
#   SKIP_INIT_DB=1     跳过数据库初始化
#   SKIP_RESTART=1     只构建不重启服务
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${ENV_FILE:-/etc/drawio/server.env}"
SERVICE_NAME="${SERVICE_NAME:-drawio-server}"
ANT_OPTS="-Dfile.encoding=UTF-8"
export ANT_OPTS

log() { echo "[server-build] $*"; }

# --- 0) Pull latest source (optional) ----------------------------------------
if [ "${GIT_PULL:-0}" = "1" ]; then
	if command -v git >/dev/null 2>&1 && [ -d .git ]; then
		log "Pulling latest source from git..."
		git pull --ff-only
		log "HEAD: $(git log -1 --oneline)"
	else
		log "WARNING: GIT_PULL=1 but this is not a git checkout, skipped"
	fi
fi

# --- 1) Tool checks ----------------------------------------------------------
for tool in node npm java; do
	if ! command -v "$tool" >/dev/null 2>&1; then
		echo "[server-build] ERROR: $tool not found in PATH" >&2
		exit 1
	fi
done

if [ -n "${ANT_HOME:-}" ] && [ -x "$ANT_HOME/bin/ant" ]; then
	ANT_BIN="$ANT_HOME/bin/ant"
elif [ -n "${ANT_HOME:-}" ] && [ -x "$ANT_HOME/bin/ant.bat" ]; then
	ANT_BIN="$ANT_HOME/bin/ant.bat"
else
	ANT_BIN="$(command -v ant || true)"
fi

if [ -z "$ANT_BIN" ] || [ ! -x "$ANT_BIN" ]; then
	echo "[server-build] ERROR: ant not found (install Apache Ant 1.10+ or set ANT_HOME)" >&2
	exit 1
fi

log "node $(node -v), npm $(npm -v)"
log "java: $(java -version 2>&1 | head -1)"
log "ant : $($ANT_BIN -version | head -1)"

# --- 2) Frontend: delete generated bundles and rebuild from source -----------
log "Removing previously generated bundles (force full rebuild from source)..."
rm -f \
	src/main/webapp/js/app.min.js \
	src/main/webapp/js/viewer.min.js \
	src/main/webapp/js/viewer-static.min.js \
	src/main/webapp/js/extensions.min.js \
	src/main/webapp/js/orgchart.min.js \
	src/main/webapp/js/shapes-14-6-5.min.js

log "Building frontend from source (ant app)..."
(
	cd etc/build
	"$ANT_BIN" app
)

for f in app.min.js viewer.min.js viewer-static.min.js extensions.min.js \
	orgchart.min.js shapes-14-6-5.min.js stencils.min.js integrate.min.js; do
	if [ ! -s "src/main/webapp/js/$f" ]; then
		echo "[server-build] ERROR: frontend build output missing: src/main/webapp/js/$f" >&2
		exit 1
	fi
done
log "Frontend rebuilt: $(ls -lh src/main/webapp/js/app.min.js | awk '{print $5}') app.min.js"

# --- 3) Backend: install production deps + syntax check ----------------------
log "Installing backend dependencies (npm ci --omit=dev)..."
(
	cd server
	npm ci --omit=dev --no-audit --no-fund
)
for f in server/src/*.js server/src/routes/*.js server/scripts/*.js; do
	node --check "$f"
done
log "Backend OK"

# --- 4) Database init / upgrade (idempotent) ---------------------------------
if [ -f "$ENV_FILE" ]; then
	set -a
	# shellcheck disable=SC1090
	. "$ENV_FILE"
	set +a
fi

if [ "${SKIP_INIT_DB:-0}" = "1" ]; then
	log "SKIP_INIT_DB=1, skipping database init"
elif [ -n "${DB_PASSWORD:-}" ] || [ -n "${DB_USER:-}" ]; then
	log "Initializing/upgrading database schema (npm run init-db)..."
	(
		cd server
		npm run init-db
	)
else
	log "WARNING: no database env found ($ENV_FILE missing or empty), skipping init-db"
fi

# --- 5) Restart service + health check ---------------------------------------
if [ "${SKIP_RESTART:-0}" = "1" ]; then
	log "SKIP_RESTART=1, skipping service restart"
else
	if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^${SERVICE_NAME}\.service"; then
		log "Restarting service ${SERVICE_NAME}..."
		if [ "$(id -u)" -eq 0 ]; then
			systemctl restart "$SERVICE_NAME"
		else
			sudo systemctl restart "$SERVICE_NAME"
		fi
	else
		log "WARNING: systemd unit ${SERVICE_NAME}.service not found; start server manually: (cd server && npm start)"
	fi

	HEALTH_PORT="${PORT:-8080}"
	log "Health check: http://127.0.0.1:${HEALTH_PORT}/api/health"
	ok=0
	for i in $(seq 1 20); do
		if curl -fsS "http://127.0.0.1:${HEALTH_PORT}/api/health" >/dev/null 2>&1; then
			ok=1
			break
		fi
		sleep 1
	done

	if [ "$ok" = "1" ]; then
		log "Health check OK: $(curl -fsS "http://127.0.0.1:${HEALTH_PORT}/api/health")"
	else
		echo "[server-build] ERROR: health check failed after restart" >&2
		exit 1
	fi
fi

log "Build ID: $(date '+%Y-%m-%d %H:%M:%S %z') / $(git log -1 --oneline 2>/dev/null || echo 'no git')"
log "DONE"
