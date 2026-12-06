#!/bin/bash
# isolated-lark-dev-slot.sh — 给 Dev 槽一个一次性 HOME，让包装好的 Dev 包和它拉起的 lark-cli 都看不到这台机器上已经登录的飞书身份。本机真实 ~/.lark-cli 属于机主，本脚本不登出、不改配置、也不对真实 HOME 执行 lark-cli。父单 N-CONNECTOR-POLISH-AUDIT-FU1-FU2-FU1 要的前置是「已安装但未登录」：按描述符把二进制装进隔离数据目录（缺二进制会被当成未安装），auth status 出现 not_configured 或 profile not found 之后才拉起槽。父单用法：bash scripts/acceptance/isolated-lark-dev-slot.sh 3 --background
#
# Usage: bash scripts/acceptance/isolated-lark-dev-slot.sh <slot 1-9> [--background]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$(dirname "$SCRIPT_DIR")")"

SLOT=""
BACKGROUND=0
for arg in "$@"; do
  case "$arg" in
    --background) BACKGROUND=1 ;;
    [1-9])
      if [ -n "$SLOT" ]; then
        echo "Usage: bash scripts/acceptance/isolated-lark-dev-slot.sh <slot 1-9> [--background]" >&2
        exit 1
      fi
      SLOT="$arg"
      ;;
    *)
      echo "Usage: bash scripts/acceptance/isolated-lark-dev-slot.sh <slot 1-9> [--background]" >&2
      exit 1
      ;;
  esac
done
if [ -z "$SLOT" ]; then
  echo "Usage: bash scripts/acceptance/isolated-lark-dev-slot.sh <slot 1-9> [--background]" >&2
  exit 1
fi

if [ "$SLOT" = "1" ]; then
  APP_NAME="Agent Neo Dev"
else
  APP_NAME="Agent Neo Dev ${SLOT}"
fi
if pgrep -f "/Applications/${APP_NAME}.app/Contents/MacOS/" >/dev/null; then
  echo "Error: slot ${SLOT} (${APP_NAME}) already running; quit it first" >&2
  exit 1
fi

ROOT="/tmp/neo-isolated-lark-${SLOT}-$(date +%Y%m%d-%H%M%S)"
mkdir "$ROOT"
HOME_DIR="${ROOT}/home"
mkdir "$HOME_DIR"
DATA_DIR="${HOME_DIR}/.code-agent-dev"
printf 'isolated home: %s\n' "$HOME_DIR"
printf 'cleanup: rm -rf "%s"\n' "$ROOT"

cd "$PROJECT_ROOT"
META="$(node --experimental-strip-types --input-type=module -e '
  import { feishuCliDescriptor as d } from "./src/shared/constants/cliConnectorDescriptors.ts";
  const profileArgs = d.profileArguments ?? [];
  if (profileArgs.length !== 2 || profileArgs[0] !== "--profile" || !profileArgs[1]) {
    console.error("feishu profileArguments are not --profile <name>");
    process.exit(1);
  }
  const payload = {
    version: d.version,
    npmPackage: d.npmPackage,
    installDirectory: d.installDirectory,
    packageRel: d.packagePath.join("/"),
    binaryRel: d.binaryPath.join("/"),
    profile: profileArgs[1],
  };
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value !== "string" || value.length === 0 || /[\n\r\t]/.test(value)) {
      console.error("bad descriptor field " + key);
      process.exit(1);
    }
  }
  process.stdout.write(JSON.stringify(payload));
')"
field() {
  node -e 'process.stdout.write(JSON.parse(process.argv[1])[process.argv[2]])' "$META" "$1"
}
VERSION="$(field version)"
NPM_PACKAGE="$(field npmPackage)"
INSTALL_DIRECTORY="$(field installDirectory)"
PACKAGE_REL="$(field packageRel)"
BINARY_REL="$(field binaryRel)"
PROFILE="$(field profile)"
PREFIX="${DATA_DIR}/${INSTALL_DIRECTORY}"
printf 'descriptor version: %s\n' "$VERSION"
printf 'npm install --prefix %s %s@%s\n' "$PREFIX" "$NPM_PACKAGE" "$VERSION"
# 在隔离目录里装，避免 npm 从仓库 package.json 往上走到本机工程锁文件。
(
  cd "$HOME_DIR"
  npm install --prefix "$PREFIX" "${NPM_PACKAGE}@${VERSION}"
)

BINARY="${PREFIX}/node_modules/${PACKAGE_REL}/${BINARY_REL}"
if [ ! -x "$BINARY" ]; then
  echo "Error: installed binary is missing: ${BINARY}" >&2
  exit 1
fi
printf 'binary: %s\n' "$BINARY"
printf 'HOME=%s %s auth status --json --profile %s\n' "$HOME_DIR" "$BINARY" "$PROFILE"
set +e
STATUS_OUT="$(HOME="$HOME_DIR" "$BINARY" auth status --json --profile "$PROFILE" 2>&1)"
STATUS_CODE=$?
set -e
printf '%s\n' "$STATUS_OUT"
printf 'exit code: %s\n' "$STATUS_CODE"
if printf '%s\n' "$STATUS_OUT" | grep -E -q '"available"[[:space:]]*:[[:space:]]*true'; then
  echo "Error: isolated auth status reports a logged-in user; refusing to launch" >&2
  exit 1
fi
if ! printf '%s\n' "$STATUS_OUT" | grep -E -i -q 'not_configured|profile[[:space:]].+not found|not configured'; then
  echo "Error: isolated auth status did not report not_configured or a missing profile" >&2
  exit 1
fi
if [ "$STATUS_CODE" -eq 0 ]; then
  echo "Error: auth status exited 0; refusing to launch" >&2
  exit 1
fi

LAUNCH=(bash "${SCRIPT_DIR}/../run-dev-slot.sh" "$SLOT" --open-only "--isolated-home=${HOME_DIR}")
if [ "$BACKGROUND" = "1" ]; then
  LAUNCH+=(--background)
fi
"${LAUNCH[@]}"

PORT=$((8180 + SLOT))
BUNDLE=""
ATTEMPT=0
while [ "$ATTEMPT" -lt 120 ]; do
  BUNDLE="$(curl -s "http://127.0.0.1:${PORT}/" | grep -oE 'assets/index-[^"]*\.js' | head -n 1 || true)"
  if [ -n "$BUNDLE" ]; then
    break
  fi
  ATTEMPT=$((ATTEMPT + 1))
  sleep 1
done
printf 'port check: curl -s http://127.0.0.1:%s/ | grep -oE %s\n' "$PORT" 'assets/index-[^"]*\.js'
printf '%s\n' "$BUNDLE"
if [ -z "$BUNDLE" ]; then
  echo "Error: slot ${SLOT} did not serve a renderer bundle on port ${PORT}" >&2
  exit 1
fi

PIDS="$(pgrep -f "/Applications/${APP_NAME}.app/Contents/MacOS/" || true)"
if [ -z "$PIDS" ]; then
  echo "Error: slot ${SLOT} process not found after launch" >&2
  exit 1
fi
FILTERED=""
for pid in $PIDS; do
  LINE="$(ps eww -p "$pid" | grep -oE '(HOME|CODE_AGENT_DATA_DIR)=[^ ]+' || true)"
  if [ -n "$LINE" ]; then
    FILTERED="${FILTERED}${LINE}"$'\n'
  fi
done
printf 'filtered process env:\n%s' "$FILTERED"
case "$FILTERED" in
  *"HOME=${HOME_DIR}"*) ;;
  *) echo "Error: filtered env missing isolated HOME" >&2; exit 1 ;;
esac
case "$FILTERED" in
  *"CODE_AGENT_DATA_DIR=${DATA_DIR}"*) ;;
  *) echo "Error: filtered env missing isolated CODE_AGENT_DATA_DIR" >&2; exit 1 ;;
esac
printf 'cleanup: rm -rf "%s"\n' "$ROOT"
