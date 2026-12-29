#!/bin/bash
# ============================================================================
# run-dev-slot.sh — 构建 + 安装 + 启动 Dev 测试包的唯一入口
# ============================================================================
# 为什么存在：禁止直接 exec *.app/Contents/MacOS/code-agent-tauri。从 agent
# 沙箱（Codex desktop seatbelt 等）直接拉起 GUI 二进制必崩——拿不到
# WindowServer，AppKit 在 _RegisterApplication 里 abort，弹系统崩溃报告
# （2026-09-25 实录连崩三次）。GUI app 只能经 LaunchServices 以 open 启动，
# 目标必须是 /Applications 里装好签好的槽。
#
# 用法：
#   bash scripts/run-dev-slot.sh [N]             # NEO_SLOT=N（缺省 1）构建+安装+启动
#   bash scripts/run-dev-slot.sh [N] --open-only # 不构建，只拉起已装的槽 N
#   bash scripts/run-dev-slot.sh [N] --background # 启动时尽量不抢前台
#   bash scripts/run-dev-slot.sh [N] --dry-run    # 只打印将执行的启动命令
#   bash scripts/run-dev-slot.sh [N] --fresh-user # 使用独立的新用户目录与登录身份，退出后手动清理
#   bash scripts/run-dev-slot.sh [N] --isolated-home=<dir> # 槽进程 HOME=<dir>，数据目录 <dir>/.code-agent-dev；目录在真实 ~/.code-agent* 内则拒绝
#   NEO_SLOT_BACKGROUND=1 bash scripts/run-dev-slot.sh [N] # 等价于 --background
#
# Verification limits under --background (expected, not measured):
#   - system-level screenshots of the window
#   - global hotkeys
#   - inputs needing real focus
#
# Known focus-stealing actions under --background (expected, not measured):
#   - renderer-side external links (Tauri opener)
#   - the update-URL command
#   - system permission prompts
#   - OAuth browser windows started from the renderer
#
# 注意：agent 沙箱可能连 `open` 都拦（要和 launchd 通信）。open 失败时把脚本
# 末尾打出的那条命令交回用户终端执行，别在沙箱里重试。
# ============================================================================
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
SLOT_META="$PROJECT_ROOT/src-tauri/.dev-slot.json"

SLOT="1"
OPEN_ONLY=0
BACKGROUND=0
DRY_RUN=0
FRESH_USER=0
ISOLATED_HOME=""
ISOLATED_REQUESTED=0
for arg in "$@"; do
  case "$arg" in
    --open-only) OPEN_ONLY=1 ;;
    --background) BACKGROUND=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --fresh-user) FRESH_USER=1 ;;
    --isolated-home=*)
      ISOLATED_REQUESTED=1
      ISOLATED_HOME="${arg#--isolated-home=}"
      ;;
    [1-9]) SLOT="$arg" ;;
    *) echo "Usage: bash scripts/run-dev-slot.sh [NEO_SLOT 1-9] [--open-only] [--background] [--dry-run] [--fresh-user] [--isolated-home=<dir>]" >&2; exit 1 ;;
  esac
done

if [ "${NEO_SLOT_BACKGROUND:-}" = "1" ]; then
  BACKGROUND=1
fi

if [ "$ISOLATED_REQUESTED" = "1" ] && [ -z "$ISOLATED_HOME" ]; then
  echo "Error: --isolated-home requires a directory" >&2
  exit 1
fi
if [ "$FRESH_USER" = "1" ] && [ "$ISOLATED_REQUESTED" = "1" ]; then
  echo "Error: --isolated-home cannot be combined with --fresh-user" >&2
  exit 1
fi

# --open-only 没有刚生成的 .dev-slot.json 可读（它反映的是上一次构建的槽），
# 这里按 src/shared/devSlot.ts 钉死的规则拼槽名：槽 1 无后缀，槽 N 是 " N"。
app_name_for_slot() {
  if [ "$1" = "1" ]; then
    printf 'Agent Neo Dev'
  else
    printf 'Agent Neo Dev %s' "$1"
  fi
}

# --fresh-user 与 --isolated-home 共用：槽已在跑就拒绝。第二次 open 只会把旧进程
# 拉到前台，环境变量加不进去。
if [ "$FRESH_USER" = "1" ] || [ "$ISOLATED_REQUESTED" = "1" ]; then
  APP_NAME="$(app_name_for_slot "$SLOT")"
  if pgrep -f "/Applications/$APP_NAME.app/Contents/MacOS/" >/dev/null; then
    echo "Error: slot $SLOT ($APP_NAME) already running; quit it first" >&2
    exit 1
  fi
fi

FRESH_DIR=""
if [ "$FRESH_USER" = "1" ]; then
  # Resolve existing ancestors too, so symlinks and ".." cannot bypass the guard.
  FRESH_ROOT="$(node -e '
    const fs = require("fs");
    const path = require("path");
    function resolveRoot(value) {
      const absolute = path.resolve(value);
      if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
      return path.join(resolveRoot(path.dirname(absolute)), path.basename(absolute));
    }
    const requested = process.env.NEO_FRESH_ROOT || "/tmp";
    const forbidden = path.join(path.resolve(process.env.HOME), ".code-agent");
    const root = resolveRoot(requested);
    if (path.resolve(requested).startsWith(forbidden) ||
        root.startsWith(resolveRoot(forbidden))) {
      console.error("Error: NEO_FRESH_ROOT must be outside the user data directory");
      process.exit(1);
    }
    process.stdout.write(path.resolve(requested));
  ')"
  FRESH_NAME="fresh-$(node -e 'process.stdout.write(require("crypto").randomBytes(12).toString("hex"))')"
  FRESH_DIR="$FRESH_ROOT/neo-fresh-slot${SLOT}-$(date +%Y%m%d-%H%M%S)"
fi

ISOLATED_DATA=""
if [ "$ISOLATED_REQUESTED" = "1" ]; then
  # 与 fresh-user 同一道用户数据目录闸：真实 ~/.code-agent*（含符号链接落点）拒绝。
  ISOLATED_HOME="$(ISOLATED_HOME="$ISOLATED_HOME" node -e '
    const fs = require("fs");
    const path = require("path");
    function resolveRoot(value) {
      const absolute = path.resolve(value);
      if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
      return path.join(resolveRoot(path.dirname(absolute)), path.basename(absolute));
    }
    const requested = process.env.ISOLATED_HOME || "";
    if (!requested.trim()) {
      console.error("Error: --isolated-home requires a directory");
      process.exit(1);
    }
    const forbidden = path.join(path.resolve(process.env.HOME), ".code-agent");
    const root = resolveRoot(requested);
    if (path.resolve(requested).startsWith(forbidden) ||
        root.startsWith(resolveRoot(forbidden))) {
      console.error("Error: --isolated-home must be outside the user data directory");
      process.exit(1);
    }
    process.stdout.write(path.resolve(requested));
  ')"
  ISOLATED_DATA="$ISOLATED_HOME/.code-agent-dev"
fi

if [ "$OPEN_ONLY" = "0" ] && [ "$DRY_RUN" = "0" ]; then
  cd "$PROJECT_ROOT"
  # tauri:build:dev = tauri:package:dev + tauri-install-dev.sh，装完会删掉
  # target/ 里的中间 .app 并向 LaunchServices 注册 /Applications 里的槽。
  NEO_SLOT="$SLOT" npm run tauri:build:dev

  # 槽名与端口从 gen-dev-slot-conf 写出的元数据读，不在 shell 里再实现一遍
  # 后缀规则（同 tauri-install-dev.sh 的理由：两处各算一遍换槽时会错开）。
  read_slot_field() {
    SLOT_META="$SLOT_META" SLOT_FIELD="$1" node -e '
      const fs = require("fs");
      const meta = JSON.parse(fs.readFileSync(process.env.SLOT_META, "utf8"));
      const value = meta[process.env.SLOT_FIELD];
      if (value === undefined || value === null || value === "") {
        console.error(`slot metadata has no ${process.env.SLOT_FIELD}`);
        process.exit(1);
      }
      process.stdout.write(String(value));
    '
  }
  APP_NAME="$(read_slot_field productName)"
  WEB_PORT="$(read_slot_field webPort)"
else
  APP_NAME="$(app_name_for_slot "$SLOT")"
  WEB_PORT=$((8180 + SLOT))
  if [ "$DRY_RUN" = "0" ] && [ ! -d "/Applications/$APP_NAME.app" ]; then
    echo "Error: /Applications/$APP_NAME.app 不存在（先不带 --open-only 跑一遍构建+安装）" >&2
    exit 1
  fi
fi

APP_PATH="/Applications/$APP_NAME.app"
LAUNCH=(open)
if [ -n "${NEO_DEV_FAULT:-}" ]; then
  LAUNCH+=(--env "NEO_DEV_FAULT=$NEO_DEV_FAULT")
fi
if [ "$FRESH_USER" = "1" ]; then
  LAUNCH+=(--env "CODE_AGENT_DATA_DIR=$FRESH_DIR")
  LAUNCH+=(--env "CODE_AGENT_FRESH_USER=$FRESH_NAME")
fi
if [ "$ISOLATED_REQUESTED" = "1" ]; then
  LAUNCH+=(--env "HOME=$ISOLATED_HOME")
  LAUNCH+=(--env "CODE_AGENT_DATA_DIR=$ISOLATED_DATA")
fi
if [ "$BACKGROUND" = "1" ]; then
  LAUNCH+=(--env NEO_VERIFY_NO_FOREGROUND=1 -g -j)
fi
LAUNCH+=("$APP_PATH")

print_launch_command() {
  local arg
  printf '%s' "${LAUNCH[0]}"
  for arg in "${LAUNCH[@]:1}"; do
    case "$arg" in
      HOME=*) printf ' HOME="%s"' "${arg#HOME=}" ;;
      CODE_AGENT_DATA_DIR=*) printf ' CODE_AGENT_DATA_DIR="%s"' "${arg#CODE_AGENT_DATA_DIR=}" ;;
      CODE_AGENT_FRESH_USER=*|NEO_VERIFY_NO_FOREGROUND=1) printf ' %s' "$arg" ;;
      -*) printf ' %s' "$arg" ;;
      *) printf ' "%s"' "$arg" ;;
    esac
  done
}

print_cleanup_command() {
  if [ "$FRESH_USER" = "1" ]; then
    printf '[run-dev-slot] cleanup: rm -rf "%s"\n' "$FRESH_DIR"
  fi
}

if [ "$DRY_RUN" = "1" ]; then
  printf '[run-dev-slot] would run: '
  print_launch_command
  printf '\n'
  print_cleanup_command
  exit 0
fi

if [ "$FRESH_USER" = "1" ]; then
  mkdir -p "$FRESH_ROOT"
  # No -p: a same-second collision must fail rather than reuse populated data.
  mkdir "$FRESH_DIR"
fi

echo "[run-dev-slot] 启动 $APP_PATH"
if ! "${LAUNCH[@]}"; then
  echo "[run-dev-slot] open 失败——如果你正在 agent 沙箱里，把这条命令交回用户终端执行：" >&2
  printf '  ' >&2
  print_launch_command >&2
  printf '\n' >&2
  exit 1
fi

# dogfood 要登录才走得到账号相关的路径：用本槽自己的测试号登录（已登录不动，没配号只提示）。
# 数据目录名同 src/shared/devSlot.ts devSlotDataDirName：槽 1 无后缀，槽 N 带 N。fresh/isolated 有自己的身份，不碰。
if [ "$FRESH_USER" = "0" ] && [ "$ISOLATED_REQUESTED" = "0" ]; then
  SLOT_DATA_DIR="$HOME/.code-agent-dev$([ "$SLOT" = "1" ] || printf '%s' "$SLOT")"
  echo "[run-dev-slot] 等槽 $SLOT 起来后自动登录测试号（最多等服务启动 2 分钟）…"
  node "$SCRIPT_DIR/lib/dev-slot-sign-in.mjs" "$SLOT" "$WEB_PORT" "$SLOT_DATA_DIR" ||
    echo "[run-dev-slot] 自动登录没成功，账号相关功能要手动登录后再验" >&2
fi

echo "[run-dev-slot] 已启动。判定跑在新包上："
echo "  curl -s http://127.0.0.1:${WEB_PORT}/ | grep -oE 'assets/index-[^\"]*\\.js'"
echo "  与 app 内 dist/renderer/index.html 引用一致才算。"

print_cleanup_command
