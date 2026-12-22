#!/usr/bin/env bash
# Model-visible changes need a per-branch note. In managed builds the
# version comes from input contents. Legacy trees use a literal bump.
# Check staged changes by default, or --base <sha> --head <sha> in CI.
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/lib/prompt-change-paths.sh
source "$SCRIPT_DIR/lib/prompt-change-paths.sh"

# 默认保持 pre-commit staged 语义；快门只读复核完整 PR 范围。
diff_args=(--cached)
before_ref=HEAD
after_ref=""
if [[ $# -ne 0 ]]; then
  if [[ $# -ne 4 || "$1" != --base || "$3" != --head ]]; then
    echo "FAIL: expected --base <sha> --head <sha>" >&2
    exit 1
  fi
  before_ref=$(git rev-parse --verify "${2}^{commit}")
  after_ref=$(git rev-parse --verify "${4}^{commit}")
  diff_args=("$before_ref" "$after_ref" --no-renames)
fi
# Range mode exposes both rename paths; default staged mode keeps hook semantics.
staged=$(git diff "${diff_args[@]}" --name-only --diff-filter=ACMRD)

# ── ① 是否动了 prompt 目录 ──
prompt_changed=false
while IFS= read -r f; do
  case "$f" in
    "$PROMPTS_DIR"*|src/shared/constants/jevQuestions.ts) prompt_changed=true; break ;;
  esac
done <<< "$staged"

# ── ② 是否动了工具 schema 的实质内容 ──
# 判据：staged 的 *.schema.ts diff 里，剔掉 diff 头、注释行、import 行之后仍有增删。
# 剔注释是为了让「只加一段说明」这类改动不必 bump——本门今天就是被一次纯注释改动触发的，
# 那次真正该 bump 的原因其实在 tools/modules 下，而它当时根本不在扫描面里。
schema_files=$(echo "$staged" | grep -E "^(${TOOL_MODULES_DIR}|${BUILTIN_PLUGINS_DIR}).*\.schema\.ts$" || true)
schema_changed=false
schema_hits=""

# 输出 schema 中可能进入模型请求的源码行。这里只排除整行注释、import 和空行；关键是
# 必须跟踪多行模板字符串与块注释状态，不能把模板正文里以 `*` / `//` / `import` 开头的
# 文本误当成源码注释或 import。awk 写成 POSIX 子集，兼容 macOS 自带 awk。
filter_schema_model_visible_source() {
  awk '
    BEGIN { state = "code" }

    function scan_line(line, i, ch, next_ch, escaped) {
      escaped = 0
      for (i = 1; i <= length(line); i++) {
        ch = substr(line, i, 1)
        next_ch = substr(line, i + 1, 1)

        if (state == "block_comment") {
          if (ch == "*" && next_ch == "/") {
            state = "code"
            i++
          }
          continue
        }

        if (state == "template") {
          if (escaped) {
            escaped = 0
          } else if (ch == "\\") {
            escaped = 1
          } else if (ch == "`") {
            state = "code"
          }
          continue
        }

        if (state == "single_quote" || state == "double_quote") {
          if (escaped) {
            escaped = 0
          } else if (ch == "\\") {
            escaped = 1
          } else if ((state == "single_quote" && ch == "\047") ||
                     (state == "double_quote" && ch == "\042")) {
            state = "code"
          }
          continue
        }

        if (ch == "/" && next_ch == "*") {
          state = "block_comment"
          i++
        } else if (ch == "/" && next_ch == "/") {
          break
        } else if (ch == "`") {
          state = "template"
        } else if (ch == "\047") {
          state = "single_quote"
        } else if (ch == "\042") {
          state = "double_quote"
        }
      }

      # JS/TS 普通引号不能裸跨行；模板字符串和块注释可以。
      if (state == "single_quote" || state == "double_quote") state = "code"
    }

    {
      line = $0
      start_state = state
      trimmed = line
      sub(/^[[:space:]]*/, "", trimmed)

      keep = 1
      if (trimmed == "") keep = 0
      else if (start_state == "block_comment") keep = 0
      else if (start_state == "code" && trimmed ~ /^\/\*/) keep = 0
      else if (start_state == "code" && trimmed ~ /^\/\//) keep = 0
      else if (start_state == "code" && trimmed ~ /^import[[:space:]]/) keep = 0

      if (keep) print line
      scan_line(line)
    }
  '
}

schema_blob() {
  git show "$1" 2>/dev/null || true
}

if [ -n "$schema_files" ]; then
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    if ! cmp -s \
      <(schema_blob "${before_ref}:${f}" | filter_schema_model_visible_source) \
      <(schema_blob "${after_ref}:${f}" | filter_schema_model_visible_source); then
      schema_changed=true
      schema_hits="${schema_hits}${f}"$'\n'
    fi
  done <<< "$schema_files"
fi

if [ "$prompt_changed" = false ] && [ "$schema_changed" = false ]; then
  exit 0
fi

# Managed versions derive from the prompt inputs. Keep a separate change note per branch.
if [[ ${PROMPT_RECEIPTS:-0} == 1 ]]; then
  note_diff=("${diff_args[@]}")
  if [[ -z $after_ref ]] && fork=$(git merge-base HEAD origin/main 2>/dev/null); then
    note_diff=(--cached "$fork" --no-renames)
  fi
  while IFS= read -r file; do
    [[ "$file" =~ ^docs/prompt-changes/[A-Za-z0-9_-]+\.md$ ]] || continue
    if [[ -n $(git show "${after_ref}:$file" | tr -d '[:space:]') ]]; then
      echo "✓ content version + $file"
      exit 0
    fi
  done < <(git diff "${note_diff[@]}" --name-only --diff-filter=A -- docs/prompt-changes/)
  echo 'FAIL: add an independent docs/prompt-changes/<ticket>.md with the reason for the prompt change' >&2
  exit 1
fi

# 动了 prompt：检查 PROMPT_VERSION 是否在本次 staged 改动里变更
# 条件：agent.ts 的 staged diff 里出现新增的 PROMPT_VERSION 行
# 先读完输入，避免 grep -q 提前退出让上游在 pipefail 下因 SIGPIPE 误报失败。
if grep -qxF -- "$VERSION_FILE" <<< "$staged" &&
   version_diff=$(git diff "${diff_args[@]}" -- "$VERSION_FILE") &&
   grep -qE '^\+export const PROMPT_VERSION' <<< "$version_diff"; then
  new_version=$(grep -E '^\+export const PROMPT_VERSION' <<< "$version_diff" | grep -oE "'[^']+'" | sed -n '1p')
  echo -e "${GREEN}✓ 检测到 prompt 改动，PROMPT_VERSION 已 bump 到 ${new_version}${NC}"
  exit 0
fi

echo -e "${RED}✗ 提交被拦下：改了模型每轮读到的文本，但没有 bump PROMPT_VERSION${NC}"
echo ""
if [ "$prompt_changed" = true ]; then
  echo -e "${YELLOW}系统提示词文件：${NC}"
  echo "$staged" | grep "^${PROMPTS_DIR}" | sed 's/^/  /'
fi
if [ "$schema_changed" = true ]; then
  echo -e "${YELLOW}工具 schema（每轮随请求全额下发，实测占模型单轮输入 40%+）：${NC}"
  printf '%s' "$schema_hits" | sed '/^$/d; s/^/  /'
fi
echo ""
echo -e "${YELLOW}请编辑 ${VERSION_FILE}，把 PROMPT_VERSION 递增（如 sys-v1 → sys-v2）后再提交。${NC}"
echo -e "${YELLOW}原因：telemetry 靠它按版本归因失败率，漏 bump 会让两版提示词混成一版、诊断失真。${NC}"
echo ""
echo -e "${YELLOW}注意：纯注释 / 纯 import 调整本门已自动放行，不需要跳过。${NC}"
echo -e "如果确认这次改动模型看不到（例如只动了 category / permissionLevel 这类不进 schema 的元数据），"
echo -e "再考虑 ${YELLOW}git commit --no-verify${NC}——但先想清楚它到底进不进请求体。"
exit 1
