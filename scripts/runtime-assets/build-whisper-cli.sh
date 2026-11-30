#!/usr/bin/env bash
# ============================================================================
# 编译并签名 whisper-cli（whisper.cpp，MIT）→ 按需下载组件 whisper-cli 的暂存目录
# ============================================================================
# 上游: https://github.com/ggml-org/whisper.cpp —— 只发源码，没有签名的 macOS 程序。
# 用途: 没装 Homebrew whisper-cpp 的用户也能本机转写。暂存目录由
#       scripts/build-runtime-assets.mjs 的 whisper-cli 分组打包（sha256 写进 manifest），
#       Neo 经 prepareRuntimeAssetOnDemand('whisper-cli') 按需下载、校验后启用，
#       src/host/services/media/whisperBinary.ts 优先用这份固定版本。不进 .app。
# 暂存目录（WHISPER_CLI_STAGE_DIR，缺省 src-tauri/target/whisper-cli-stage，已 gitignore；
#   与 build-runtime-assets.mjs 的缺省值一致）:
#   bin/whisper-cli   当前机器架构；whisper/ggml 静态链接，只依赖系统库（下方 otool -L 自检）
#   LICENSE           whisper.cpp 的 MIT 许可证原文，随组件分发
# 签名: WHISPER_SIGN_IDENTITY 有值 → 该身份 + hardened runtime + 时间戳（CI 发版）；
#       未设 → ad-hoc（codesign -s -），只供本机开发验证。
# 克隆与编译在仓外临时目录进行，脚本结束即删除。
# ============================================================================

set -euo pipefail

# 供应链锁定：tag 与 commit 必须同时吻合，tag 被改指向就拒绝构建。
WHISPER_CPP_TAG="v1.9.6"
WHISPER_CPP_COMMIT="96ec4d9823e9d0211944172da35f9f29134af990"
WHISPER_CPP_REPO="https://github.com/ggml-org/whisper.cpp.git"
# 最低系统版本 13.3，与 whisper.cpp 自带的 macOS 构建（build-xcframework.sh 的 MACOS_MIN_OS_VERSION）一致：
# 按 11.0 编译实测 ggml 无保护地调用 cblas_sgemm（新版 Accelerate，13.3 起）和 Metal 的 12.0 接口，
# 再往下压只会编出在旧系统上启动即崩的程序。
WHISPER_MIN_MACOS="13.3"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
STAGE_DIR="${WHISPER_CLI_STAGE_DIR:-${ROOT_DIR}/src-tauri/target/whisper-cli-stage}"

fail() {
  echo "❌ $*" >&2
  exit 1
}

[[ "$(uname)" == "Darwin" ]] || fail "whisper-cli 组件只在 macOS 上构建"
for tool in git cmake codesign otool lipo strings; do
  command -v "${tool}" >/dev/null 2>&1 || fail "缺少构建工具: ${tool}"
done

ARCH="$(uname -m)"
CPU_ARGS=()
case "${ARCH}" in
  arm64)
    # Apple Silicon：Metal 加速，着色器内嵌进程序（不依赖旁挂文件）；
    # CPU 基线固定 apple-m1，M1 起都能跑，不随构建机芯片型号漂移。
    METAL="ON"
    BASELINE_FLAGS="-mcpu=apple-m1"
    ;;
  x86_64)
    # Intel：只用 CPU + Accelerate（ggml 的 Metal 后端面向 Apple Silicon）；
    # AVX2/FMA/F16C 基线（macOS 13 支持的 Intel Mac 都具备），不开 AVX-512，
    # 防止构建机的指令集被带进产物。
    METAL="OFF"
    BASELINE_FLAGS=""
    CPU_ARGS=(-DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_AVX512=OFF)
    ;;
  *)
    fail "不支持的构建机架构: ${ARCH}（只支持 arm64 / x86_64）"
    ;;
esac

# 规范成物理路径：macOS 的 TMPDIR 自带结尾斜杠，拼出的 // 路径与编译器看到的路径对不上，
# 下面的 -ffile-prefix-map 就不生效，临时目录会被写进产物。
WORK_DIR="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/whisper-cli-build.XXXXXX")" && pwd -P)"
cleanup() {
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT
SRC_DIR="${WORK_DIR}/whisper.cpp"
BUILD_DIR="${WORK_DIR}/build"

echo "→ 拉取 whisper.cpp ${WHISPER_CPP_TAG}"
git clone --quiet --depth 1 --branch "${WHISPER_CPP_TAG}" -c advice.detachedHead=false \
  "${WHISPER_CPP_REPO}" "${SRC_DIR}"
ACTUAL_COMMIT="$(git -C "${SRC_DIR}" rev-parse HEAD)"
if [[ "${ACTUAL_COMMIT}" != "${WHISPER_CPP_COMMIT}" ]]; then
  fail "whisper.cpp ${WHISPER_CPP_TAG} 指向 ${ACTUAL_COMMIT}，期望 ${WHISPER_CPP_COMMIT}（供应链锁定，拒绝构建）"
fi
[[ -f "${SRC_DIR}/LICENSE" ]] || fail "whisper.cpp 源码缺少 LICENSE"

# 源码/构建目录换成相对名，临时目录的绝对路径不进产物。
PREFIX_MAP="-ffile-prefix-map=${SRC_DIR}=whisper.cpp -ffile-prefix-map=${BUILD_DIR}=build"

echo "→ 配置（${ARCH}，静态链接，最低 macOS ${WHISPER_MIN_MACOS}）"
cmake -S "${SRC_DIR}" -B "${BUILD_DIR}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES="${ARCH}" \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="${WHISPER_MIN_MACOS}" \
  -DCMAKE_C_FLAGS="${BASELINE_FLAGS} ${PREFIX_MAP}" \
  -DCMAKE_CXX_FLAGS="${BASELINE_FLAGS} ${PREFIX_MAP}" \
  -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_IS_DEV=OFF \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF \
  -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_SDL2=OFF \
  -DWHISPER_CURL=OFF \
  -DWHISPER_COREML=OFF \
  -DWHISPER_OPENVINO=OFF \
  -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_CCACHE=OFF \
  -DGGML_ACCELERATE=ON \
  -DGGML_BLAS=ON \
  -DGGML_BLAS_VENDOR=Apple \
  -DGGML_METAL="${METAL}" \
  -DGGML_METAL_EMBED_LIBRARY="${METAL}" \
  ${CPU_ARGS[@]+"${CPU_ARGS[@]}"}

echo "→ 编译 whisper-cli"
cmake --build "${BUILD_DIR}" --config Release --target whisper-cli -j "$(sysctl -n hw.ncpu)"

BUILT_BIN="${BUILD_DIR}/bin/whisper-cli"
[[ -x "${BUILT_BIN}" ]] || fail "编译产物缺失: ${BUILT_BIN}"
BUILT_ARCHS="$(lipo -archs "${BUILT_BIN}")"
[[ "${BUILT_ARCHS}" == "${ARCH}" ]] || fail "产物架构是 ${BUILT_ARCHS}，期望 ${ARCH}"

# 静态链接自检：动态依赖只允许系统库（/usr/lib、/System/Library）。
NON_SYSTEM_LIBS="$(otool -L "${BUILT_BIN}" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/usr/lib/|/System/Library/)' || true)"
if [[ -n "${NON_SYSTEM_LIBS}" ]]; then
  fail "whisper-cli 依赖了非系统动态库（必须静态链接）: ${NON_SYSTEM_LIBS}"
fi
if otool -l "${BUILT_BIN}" | grep -q LC_RPATH; then
  fail "whisper-cli 带 LC_RPATH（静态链接产物不该再按路径找动态库）"
fi
if strings -a "${BUILT_BIN}" | grep -qF "${WORK_DIR}"; then
  fail "whisper-cli 里残留构建临时目录路径（-ffile-prefix-map 未生效）"
fi

echo "→ 暂存到 ${STAGE_DIR}"
rm -rf "${STAGE_DIR}"
mkdir -p "${STAGE_DIR}/bin"
STAGED_BIN="${STAGE_DIR}/bin/whisper-cli"
cp "${BUILT_BIN}" "${STAGED_BIN}"
chmod 0755 "${STAGED_BIN}"
cp "${SRC_DIR}/LICENSE" "${STAGE_DIR}/LICENSE"
chmod 0644 "${STAGE_DIR}/LICENSE"

# Apple 时间戳服务会间歇返回 errSecTimestampMissing：有界重试，不降级成无时间戳。
codesign_with_timestamp_retry() {
  local attempt
  for attempt in 1 2 3; do
    if codesign --force --options runtime --timestamp --sign "${WHISPER_SIGN_IDENTITY}" "$1"; then
      return 0
    fi
    if [[ "${attempt}" -lt 3 ]]; then
      echo "⚠️ 时间戳签名失败（${attempt}/3），5 秒后重试" >&2
      sleep 5
    fi
  done
  return 1
}

if [[ -n "${WHISPER_SIGN_IDENTITY:-}" ]]; then
  echo "→ 用指定身份签名（hardened runtime + 时间戳）"
  codesign_with_timestamp_retry "${STAGED_BIN}" || fail "whisper-cli 签名失败（时间戳服务连续 3 次失败）"
else
  echo "→ 未设 WHISPER_SIGN_IDENTITY：ad-hoc 签名，只供本机开发验证"
  codesign --force --options runtime --sign - "${STAGED_BIN}"
fi
codesign --verify --strict --verbose=2 "${STAGED_BIN}"

"${STAGED_BIN}" --help >/dev/null 2>&1 || fail "whisper-cli 无法启动（--help 失败）"

echo "✓ whisper-cli ${WHISPER_CPP_TAG} (${ARCH}) 已暂存: ${STAGED_BIN}"
ls -l "${STAGED_BIN}" "${STAGE_DIR}/LICENSE"
