#!/usr/bin/env bash
# ============================================================================
# 重签名 cua-driver (trycua, MIT) → staged "Agent Neo Computer Use.app"
# ============================================================================
# 上游: https://github.com/trycua/cua (libs/cua-driver, MIT)
# 用途: Neo 的 computer-use 新底座（AX 树优先 + 后台不抢焦点），stdio MCP 接入。
# 触发时机: 首次 clone 后、需要升级 CUA_DRIVER_VERSION 时（同 fetch-rtk.sh）。
#
# 为什么要重签名（见 docs/proposals/computer-use-cua-migration.md §12）:
#   macOS TCC 权限按【实际发起请求的 bundle】归属。官方 cua-driver 跑在
#   com.trycua.driver，授权弹窗写 "CuaDriver"；机器上还可能有 Yansu 内置的
#   com.yansu.cuadriver，open -a 会歧义命中、弹错品牌。重签成自有 bundle id
#   com.agentneo.computeruse + 名字 "Agent Neo Computer Use"，授权条目/弹窗即显示
#   Agent Neo Computer Use，并消除多 CuaDriver 冲突。
#   身份按渠道派生（NEO_CHANNEL=dev 走 .dev 后缀，见 scripts/lib/cua-channel.sh）：
#   生产包与 dev 包共用一个 bundle id 时 TCC 会把两者记成同一客户端，授权了仍重弹。
#
# 设计原则（对齐 fetch-rtk.sh）:
#   - 不 commit .app 进 git（产物在 .tauri-resources.noindex/，由 .gitignore 排除）
#   - 版本锁定：源 app 必须等于 CUA_DRIVER_VERSION，否则报错
#   - 增量：已重签且版本一致则跳过
#   - 重签用自有 Developer ID + hardened runtime，沿用源 app 的 entitlements
#   - 源优先级：CUA_DRIVER_SOURCE_APP 显式指定 > 官方锁定 release > 本机安装
# ============================================================================

set -euo pipefail

# 重签身份：默认本机 Developer ID；CI 用 CUA_SIGN_IDENTITY 覆盖为 secret 注入的证书。
# 仅在 NEO_CHANNEL=dev 且显式传入 CUA_SIGN_IDENTITY="-" 时走免证书 ad-hoc 签名（不放宽正式发版校验）。
CUA_SIGN_IDENTITY="${CUA_SIGN_IDENTITY:-Developer ID Application: jay lem (D7CVTJ72NV)}"
CUA_ADHOC_DEV=0
if [[ "$CUA_SIGN_IDENTITY" == "-" && "${NEO_CHANNEL:-}" == "dev" ]]; then
  CUA_ADHOC_DEV=1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
# 自有身份（弹窗/深链/图标都认这个 bundle id）。按 NEO_CHANNEL 派生，缺省=生产。
# shellcheck source=lib/cua-channel.sh
source "$SCRIPT_DIR/lib/cua-channel.sh"
STAGING_ROOT="$ROOT_DIR/.tauri-resources.noindex"
DEST_PARENT="$STAGING_ROOT/scripts"
DEST_APP="$DEST_PARENT/$CUA_APP_NAME.app"
DEST_BIN="$DEST_APP/Contents/MacOS/cua-driver"
MCP_LAUNCHER_SOURCE="$SCRIPT_DIR/lib/agent-neo-computer-use-mcp.sh"
DEST_MCP_LAUNCHER="$DEST_APP/Contents/Resources/agent-neo-computer-use-mcp.sh"

# 平台感知：macOS 走 universal .tar.gz + 重签 .app；Windows（Git Bash / FETCH_PLATFORM_OVERRIDE=windows）
# 走官方 windows-<arch>.zip + SHA256 锁定校验，解出 cua-driver.exe 与 cua-driver-uia.exe。
UNAME_S="$(uname -s)"
PLATFORM="${FETCH_PLATFORM_OVERRIDE:-}"
if [[ -z "$PLATFORM" ]]; then
  case "$UNAME_S" in
    Darwin) PLATFORM="darwin" ;;
    MINGW*|MSYS*|CYGWIN*) PLATFORM="windows" ;;
    *)
      echo "❌ fetch-cua-driver 仅支持 macOS 与 Windows（Git Bash），当前=${UNAME_S}；交叉验证可设 FETCH_PLATFORM_OVERRIDE=windows" >&2
      exit 1
      ;;
  esac
fi

# ── 上游锁定产物（tag: cua-driver-rs-v0.92.2，校验自同 release 的 checksums.txt & SHA256SUMS）──
# macOS 同一 release 有多个 darwin 归档：必须取带 CuaDriver.app 的 universal 完整包，不能取裸二进制包。
CUA_UPSTREAM_TAG="cua-driver-rs-v${CUA_DRIVER_VERSION}"
CUA_UPSTREAM_ARCHIVE="cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal.tar.gz"
CUA_UPSTREAM_URL="https://github.com/trycua/cua/releases/download/${CUA_UPSTREAM_TAG}/${CUA_UPSTREAM_ARCHIVE}"
CUA_UPSTREAM_SHA256="15108b26dd2e3477f742e0b5b4225999afe3013a010e8206509a508bf6ecb31e"

# Windows 锁定产物（checksums.txt & SHA256SUMS 双源核验）
CUA_UPSTREAM_WIN_X64_ARCHIVE="cua-driver-rs-${CUA_DRIVER_VERSION}-windows-x86_64.zip"
CUA_UPSTREAM_WIN_X64_SHA256="044801e6c066b6f5fa5b48bcb8440497633400d2c050d7799af02c326f13e0c2"
CUA_UPSTREAM_WIN_ARM64_ARCHIVE="cua-driver-rs-${CUA_DRIVER_VERSION}-windows-arm64.zip"
CUA_UPSTREAM_WIN_ARM64_SHA256="f35c39da49892e9142d0498367db969509fc7c328381ca0b14b2f0c45cc1337e"
TMP_ROOT=""

cleanup_tmp() {
  if [[ -n "$TMP_ROOT" && -d "$TMP_ROOT" ]]; then
    rm -rf "$TMP_ROOT"
  fi
}
trap cleanup_tmp EXIT

# sha256 工具可移植化：macOS 有 shasum，GH windows runner 的 Git Bash 只有 coreutils sha256sum。
sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    echo "❌ 找不到 shasum / sha256sum" >&2
    exit 1
  fi
}

# Git Bash 默认无 unzip 时退回系统 bsdtar（Server 2019+ 自带，避免 GNU tar 把 C: 当远程主机）。
extract_zip() {
  local zip_path="$1" dest_dir="$2"
  if command -v unzip >/dev/null 2>&1; then
    unzip -oq "$zip_path" -d "$dest_dir"
  elif [[ -x "/c/Windows/System32/tar.exe" ]]; then
    "/c/Windows/System32/tar.exe" -xf "$(cygpath -w "$zip_path")" -C "$(cygpath -w "$dest_dir")"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$zip_path" "$dest_dir"
  else
    echo "❌ 找不到 unzip / 系统 tar.exe / python3，无法解压 zip" >&2
    exit 1
  fi
}

prepare_destination_root() {
  mkdir -p "$DEST_PARENT"
  touch "$STAGING_ROOT/.metadata_never_index" 2>/dev/null || true
}

fetch_windows_cua_driver() {
  local raw_arch="${CUA_ARCH_OVERRIDE:-$(uname -m)}"
  local win_arch win_archive win_sha
  case "$raw_arch" in
    x86_64|x64|AMD64)
      win_arch="x86_64"
      win_archive="$CUA_UPSTREAM_WIN_X64_ARCHIVE"
      win_sha="$CUA_UPSTREAM_WIN_X64_SHA256"
      ;;
    arm64|aarch64|ARM64)
      win_arch="arm64"
      win_archive="$CUA_UPSTREAM_WIN_ARM64_ARCHIVE"
      win_sha="$CUA_UPSTREAM_WIN_ARM64_SHA256"
      ;;
    *)
      echo "❌ 不支持的 Windows arch=${raw_arch}（仅 x86_64 / arm64）" >&2
      exit 1
      ;;
  esac

  local dest_win_dir="$DEST_PARENT/$CUA_WIN_STAGED_DIR_NAME"
  local dest_win_bin="$dest_win_dir/$CUA_WIN_BIN_NAME"
  local dest_win_uia="$dest_win_dir/$CUA_WIN_UIA_BIN_NAME"
  local version_stamp="$dest_win_dir/.version"

  if [[ "${CUA_FORCE_FETCH:-0}" != "1" && -f "$dest_win_bin" && -f "$dest_win_uia" && -f "$version_stamp" ]]; then
    local existing_ver
    existing_ver="$(tr -d '\r\n' < "$version_stamp" 2>/dev/null || true)"
    if [[ "$existing_ver" == "$CUA_DRIVER_VERSION" ]]; then
      echo "✓ Windows cua-driver ($CUA_DRIVER_VERSION, $win_arch) 已就绪（跳过下载）: $dest_win_dir"
      exit 0
    fi
    echo "→ 检测到旧版本 Windows cua-driver (${existing_ver})，升级到 ${CUA_DRIVER_VERSION}"
  fi

  local win_url="https://github.com/trycua/cua/releases/download/${CUA_UPSTREAM_TAG}/${win_archive}"
  prepare_destination_root
  TMP_ROOT="$(mktemp -d)"
  local tmp_zip="$TMP_ROOT/$win_archive"
  echo "→ 下载上游锁定 Windows 产物: $win_url"
  curl -fL --retry 3 -o "$tmp_zip" "$win_url"

  local actual_sha
  actual_sha="$(sha256_of "$tmp_zip")"
  if [[ "$actual_sha" != "$win_sha" ]]; then
    echo "❌ Windows zip sha256 不匹配 (arch=${win_arch}): 实际=${actual_sha} 期望=${win_sha}（供应链锁定，拒绝使用）" >&2
    exit 1
  fi
  echo "✓ Windows zip sha256 验证通过 ($win_arch)"

  extract_zip "$tmp_zip" "$TMP_ROOT/extracted"
  local extracted_dir="$TMP_ROOT/extracted/cua-driver-rs-${CUA_DRIVER_VERSION}-windows-${win_arch}"
  if [[ ! -f "$extracted_dir/$CUA_WIN_BIN_NAME" ]]; then
    echo "❌ 上游 Windows 归档缺少预期主程序: $extracted_dir/$CUA_WIN_BIN_NAME" >&2
    exit 1
  fi
  if [[ ! -f "$extracted_dir/$CUA_WIN_UIA_BIN_NAME" ]]; then
    echo "❌ 上游 Windows 归档缺少预期 UIA helper: $extracted_dir/$CUA_WIN_UIA_BIN_NAME" >&2
    exit 1
  fi

  # 原生 Windows 环境再校验二进制自身 --version，交叉拉取仅核对 zip SHA256 与文件齐全。
  if [[ "$UNAME_S" == MINGW* || "$UNAME_S" == MSYS* || "$UNAME_S" == CYGWIN* ]]; then
    local bin_ver
    bin_ver="$("$extracted_dir/$CUA_WIN_BIN_NAME" --version 2>/dev/null | awk '{print $2}' | tr -d '\r\n')" || bin_ver=""
    if [[ "$bin_ver" != "$CUA_DRIVER_VERSION" ]]; then
      echo "❌ Windows cua-driver.exe 版本=${bin_ver}，期望=${CUA_DRIVER_VERSION}（供应链锁定）" >&2
      exit 1
    fi
  fi

  rm -rf "$dest_win_dir"
  mkdir -p "$dest_win_dir"
  cp "$extracted_dir/$CUA_WIN_BIN_NAME" "$dest_win_bin"
  cp "$extracted_dir/$CUA_WIN_UIA_BIN_NAME" "$dest_win_uia"
  for extra in cua_driver_sdk.dll LICENSE THIRD_PARTY_NOTICES.md; do
    if [[ -f "$extracted_dir/$extra" ]]; then
      cp "$extracted_dir/$extra" "$dest_win_dir/$extra"
    fi
  done
  printf '%s\n' "$CUA_DRIVER_VERSION" > "$version_stamp"
  echo "✓ Windows cua-driver $CUA_DRIVER_VERSION ($win_arch) 就绪 → $dest_win_dir"
  exit 0
}

if [[ "$PLATFORM" == "windows" ]]; then
  fetch_windows_cua_driver
fi

# 收尾步骤：主产物（重签好的 .app）此时已产出并通过校验，所以这里失败**不该致命**——
# 但也不该无声。原写法 `>/dev/null 2>&1 || true` 两样都吞了：既看不到失败，也看不到原因，
# 下一次构建再因为 staging 没登记而报个不相干的错，排查要从头来过。
# 现在：仍然非致命，但把 stage 脚本的完整输出透出来。
cleanup_legacy_script_app() {
  local stage_log
  if ! stage_log="$(bash "$SCRIPT_DIR/stage-cua-driver-resource.sh" 2>&1)"; then
    echo "⚠️ 旧 scripts/*.app 清理/登记未完成（不影响本次重签产物，但下次构建可能受影响）：" >&2
    printf '%s\n' "$stage_log" | sed 's/^/    /' >&2
  fi
}

# Apple 的 trusted timestamp 服务会间歇返回 errSecTimestampMissing。签名不能降级成
# 无时间戳，因此只做有界重试；三次仍失败就 fail closed 交给 CI/操作者重跑。
codesign_with_timestamp_retry() {
  if [[ "$CUA_ADHOC_DEV" == "1" ]]; then
    codesign --force --options runtime \
      --entitlements "$ENTITLEMENTS" --sign - "$1"
    return $?
  fi
  local attempt
  for attempt in 1 2 3; do
    if codesign --force --timestamp --options runtime \
      --entitlements "$ENTITLEMENTS" --sign "$CUA_SIGN_IDENTITY" "$1"; then
      return 0
    fi
    if [[ "$attempt" -lt 3 ]]; then
      echo "⚠️ Apple timestamp 签名失败（${attempt}/3），5 秒后重试" >&2
      sleep 5
    fi
  done
  return 1
}

SOURCE_APP="${CUA_DRIVER_SOURCE_APP:-}"
FETCHED_UPSTREAM=0
if [[ "${CUA_FETCH_UPSTREAM:-${CUA_FETCH_PREBUILT:-}}" == "1" ]]; then
  prepare_destination_root
  TMP_ROOT="$(mktemp -d)"
  TMP_TAR="$TMP_ROOT/$CUA_UPSTREAM_ARCHIVE"
  echo "→ 下载上游锁定产物: $CUA_UPSTREAM_URL"
  curl -fL --retry 3 -o "$TMP_TAR" "$CUA_UPSTREAM_URL"
  ACTUAL_SHA="$(sha256_of "$TMP_TAR")"
  if [[ "$ACTUAL_SHA" != "$CUA_UPSTREAM_SHA256" ]]; then
    echo "❌ sha256 不匹配: 实际=${ACTUAL_SHA} 期望=${CUA_UPSTREAM_SHA256}（供应链锁定，拒绝使用）" >&2
    exit 1
  fi
  tar -xzf "$TMP_TAR" -C "$TMP_ROOT"
  SOURCE_APP="$TMP_ROOT/cua-driver-rs-${CUA_DRIVER_VERSION}-darwin-universal/CuaDriver.app"
  if [[ ! -d "$SOURCE_APP" ]]; then
    echo "❌ 上游归档缺少预期 CuaDriver.app: $SOURCE_APP" >&2
    exit 1
  fi
  FETCHED_UPSTREAM=1
fi

# ── 定位源 app ──────────────────────────────────────────────
SOURCE_APP="${SOURCE_APP:-/Applications/CuaDriver.app}"
if [[ ! -d "$SOURCE_APP" ]]; then
  echo "❌ 找不到源 cua-driver: $SOURCE_APP" >&2
  echo "   先装官方驱动: irm/curl https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.sh | sh" >&2
  echo "   或用 CUA_DRIVER_SOURCE_APP 指向已下载的 CuaDriver.app" >&2
  exit 1
fi

SOURCE_BIN="$SOURCE_APP/Contents/MacOS/cua-driver"
SRC_VERSION="$("$SOURCE_BIN" --version 2>/dev/null | awk '{print $2}')" || SRC_VERSION=""
if [[ "$SRC_VERSION" != "$CUA_DRIVER_VERSION" ]]; then
  echo "❌ 源 cua-driver 版本=${SRC_VERSION}，期望=${CUA_DRIVER_VERSION}（供应链锁定）" >&2
  echo "   升级官方驱动或调整 CUA_DRIVER_VERSION 后重试" >&2
  exit 1
fi

# ── 增量检查：已重签 + 自有 bundle id + 签名有效则跳过 ──
# 版本从 Info.plist 读取，避免旧版本签名有效时被错误复用。
if [[ "$FETCHED_UPSTREAM" != "1" && -d "$DEST_APP" ]]; then
  EXIST_ID="$(codesign -dv "$DEST_APP" 2>&1 | awk -F= '/^Identifier=/{print $2}')" || EXIST_ID=""
  EXIST_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DEST_APP/Contents/Info.plist" 2>/dev/null)" || EXIST_VERSION=""
  if [[ "$EXIST_ID" == "$CUA_BUNDLE_ID" && "$EXIST_VERSION" == "$CUA_DRIVER_VERSION" ]] \
    && [[ -x "$DEST_MCP_LAUNCHER" ]] \
    && cmp -s "$MCP_LAUNCHER_SOURCE" "$DEST_MCP_LAUNCHER" \
    && codesign --verify --strict "$DEST_APP" 2>/dev/null; then
    echo "✓ $CUA_APP_NAME.app ($CUA_DRIVER_VERSION, $CUA_BUNDLE_ID) 已就绪且签名有效（跳过）"
    exit 0
  fi
  echo "→ 检测到旧/无效产物（version=${EXIST_VERSION}, id=${EXIST_ID}），重建"
fi

# ── 校验签名身份存在 ────────────────────────────────────────
if [[ "$CUA_ADHOC_DEV" == "1" ]]; then
  echo "→ Dev ad-hoc 免证书模式（NEO_CHANNEL=dev, CUA_SIGN_IDENTITY=-），跳过钥匙串查找"
elif ! security find-identity -v -p codesigning | grep -qF "$CUA_SIGN_IDENTITY"; then
  echo "❌ 钥匙串里找不到签名身份: $CUA_SIGN_IDENTITY" >&2
  echo "   可用身份:" >&2
  security find-identity -v -p codesigning >&2
  exit 1
fi

echo "→ 源: $SOURCE_APP (v$SRC_VERSION)"
echo "→ 目标: $DEST_APP (id=$CUA_BUNDLE_ID, sign=$CUA_SIGN_IDENTITY)"

# ── 复制 + 改身份 ───────────────────────────────────────────
prepare_destination_root
rm -rf "$DEST_APP"
cp -R "$SOURCE_APP" "$DEST_APP"
# 清掉源签名残留（必须，否则 codesign 拒绝覆盖）
rm -rf "$DEST_APP/Contents/_CodeSignature" "$DEST_APP/Contents/CodeResources"

PLIST="$DEST_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $CUA_BUNDLE_ID" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $CUA_APP_NAME" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleName string $CUA_APP_NAME" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $CUA_APP_NAME" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $CUA_APP_NAME" "$PLIST"

# MCP stdio 不能直接执行二进制：上游默认的 `mcp` 会用
# `open -a CuaDriver` 重启上游 daemon，TCC 因而仍归属 com.trycua.driver。
# launcher 随 app 一起签名，通过具体 bundle URL 拉起 Neo 专用 daemon。
if [[ ! -f "$MCP_LAUNCHER_SOURCE" ]]; then
  echo "❌ 找不到 TCC launcher: $MCP_LAUNCHER_SOURCE" >&2
  exit 1
fi
mkdir -p "$DEST_APP/Contents/Resources"
install -m 0755 "$MCP_LAUNCHER_SOURCE" "$DEST_MCP_LAUNCHER"

# LaunchServices 启动的 daemon 不依赖父 shell 环境；把禁遥测/禁更新写进
# 已签名 bundle 的启动环境，避免 stdio 配置与真实 responsible process 漂移。
/usr/libexec/PlistBuddy -c "Delete :LSEnvironment" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :LSEnvironment dict" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :LSEnvironment:CUA_DRIVER_RS_TELEMETRY_ENABLED string false" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :LSEnvironment:CUA_DRIVER_RS_UPDATE_CHECK string 0" "$PLIST"

# ── entitlements：必须带 disable-library-validation ──
# cua-driver 用自有 Developer ID 重签后 team id 变了，hardened runtime 默认的
# Library Validation 会在运行时 SIGKILL（实测 exit 137）。专用 entitlements 关掉 LV。
ENTITLEMENTS="$SCRIPT_DIR/cua-driver.entitlements"
if [[ ! -f "$ENTITLEMENTS" ]]; then
  echo "❌ 找不到 entitlements: ${ENTITLEMENTS}（应与本脚本同目录，随仓库提交）" >&2
  exit 1
fi

# 先签内部二进制，再签 .app（避免 --deep 的已知坑），统一 hardened runtime + timestamp
#
# 不要按名字只签 cua-driver：0.14.2 起 CuaDriver.app 的 MacOS/ 下多了 cua-cursor-theme，
# 0.92.2 起 Contents/Helpers/ 下又多了 cua-launch-helper。
# 旧写法把嵌套可执行文件漏在上游签名（team YCK386LBJ7）里，于是 .app 内嵌了另一个 team 的二进制。
# 本地 `codesign --verify --strict` 仍会通过（nested component 沿用自身签名是合法的），
# 但正式发版的 Developer ID 签名 + 公证会拒——**这个坑只在发版那一刻炸，本地门抓不到**。
# 改为枚举 MacOS/ 与 Helpers/ 下全部可执行文件，上游以后再加二进制也不会再漏。
NESTED_BIN_DIRS=("$DEST_APP/Contents/MacOS")
if [[ -d "$DEST_APP/Contents/Helpers" ]]; then
  NESTED_BIN_DIRS+=("$DEST_APP/Contents/Helpers")
fi
while IFS= read -r -d '' nested_bin; do
  codesign_with_timestamp_retry "$nested_bin"
done < <(find "${NESTED_BIN_DIRS[@]}" -type f -perm +111 -print0)
codesign_with_timestamp_retry "$DEST_APP"

# ── 验证 ────────────────────────────────────────────────────
codesign --verify --strict --verbose=2 "$DEST_APP"

# 门：.app 内不得残留其他 team 签名的可执行文件。
# `--verify --strict` 对此是盲的（它接受 nested component 的自有签名），公证不是。
# 期望值取自刚签好的 .app 自身，不另立常量，避免两处 team id 走偏。
APP_TEAM="$(codesign -dv "$DEST_APP" 2>&1 | awk -F= '/^TeamIdentifier=/{print $2}')"
if [[ "$CUA_ADHOC_DEV" == "1" ]]; then
  APP_TEAM="${APP_TEAM:-not set}"
  if [[ "$APP_TEAM" != "not set" ]]; then
    echo "❌ Dev ad-hoc 模式下期望 .app TeamIdentifier=not set，实际=${APP_TEAM}" >&2
    exit 1
  fi
elif [[ -z "$APP_TEAM" ]]; then
  echo "❌ 读不到 ${DEST_APP} 的 TeamIdentifier，无法校验嵌套二进制签名一致性" >&2
  exit 1
fi
while IFS= read -r -d '' nested_bin; do
  nested_team="$(codesign -dv "$nested_bin" 2>&1 | awk -F= '/^TeamIdentifier=/{print $2}')"
  if [[ "$CUA_ADHOC_DEV" == "1" ]]; then
    nested_team="${nested_team:-not set}"
  fi
  if [[ "$nested_team" != "$APP_TEAM" ]]; then
    echo "❌ 嵌套可执行文件签名 team 不一致：${nested_bin}" >&2
    echo "   实际=${nested_team:-<无签名>}，期望=${APP_TEAM}（与 .app 一致）" >&2
    echo "   这会让正式发版公证被拒；请确认该文件已进入上面的重签循环。" >&2
    exit 1
  fi
done < <(find "${NESTED_BIN_DIRS[@]}" -type f -perm +111 -print0)

NEW_ID="$(codesign -dv "$DEST_APP" 2>&1 | awk -F= '/^Identifier=/{print $2}')"
if [[ "$NEW_ID" != "$CUA_BUNDLE_ID" ]]; then
  echo "❌ 重签后 bundle id=${NEW_ID}，期望 ${CUA_BUNDLE_ID}" >&2
  exit 1
fi
if [[ ! -x "$DEST_MCP_LAUNCHER" ]] || ! cmp -s "$MCP_LAUNCHER_SOURCE" "$DEST_MCP_LAUNCHER"; then
  echo "❌ TCC launcher 未正确写入签名 helper" >&2
  exit 1
fi
echo "✓ $CUA_APP_NAME.app ($CUA_DRIVER_VERSION) 重签完成 → bundle id $NEW_ID"
echo "  二进制: $DEST_BIN"
echo "  注：本地 dogfood 无需公证；正式发版由 release.yml 在 CI 用 secret 证书签名+公证。"
cleanup_legacy_script_app
