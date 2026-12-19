#!/usr/bin/env sh
# MICRO-X 跨平台本地启动脚本（macOS / Linux）— EXT-E-07
# 用法：./start.sh [port]   默认 8765；优先 Node.js 18+，否则回退 Python 3
set -e
cd "$(dirname "$0")"
PORT="${1:-8765}"

if command -v node >/dev/null 2>&1 && node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)" >/dev/null 2>&1; then
  echo "使用 Node.js 启动：http://localhost:${PORT}/"
  if command -v xdg-open >/dev/null 2>&1; then (sleep 1; xdg-open "http://localhost:${PORT}/" >/dev/null 2>&1 || true) &
  elif command -v open >/dev/null 2>&1; then (sleep 1; open "http://localhost:${PORT}/" >/dev/null 2>&1 || true) &
  fi
  exec node server.js "$PORT"
fi

if command -v python3 >/dev/null 2>&1; then
  echo "未找到 Node.js 18+，改用 python3 -m http.server（不发送 COOP/COEP 响应头，建议安装 Node.js）"
  echo "地址：http://localhost:${PORT}/"
  exec python3 -m http.server "$PORT" --bind 127.0.0.1
fi

echo "[错误] 未找到 Node.js 18+ 或 Python 3，请先安装其中之一。" >&2
exit 1
