#!/usr/bin/env bash
set -euo pipefail

APP_NAME="${APP_NAME:-pcolol}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-3001}"
SKIP_PULL="${SKIP_PULL:-0}"
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"

if [[ -n "${RUN_USER:-}" ]]; then
  SERVICE_USER="$RUN_USER"
elif [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" ]]; then
  SERVICE_USER="$SUDO_USER"
else
  SERVICE_USER="$(id -un)"
fi

if [[ "$EUID" -eq 0 ]]; then
  SUDO=""
else
  SUDO="sudo"
fi

run_as_app_user() {
  if [[ "$EUID" -eq 0 && "$SERVICE_USER" != "root" ]]; then
    sudo -u "$SERVICE_USER" env "PATH=$PATH" "$@"
  else
    "$@"
  fi
}

log() {
  printf '[deploy] %s\n' "$*"
}

die() {
  printf '[deploy] ERROR: %s\n' "$*" >&2
  exit 1
}

[[ -f "${APP_DIR}/package.json" ]] || die "未找到 ${APP_DIR}/package.json"
command -v systemctl >/dev/null 2>&1 || die "未找到 systemctl，当前系统可能不是 systemd"

# Resolve node/npm (also honor SERVICE_USER's PATH when invoked via sudo)
NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"
if [[ -z "$NODE_BIN" && "$EUID" -eq 0 && "$SERVICE_USER" != "root" ]]; then
  NODE_BIN="$(sudo -u "$SERVICE_USER" -H bash -lc 'command -v node' 2>/dev/null || true)"
  NPM_BIN="$(sudo -u "$SERVICE_USER" -H bash -lc 'command -v npm' 2>/dev/null || true)"
fi
[[ -n "$NODE_BIN" ]] || die "未找到 node，请先安装 Node.js (>= 18)"
[[ -n "$NPM_BIN" ]] || die "未找到 npm，请先安装 npm"

NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="${NODE_DIR}:${PATH}"

NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 18 )); then
  die "Node.js 版本过低 (当前 v$("$NODE_BIN" -p 'process.versions.node'))，需要 >= 18"
fi

log "应用名称: ${APP_NAME}"
log "项目目录: ${APP_DIR}"
log "运行用户: ${SERVICE_USER}"
log "监听端口: ${PORT}"
log "Node 路径: ${NODE_BIN}"

cd "$APP_DIR"

# 1. 可选拉取最新代码
if [[ "$SKIP_PULL" != "1" && -d "${APP_DIR}/.git" ]]; then
  log "拉取最新代码 (git pull --ff-only)..."
  run_as_app_user git pull --ff-only || die "git pull 失败；如需跳过请使用 SKIP_PULL=1 ./deploy.sh"
fi

# 2. 安装依赖（显式包含 devDependencies，因为 build 需要 vite / typescript）
if [[ -f "${APP_DIR}/package-lock.json" ]]; then
  log "安装依赖 (npm ci --include=dev)..."
  run_as_app_user "$NPM_BIN" ci --include=dev
else
  log "安装依赖 (npm install --include=dev)..."
  run_as_app_user "$NPM_BIN" install --include=dev
fi

# 3. 构建前后端
log "构建项目 (npm run build)..."
run_as_app_user "$NPM_BIN" run build

ENTRY_FILE="${APP_DIR}/dist-server/server/index.js"
[[ -f "$ENTRY_FILE" ]] || die "构建完成但未找到入口文件: ${ENTRY_FILE}"

# 4. 写入 systemd 服务文件
log "写入 systemd 服务: ${SERVICE_FILE}"
$SUDO tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=PCOL Snooker Online Server (${APP_NAME})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${PORT}
Environment=PATH=${NODE_DIR}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=${NODE_BIN} ${ENTRY_FILE}
Restart=always
RestartSec=3
NoNewPrivileges=true
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${APP_NAME}

[Install]
WantedBy=multi-user.target
EOF

# 5. 重载 systemd、设置开机自启并启动/重启服务
log "重载 systemd 并启用开机自启..."
$SUDO systemctl daemon-reload
$SUDO systemctl enable "${APP_NAME}.service"

log "启动/重启服务 ${APP_NAME}.service..."
$SUDO systemctl restart "${APP_NAME}.service"

# 6. 健康检查
HEALTH_URL="http://127.0.0.1:${PORT}/health"
log "检查健康状态: ${HEALTH_URL}"
HEALTH_OK=0
for _ in $(seq 1 15); do
  if "$NODE_BIN" -e "fetch('${HEALTH_URL}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [[ "$HEALTH_OK" -ne 1 ]]; then
  printf '[deploy] ERROR: 健康检查失败，最近日志如下:\n' >&2
  $SUDO systemctl status "${APP_NAME}.service" --no-pager >&2 || true
  $SUDO journalctl -u "${APP_NAME}.service" -n 30 --no-pager >&2 || true
  exit 1
fi

log "部署成功！服务已运行并设置为开机自启。"
cat <<EOF

常用管理命令:
  查看状态: sudo systemctl status ${APP_NAME}
  实时日志: sudo journalctl -u ${APP_NAME} -f
  重启服务: sudo systemctl restart ${APP_NAME}
  停止服务: sudo systemctl stop ${APP_NAME}
  取消自启: sudo systemctl disable ${APP_NAME}
  健康检查: curl ${HEALTH_URL}
  后续更新: cd ${APP_DIR} && ./deploy.sh
EOF
