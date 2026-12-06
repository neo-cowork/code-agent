// ============================================================================
// rmDangerFlags — 「rm 带递归/强制 flag」的单一判定（host 两处 + renderer 共用）
// ----------------------------------------------------------------------------
// permissionPresets / confirmationGate / PermissionDialog 各自有一份 rm 正则，
// 都漏掉等价写法（-R、--recursive、-fr、split `-r -f`、`rm -- -rf`）。
// renderer 不能 import src/host，所以真源放 shared。
//
// 偏向「多确认」：`--` 之后的 token 也算；flag 出现在操作数之后（GNU rm 允许
// `rm x -rf`）也算；不要求有路径。
//
// ponytail: 展开出现在 flag 之前或就是整个 flag（`$x-rf`、`-$x`、`rm $flags`）、命令词本身由展开
// 拼出（`$cmd -rf`、`{,rm} -rf`）都不认——原三处 rm 正则同样不认。要认，得先在 shared 里有
// 一个能把词切成「字面 / 展开」片段的 shell 分词器。
// ============================================================================

// rm 紧跟一个以 -r / -f 开头的词（不分大小写）。被替换的旧 rm 正则都是这种子串写法：不要求 rm
// 是独立命令词，也不管 flag 后面粘着什么，所以 `grm -rf`（GNU rm）、`${x}rm -rf`、`/bin/*rm -rf`、
// `rm -rf{,}`、`rm -rf$x` 原来都判危险。下面按词的判断只在它之上加严，不能比它漏得多。
const RM_THEN_RF_WORD = /rm\s+-[rf]/i;

// rm 命令词：行首 / 空白 / ; & | ( ` 引号 / \ 之前（`/bin/rm`、`\rm`、`sudo rm`、`xargs rm`），
// 或紧跟 } ) 之后（`${x}rm`、`$(true)rm`：前面的展开可能为空）
const RM_WORD = /(?:^|[\s;&|(`'"/\\})])rm(?=[\s;&|)]|$)/gi;

// flag 后面可能粘着展开或通配（$x ${x} $(…) `…` {,} * ? [）：展开可能为空，也可能补出 flag——
// `-rf{,}` 展开成 `-rf -rf`，`-rf$x` 在 x 为空时就是 `-rf`。粘着别的字面字符（`-rf.txt`）的不算，
// rm 会把它当非法选项拒绝执行。
// 短选项簇含 r / R / f：-r -R -f -rf -fr -Rf -rfv
const SHORT_RECURSIVE_OR_FORCE = /^-[A-Za-z]*[rRf][A-Za-z]*(?:$|[$`{*?[])/;
const LONG_OPTION = /^--([a-z]+)(?:$|[$`{*?[])/;

function isRecursiveOrForceToken(token: string): boolean {
  if (SHORT_RECURSIVE_OR_FORCE.test(token)) return true;
  // getopt_long 接受无歧义前缀：--rec、--forc 与 --recursive、--force 等价
  const long = LONG_OPTION.exec(token);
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
  if (RM_THEN_RF_WORD.test(command)) return true;
  for (const match of command.matchAll(RM_WORD)) {
    const words = readWords(command, match.index + match[0].length);
    if (words.some(isRecursiveOrForceToken)) return true;
  }
  return false;
}
