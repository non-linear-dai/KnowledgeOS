#!/bin/bash
# A completely separate workspace and loopback stack for everyday use.
set -eu
umask 077
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
HOME_DIR="${KNOWLEDGEOS_PERSONAL_HOME:-$ROOT/.personal}"
DATA="$HOME_DIR/workspace"
STUDIO="$ROOT/prototype/ontology-studio"
KOS="$ROOT/.venv/bin/knowledgeos"
mkdir -p "$HOME_DIR/backups" "$HOME_DIR/logs" "$ROOT/tmp"
export PATH="/opt/homebrew/bin:/usr/local/bin:$ROOT/.preview-tools/node/bin:$PATH"
NODE_FALLBACK="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin"
case "$(command -v node || true)" in
  ""|*/ChatGPT.app/*) if [ -x "$NODE_FALLBACK/node" ]; then export PATH="$NODE_FALLBACK:$PATH"; fi ;;
esac
if ! [ -x "$KOS" ]; then
  python3 -m venv "$ROOT/.venv"
  "$ROOT/.venv/bin/python" -m pip install -e "$ROOT"
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)' 2>/dev/null; then
  echo "请先安装 Node.js 22.13 或更新版本。"; exit 1
fi
if ! [ -f "$STUDIO/node_modules/vinext/dist/cli.js" ]; then
  (cd "$STUDIO" && npx --yes pnpm@11.25.0 install --frozen-lockfile)
fi
for p in 5273 8887 8890 8891; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then
    echo "端口 $p 已在使用，未启动新的个人工作区。"; exit 1
  fi
done
snapshot() {
  local stamp="$(date '+%Y%m%d-%H%M%S')-$$-$1" library
  "$KOS" --root "$DATA" backup-full "$HOME_DIR/backups/$stamp" > "$HOME_DIR/logs/backup.log" || return 1
  for library in "$DATA.libraries"/*; do
    [ -f "$library/runtime/knowledge.state.db" ] || continue
    "$KOS" --root "$library" backup-full "$HOME_DIR/backups/libraries/${library##*/}/$stamp" >> "$HOME_DIR/logs/backup.log" || return 1
  done
}
if [ -e "$DATA" ]; then
  snapshot before
else
  "$KOS" --root "$ROOT" init-personal "$DATA"
fi
"$KOS" --root "$DATA" rebuild > "$HOME_DIR/logs/rebuild.log"
"$KOS" --root "$DATA" verify-ledger
# Keep the preview's ignored env files, browser origins and accounts separate.
UI="$(mktemp -d "$ROOT/tmp/personal-ui.XXXXXXXX")"
"$ROOT/.venv/bin/python" - "$STUDIO" "$UI" <<'PY'
import pathlib,sys,shutil
src, dst = map(pathlib.Path, sys.argv[1:])
shutil.copytree(src,dst,dirs_exist_ok=True,ignore=shutil.ignore_patterns("node_modules",".env*",".dev.vars*","dist",".wrangler",".next",".vinext",".sites-runtime","*.tsbuildinfo"))
(dst/"node_modules").symlink_to(src/"node_modules",target_is_directory=True)
PY
cat > "$UI/.env.local" <<'VARS'
KNOWLEDGEOS_API_BASE_URL=http://127.0.0.1:8887
KNOWLEDGEOS_ASSISTANT_BASE_URL=http://127.0.0.1:8890
KNOWLEDGEOS_MCP_BASE_URL=http://127.0.0.1:8891
VARS
PIDS=""
cleanup() {
  trap - EXIT INT TERM HUP
  for pid in $PIDS; do kill "$pid" 2>/dev/null || true; done
  wait || true
  "$ROOT/.venv/bin/python" -c 'import shutil,sys;shutil.rmtree(sys.argv[1])' "$UI"
  snapshot after || { echo "自动备份失败，请检查 $HOME_DIR/logs/backup.log"; exit 1; }
  echo "已停止并备份到 $HOME_DIR/backups"
}
trap cleanup EXIT
trap 'exit 0' INT TERM HUP
"$KOS" --root "$DATA" personal-serve --port 8887 > "$HOME_DIR/logs/api.log" 2>&1 &
PIDS="$!"
export KNOWLEDGEOS_API_BASE_URL=http://127.0.0.1:8887
export KNOWLEDGEOS_MCP_BASE_URL=http://127.0.0.1:8891
"$ROOT/.venv/bin/knowledgeos-mcp" --port 8891 > "$HOME_DIR/logs/mcp.log" 2>&1 &
PIDS="$PIDS $!"
(
  export KNOWLEDGEOS_ASSISTANT_PROVIDER=demo
  set -a
  if [ -f "$HOME_DIR/assistant.env" ]; then . "$HOME_DIR/assistant.env"; fi
  set +a
  exec "$ROOT/.venv/bin/knowledgeos-assistant" --port 8890
) > "$HOME_DIR/logs/assistant.log" 2>&1 &
PIDS="$PIDS $!"
(cd "$UI" && exec node node_modules/vinext/dist/cli.js dev --port 5273 --hostname 127.0.0.1) > "$HOME_DIR/logs/studio.log" 2>&1 &
FRONT=$!
PIDS="$PIDS $FRONT"
URL=http://127.0.0.1:5273
for _ in $(seq 1 100); do
  for pid in $PIDS; do kill -0 "$pid" 2>/dev/null || { echo "启动失败，见 $HOME_DIR/logs"; exit 1; }; done
  if curl -fsS --max-time 8 "$URL/api/knowledgeos/v1/auth/status" >/dev/null 2>&1 &&
     curl -fsS --max-time 3 http://127.0.0.1:8890/health >/dev/null 2>&1 &&
     curl -fsS --max-time 3 http://127.0.0.1:8891/health >/dev/null 2>&1; then
    echo "个人版 $URL · 首次创建本机所有者。按 Ctrl+C 停止并自动备份。"
    if [ "${KNOWLEDGEOS_OPEN_BROWSER:-yes}" = yes ] && command -v open >/dev/null; then open "$URL" || true; fi
    wait "$FRONT"; exit 0
  fi
  sleep 1
done
echo "等待超时，见 $HOME_DIR/logs"; exit 1
