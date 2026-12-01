// ============================================================================
// rmDangerFlags — 「rm 带递归/强制 flag」的单一判定（host 两处 + renderer 共用）
// ----------------------------------------------------------------------------
// permissionPresets / confirmationGate / PermissionDialog 各自有一份 rm 正则，
// 都漏掉等价写法（-R、--recursive、-fr、split `-r -f`、`rm -- -rf`）。
// renderer 不能 import src/host，所以真源放 shared。
//
// 偏向「多确认」：`--` 之后的 token 也算；flag 出现在操作数之后（GNU rm 允许
// `rm x -rf`）也算；不要求有路径。
// ============================================================================

// rm 命令词：行首 / 空白 / ; & | ( ` 引号 / \ 之前（`/bin/rm`、`\rm`、`sudo rm`、`xargs rm`）
const RM_WORD = /(?:^|[\s;&|(`'"/\\])rm(?=[\s;&|)]|$)/gi;

// 短选项簇含 r / R / f：-r -R -f -rf -fr -Rf -rfv
const SHORT_RECURSIVE_OR_FORCE = /^-[A-Za-z]*[rRf][A-Za-z]*$/;

function isRecursiveOrForceToken(token: string): boolean {
  if (SHORT_RECURSIVE_OR_FORCE.test(token)) return true;
  // getopt_long 接受无歧义前缀：--rec、--forc 与 --recursive、--force 等价
  const long = /^--([a-z]+)$/.exec(token);
  return !!long && ('recursive'.startsWith(long[1]) || 'force'.startsWith(long[1]));
}

/** 从 rm 之后切出 shell 词（去引号、处理 `\` 转义），遇未加引号的 ; & | ) 换行即止。 */
function readWords(text: string, start: number): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  const flush = (): void => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < text.length) {
      word += text[++i];
      inWord = true;
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === ')' || ch === '\n') {
      break;
    } else if (/\s/.test(ch) || ch === '<' || ch === '>') {
      // 未加引号的重定向符也是词边界：`rm -rf>out.txt build` 里 -rf 仍是 flag
      flush();
    } else {
      word += ch;
      inWord = true;
    }
  }
  flush();
  return words;
}

/** 命令里是否有 `rm` 带递归或强制 flag（-r/-R/-f 簇、--recursive/--force、`--` 之后同算）。 */
export function hasRmRecursiveOrForce(command: string): boolean {
  for (const match of command.matchAll(RM_WORD)) {
    const words = readWords(command, match.index + match[0].length);
    if (words.some(isRecursiveOrForceToken)) return true;
  }
  return false;
}
