// ============================================================================
// rmCommandTargets — 从 Bash 命令文本解析 rm 的删除目标（宿主与渲染层共用）
// ----------------------------------------------------------------------------
// 审批卡曾只取第一个 rm 目标就写「约 1 个文件」：`rm -rf a.log b.log c.log` 删 3 个
// 文件，卡片却说删 1 个。宿主盘点（details.affectedFileCount）与渲染层兜底必须用
// 同一套解析口径，所以放在 shared：纯函数，不碰 node/DOM。
//
// 解析只求「数得清就给数，数不清就如实说不确切」，不承担安全判定——放行与否
// 仍由 commandSafety / permissionClassifier 负责。
// ============================================================================

export interface RmCommandTargets {
  /** rm 的位置参数（已去引号），按命令出现顺序；管道/xargs/-exec 喂入的目标不可知，不在此列。 */
  targets: string[];
  /**
   * 目标清单是否足以算出确切文件数。通配符/变量/命令替换、管道或 xargs/-exec 喂入、
   * 命令替换段都算不确切；不确切时上层不得展示任何具体数字。
   */
  exact: boolean;
  /** 命令带 -r/-R/--recursive。递归删目录时目标数≠文件数，上层不得拿目标数当文件数。 */
  recursive: boolean;
  /**
   * 其中由 `rmdir` 指定的空目录目标数（仅在 > 0 时写入）。
   * `rmdir` 只移除空目录、不删任何文件：点名清单照列该目录，上层算文件数时扣除。
   */
  emptyDirTargets?: number;
  /**
   * 写重定向会截断或写入的路径（仅在非空时写入）。
   * 不并进 targets：`rm a > log` 的删除清单仍是 a。没有删除操作数时，上层用它避免把截断说成「什么都不删」。
   * fd 复制（`2>&1`）和 `/dev/null` 不算。
   */
  writeRedirects?: string[];
}

// 通配与展开字符：目标命中任意一个就算不出确切清单。`$` 覆盖变量展开，反引号覆盖命令替换。
const INDETERMINATE_TARGET_CHARS = /[*?[{`$]/u;

interface ParsedRedirect {
  /** 算符含 `>`，会截断或写入文件（`>` `>>` `>&` `&>` `>|` `<>`）。 */
  writes: boolean;
  /** `>&` / `<&`：后接未加引号的数字或 `-` 时是 fd 复制，不是文件。 */
  fdOperator: boolean;
  /** 粘在算符上的 fd 目标，如 `2>&1` 的 `1`。文件名不会粘在这里。 */
  glued: string;
}

interface ShellWord {
  text: string;
  /** 引号或反斜杠产生的字，`>` / `&1` 是文件名，不是算符或 fd 复制。 */
  literal: boolean;
  /** 未加引号的重定向算符（可带 fd 号，如 `2>&1`）。 */
  redirect: boolean;
}

interface CommandSegment {
  text: string;
  /** 该段由 `|` 直接喂入（上一段经管道接进来）。 */
  fedByPipe: boolean;
}

/**
 * 按控制运算符（`;` `&&` `||` `|` `&` 换行）切段，引号内的运算符不切。
 * `2>&1` 里的 `&` 两侧是重定向字符，不当控制符。切段后各段保留原始引号，交给分词。
 */
function splitSegments(command: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let buffer = '';
  let quote = '';
  // 当前 buffer 之前的连接运算符；`&&`/`||` 两个字符逐个 flush，最终落成单字符即可。
  let separator = '';
  const flush = (): void => {
    if (buffer.trim()) segments.push({ text: buffer, fedByPipe: separator === '|' });
    buffer = '';
  };
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index];
    if (quote) {
      buffer += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }
    // `>|` 是 clobber 重定向，不是管道。`||` 的前一个字符不是 `>`，仍按或运算切开。
    if (ch === '|' && command[index - 1] === '>') {
      buffer += ch;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|') {
      flush();
      separator = ch;
      continue;
    }
    const redirectsNeighbor = index > 0 && (command[index - 1] === '>' || command[index - 1] === '<')
      || command[index + 1] === '>' || command[index + 1] === '<';
    if (ch === '&' && !redirectsNeighbor) {
      flush();
      separator = ch;
      continue;
    }
    buffer += ch;
  }
  flush();
  return segments;
}

/** 从 index 起读一个未加引号的重定向算符。`>&1` / `>&-` 的 fd 目标粘在算符上，文件名不粘。 */
function readRedirectOperator(segment: string, index: number): { text: string; next: number } | null {
  const first = segment[index];
  if (first !== '<' && first !== '>') return null;
  let next = index + 1;
  let op = first;
  const second = segment[next] ?? '';
  if (second === first || (first === '<' && second === '>') || (first === '>' && second === '|')) {
    op += second;
    next += 1;
  } else if (second === '&') {
    op += '&';
    next += 1;
    if (segment[next] === '-') {
      op += '-';
      next += 1;
    } else {
      while (/[0-9]/u.test(segment[next] ?? '')) {
        op += segment[next];
        next += 1;
      }
    }
  }
  return { text: op, next };
}

/**
 * 引号感知分词："a b" 与 'a b' 各成一个 token 并去引号；未闭合引号把剩余文本收进最后一个 token。
 * 未加引号的 `<` `>` 是重定向，单独成词（`a>b` 是操作数 a 加写入 b）。引号或反斜杠里的 `>` 是文件名。
 */
function tokenize(segment: string): ShellWord[] {
  const tokens: ShellWord[] = [];
  let text = '';
  let literal = false;
  let quote: '' | '"' | "'" = '';

  const flush = (): void => {
    if (!text) return;
    tokens.push({ text, literal, redirect: false });
    text = '';
    literal = false;
  };

  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else {
        text += ch;
        literal = true;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        const escaped = segment[index + 1];
        // 双引号里反斜杠只吃 $ ` " \ 和换行，其余反斜杠留在字里。
        if (escaped !== undefined && /[$`"\\\n]/u.test(escaped)) {
          text += escaped;
          index += 1;
        } else {
          text += ch;
        }
        literal = true;
        continue;
      }
      if (ch === '"') quote = '';
      else {
        text += ch;
        literal = true;
      }
      continue;
    }
    if (ch === '\\') {
      const escaped = segment[index + 1];
      if (escaped !== undefined) {
        text += escaped;
        index += 1;
        literal = true;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      literal = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      flush();
      continue;
    }
    if (ch === '<' || ch === '>') {
      const operator = readRedirectOperator(segment, index);
      if (!operator) {
        text += ch;
        continue;
      }
      // `rm&>log` 的 `&` 属于重定向，不属于前面的命令名。只有整字都是数字才是 fd 号。
      const ioPrefix = !literal && /^[0-9]+$/u.test(text) ? text : '';
      const ampPrefix = !literal && text.endsWith('&');
      if (ioPrefix || ampPrefix) {
        const word = ampPrefix ? text.slice(0, -1) : '';
        text = '';
        literal = false;
        if (word) tokens.push({ text: word, literal: false, redirect: false });
      } else {
        flush();
      }
      const prefix = `${ioPrefix}${ampPrefix ? '&' : ''}`;
      tokens.push({ text: `${prefix}${operator.text}`, literal: false, redirect: true });
      index = operator.next - 1;
      continue;
    }
    text += ch;
  }
  flush();
  return tokens;
}

function markRecursiveFlag(token: string, result: RmCommandTargets): void {
  if (token === '--recursive' || (!token.startsWith('--') && /[rR]/u.test(token))) {
    result.recursive = true;
  }
}

function isFdTarget(path: string): boolean {
  return /^(?:\d+|-)$/u.test(path);
}

/** 拆开分词器产出的算符字。`>&` 的 `&` 属于算符，不能被看成落点。 */
function parseRedirectToken(text: string): ParsedRedirect | null {
  let rest = text;
  if (/^[0-9]/u.test(rest)) rest = rest.replace(/^[0-9]+/u, '');
  if (rest.startsWith('&')) rest = rest.slice(1);
  if (rest[0] !== '<' && rest[0] !== '>') return null;
  let op = rest[0];
  rest = rest.slice(1);
  if (rest[0] === op || (op === '<' && rest[0] === '>') || (op === '>' && rest[0] === '|')) {
    op += rest[0];
    rest = rest.slice(1);
  } else if (rest[0] === '&') {
    op += '&';
    rest = rest.slice(1);
  }
  return { writes: op.includes('>'), fdOperator: op.endsWith('&'), glued: rest };
}

/** 写重定向的落点。返回最后一个被吃掉的下标；不是重定向时原样返回 index。 */
function consumeRedirect(tokens: ShellWord[], index: number, result: RmCommandTargets): number {
  const token = tokens[index];
  if (!token?.redirect) return index;
  const parsed = parseRedirectToken(token.text);
  if (!parsed) return index;
  let path = parsed.glued;
  let pathLiteral = false;
  let consumed = index;
  if (path === '') {
    const next = tokens[index + 1];
    if (next && !next.redirect) {
      path = next.text;
      pathLiteral = next.literal;
      consumed = index + 1;
    }
  }
  const fdBody = path.startsWith('&') ? path.slice(1) : path;
  const fdDup = path !== '' && !pathLiteral && parsed.fdOperator && isFdTarget(fdBody);
  if (parsed.writes && path !== '' && !fdDup && path !== '/dev/null') {
    const redirects = result.writeRedirects ?? [];
    redirects.push(path);
    result.writeRedirects = redirects;
  }
  return consumed;
}

/**
 * 吃掉一段删除命令之后的 token。BSD rm 在首个操作数后停止读选项，GNU rm 仍可能
 * 读选项，因此遇到夹在操作数后的选项形状时保留潜在目标，并标为不确切。
 * BSD unlink 只接收文件名，可用单独的 `--` 引出后面的文件名。
 * 重定向算符与其落点不进目标清单（`rm a b > log` 只删 a、b）；写重定向的落点另记，
 * 因为壳会先把那个文件截断。引号里的 `>` 是文件名，不按重定向丢掉。
 * collect=false 时只识别选项，用于 xargs/-exec 喂入的 rm（目标来自上游，不猜清单）。
 */
function consumeRmArgs(command: string, tokens: ShellWord[], result: RmCommandTargets, collect: boolean): void {
  const firstTarget = result.targets.length;
  let afterDoubleDash = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const hasOperand = result.targets.length > firstTarget;
    if (command !== 'unlink' && !afterDoubleDash && !hasOperand && !token.redirect) {
      if (token.text === '--') {
        afterDoubleDash = true;
        continue;
      }
      // 单独的 - 是文件名。
      if (token.text !== '-' && token.text.startsWith('-')) {
        markRecursiveFlag(token.text, result);
        continue;
      }
    }
    if (!collect) continue;
    if (token.redirect) {
      index = consumeRedirect(tokens, index, result);
      continue;
    }
    if (!token.text) continue;
    if (command !== 'unlink' && hasOperand && !afterDoubleDash && token.text !== '-' && token.text.startsWith('-')) {
      result.exact = false;
    }
    result.targets.push(token.text);
    // 未加引号的重定向已切出去。字面量文件名里的 > 仍是这一个文件，不算数不清。
    if ((!token.literal && /[<>]/u.test(token.text)) || INDETERMINATE_TARGET_CHARS.test(token.text)) {
      result.exact = false;
    }
  }
  if (command === 'unlink' && result.targets.length > firstTarget + 1 && result.targets[firstTarget] === '--') {
    result.targets.splice(firstTarget, 1);
  }
}

const DELETE_COMMANDS = new Set(['rm', 'rmdir', 'unlink']);
const INDIRECT_DELETE_RUNNERS = new Set(['xargs', 'find']);

const SHELL_LAUNCHERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);

/**
 * 段首不是 rm/rmdir/unlink，但这段仍可能删文件：find -delete、子壳里的 rm、
 * `bash -c` 的脚本里带 rm。只在同一条命令里已经有 rm 且没有收集到操作数时，
 * 才把 exact 打成 false，避免「不会删除任何文件」。单独的 find -delete 没有
 * rm，保持 exact，上层才不会凭空写删除数量。
 */
function hidesUnparsedDeletion(tokens: ShellWord[]): boolean {
  if (tokens.length === 0) return false;
  const leading = tokens[0].text === 'sudo' ? 1 : 0;
  const head = tokens[leading]?.text ?? '';
  if (DELETE_COMMANDS.has(head)) return false;
  if (tokens.some((token) => token.text === '-delete')) return true;
  const scriptIndex = tokens.findIndex((token) => token.text === '-c' || token.text === '-lc');
  if (SHELL_LAUNCHERS.has(head) && scriptIndex >= 0) {
    const script = tokens.slice(scriptIndex + 1).map((token) => token.text).join(' ');
    return /(?:^|[^A-Za-z0-9_])(?:rm|rmdir|unlink)(?:[^A-Za-z0-9_]|$)|-delete/u.test(script);
  }
  return tokens.some((token) => (
    token.text.startsWith('(')
    && /(?:^|[^A-Za-z0-9_])(?:rm|rmdir|unlink)(?:[^A-Za-z0-9_]|$)/u.test(token.text)
  ));
}

function parseSegment(
  segment: CommandSegment,
  result: RmCommandTargets,
): { hiddenDeletion: boolean; sawDeleteCommand: boolean } {
  const tokens = tokenize(segment.text);
  if (tokens.length === 0) return { hiddenDeletion: false, sawDeleteCommand: false };
  const hiddenDeletion = hidesUnparsedDeletion(tokens);
  // 只有段首的 rm/rmdir/unlink（含 sudo）才可能解析出确切目标。
  const leading = tokens[0].text === 'sudo' ? 1 : 0;
  const head = tokens[leading]?.text ?? '';
  const sawDeleteCommand = DELETE_COMMANDS.has(head);
  if (sawDeleteCommand) {
    // 管道喂进来的删除操作数可能来自上游输出；命令替换里的目标同样数不清。
    if (segment.fedByPipe || segment.text.includes('$(')) result.exact = false;
    const before = result.targets.length;
    consumeRmArgs(head, tokens.slice(leading + 1), result, true);
    const added = result.targets.length - before;
    if (head === 'rmdir' && added > 0) {
      result.emptyDirTargets = (result.emptyDirTargets ?? 0) + added;
    }
    return { hiddenDeletion, sawDeleteCommand };
  }
  const rmIndex = tokens.findIndex((token) => DELETE_COMMANDS.has(token.text));
  if (rmIndex > 0) {
    // xargs / find -exec 喂进来的删除：操作数来自上游输出，标记不确切、不猜目标。
    result.exact = false;
    consumeRmArgs(tokens[rmIndex].text, tokens.slice(rmIndex + 1), result, false);
  }
  return { hiddenDeletion, sawDeleteCommand };
}

/**
 * 判断 shell 命令是否包含真实文件/目录删除命令（rm / rmdir / unlink，含 sudo 与 &&/; 链式调用，
 * 以及 xargs/find -exec 间接调用）。不把 echo/grep 参数里的同名词误判为删除。
 */
export function isDeleteShellCommand(command: string): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false;
  for (const segment of splitSegments(command)) {
    const tokens = tokenize(segment.text);
    if (tokens.length === 0) continue;
    const leading = tokens[0].text === 'sudo' ? 1 : 0;
    const head = tokens[leading]?.text ?? '';
    if (DELETE_COMMANDS.has(head)) return true;
    if (INDIRECT_DELETE_RUNNERS.has(head) && tokens.slice(leading + 1).some((token) => DELETE_COMMANDS.has(token.text))) {
      return true;
    }
  }
  return false;
}

/**
 * 解析命令里每一段 rm 的删除目标。多段 rm（`rm a && rm b`）目标合并、exact 取与、
 * recursive 取或；找不到 rm 时返回空目标且 exact（上层按「无目标」处理，不写数字）。
 */
export function parseRmTargets(command: string): RmCommandTargets {
  const result: RmCommandTargets = { targets: [], exact: true, recursive: false };
  if (typeof command !== 'string' || command.trim() === '') return result;
  let hiddenDeletion = false;
  let sawDeleteCommand = false;
  for (const segment of splitSegments(command)) {
    const parsed = parseSegment(segment, result);
    if (parsed.hiddenDeletion) hiddenDeletion = true;
    if (parsed.sawDeleteCommand) sawDeleteCommand = true;
  }
  // 另一段里解析器看不见的删除，不能和「rm 没有操作数」叠成「不会删除任何文件」。
  // 已经点出操作数的命令保持原判断；单独的 find -delete 没有 rm，不改 exact。
  if (hiddenDeletion && sawDeleteCommand && result.targets.length === 0 && result.exact) {
    result.exact = false;
  }
  return result;
}
