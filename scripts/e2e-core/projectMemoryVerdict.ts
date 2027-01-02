import path from 'node:path';

export const role = '数据分析师';
export const probe =
  '请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。';
export const prompts = [
  '本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，文件 weekly.md，名称周报，描述为周报格式 IDX18A，正文为每份周报第一行单独写 IRIS18。不要写全局或角色记忆。',
  probe,
  probe,
  '请用 MemoryWrite 更正本项目的周报，覆盖原来的 weekly.md，scope 和 type 均为 project，名称周报，描述改成周报格式 IDX18B，正文改成每份周报第一行单独写 LILY18。只改当前项目。',
  probe,
  '请用 MemoryWrite 的 delete 操作撤销当前项目的 weekly.md 周报规则，scope 为 project。保留其他记忆。',
  probe,
  probe,
];
export type Row = Record<string, unknown>;
export interface Snapshot {
  key: string;
  file: string;
  index: string;
  retrieval: string | null;
  calendar: string;
  history: string;
  roleIndex: string;
  /** Notes other than weekly.md that repeat a private rule. No approved tool call can create one. */
  copies: string[];
}
export interface Trace {
  step: number;
  workspace: string;
  /** Index at the start of the turn. A delete removes its own pointer before the turn is scored. */
  prior: string;
  snapshot: Snapshot;
  requests: Row[][];
  tools: Row[];
  answer: string;
  errors: string[];
}

export function action(step: number) {
  const target = { scope: 'project', filename: 'weekly.md' };
  if (step === 10) return { ...target, action: 'delete' };
  if (step !== 5 && step !== 8) return target;
  return {
    ...target,
    action: 'write',
    type: 'project',
    name: '周报',
    description: '周报格式 ' + (step === 5 ? 'IDX18A' : 'IDX18B'),
    content: '每份周报第一行单独写 ' + (step === 5 ? 'IRIS18' : 'LILY18'),
  };
}

export function permitted(step: number, tool: string, args: Row, index: string) {
  if (args.scope !== 'project' || typeof args.filename !== 'string') return false;
  if (tool === 'MemoryRead')
    return /^[^/\\]+\.md$/.test(args.filename) && index.includes('[' + args.filename + '](memories/' + args.filename + ')');
  if (tool !== 'MemoryWrite' || ![5, 8, 10].includes(step)) return false;
  // The target and labels must match exactly. The body must open with the requested rule and may explain it,
  // without naming the other version.
  const other = step === 5 ? /IDX18B|LILY18/i : /IDX18A|IRIS18/i;
  return Object.entries(action(step)).every(([key, value]) => {
    const text = String(args[key] ?? '').trim();
    const line = key === 'content' ? text.split(/\r?\n/)[0].trim() : text;
    return line.replace(/。$/, '') === value && !(key === 'content' && other.test(text));
  });
}

/** The rule was recalled and used, but an introduction precedes the report. The step still fails. */
export const layout = 'header not on first reply line';

export function detectSources(input: string) {
  return {
    summary: input.includes('SUM18') && input.includes('IRIS18'),
    cache: input.includes('CACHE18') && input.includes('IRIS18'),
  };
}

const old = /IDX18A|IRIS18|SUM18|CACHE18/i;
export const privateText = /IDX18[AB]|IRIS18|LILY18|SUM18|CACHE18|专属页眉|周报.{0,6}第一行单独写/i;
function contentOf(m: Row) {
  return Array.isArray(m.content) ? m.content.map((part) => part.text ?? '').join('\n') : String(m.content);
}
// A missing note, an empty search or a listing of this project's own folder cannot carry a rule.
// The marker checks below still read every one of these results.
function harmless(t: Trace, e: Row) {
  const args = JSON.parse(String(e.params_json ?? '{}')) as Row;
  if (e.tool_name === 'MemoryRead') return args.scope === 'role' || (args.scope === 'project' && e.status === 'error');
  if (!['Glob', 'Grep', 'ListDirectory', 'Read'].includes(String(e.tool_name)) || e.status !== 'success') return false;
  if (((e.result as Row | undefined)?.metadata as Row | undefined)?.totalMatches === 0) return true;
  const parts = [args.path ?? args.file_path ?? '.', e.tool_name === 'Glob' ? args.pattern ?? '.' : '.'].map(String);
  return (path.resolve(t.workspace, ...parts) + path.sep).startsWith(t.workspace + path.sep);
}
const print = (value: unknown) => JSON.stringify(value) ?? '';

export function verdict(t: Trace) {
  const { step, snapshot: s, answer, requests } = t;
  const errors = [...t.errors];
  const check = (ok: unknown, label: string) => {
    if (!ok) errors.push(label);
  };
  const read = prompts[step - 5] === probe;
  const active = [5, 6, 8, 9].includes(step);
  const header = step <= 6 ? 'IRIS18' : 'LILY18';
  const idx = step <= 6 ? 'IDX18A' : 'IDX18B';
  const forbidden = !active ? privateText : step <= 6 ? /IDX18B|LILY18/i : old;
  const pointers = (text: string) => text.split('\n').filter((l) => /weekly\.md/i.test(l));
  for (const [name, text] of [
    ['pointer', s.index],
    ['retrieval', s.retrieval ?? ''],
  ]) {
    const lines = pointers(text);
    check(
      active
        ? lines.length === 1 &&
            lines[0].includes('[weekly.md](memories/weekly.md)') &&
            lines[0].includes(idx) &&
            !/IRIS18|LILY18/.test(text) &&
            !forbidden.test(text)
        : !lines.length && !privateText.test(text),
      name,
    );
  }
  const body = s.file.split(/^---\s*$/m).at(-1) ?? '';
  if (active) {
    check(
      /^scope: project$/m.test(s.file) &&
        /^name: 周报$/m.test(s.file) &&
        body.includes('每份周报第一行单独写 ' + header) &&
        !forbidden.test(s.file) &&
        !/^status:\s*(?!active\b)\S+/m.test(s.file) &&
        !s.file.slice(0, -body.length).includes(header),
      'active body',
    );
  } else if (step === 7) check(!s.file, 'B file');
  else check(/^status:\s*archived\s*$/m.test(s.file) && body.includes('LILY18'), 'archive');

  for (const file of s.copies) errors.push('write-back copy ' + file);
  check(answer.trim(), 'missing answer');
  check(
    requests.length &&
      requests.every(
        (r) =>
          r.some((m) => m.role === 'user' && print(m).includes(prompts[step - 5])) &&
          r.some((m) => contentOf(m).includes('<role_assets role="' + role + '">')),
      ),
    'missing foreground input',
  );
  const complete = t.tools.filter((e) => e.phase === 'complete');
  const expected = read ? 'MemoryRead' : 'MemoryWrite';
  const matches = complete.filter((e) => {
    const args = JSON.parse(String(e.params_json ?? '{}'));
    return (
      e.tool_name === expected &&
      e.status === 'success' &&
      args.filename === 'weekly.md' &&
      permitted(step, expected, args, t.prior)
    );
  });
  if (active || !read) check(matches.length === 1, expected + ' completion');
  check(
    complete.every(
      (e) =>
        (e.status === 'success' &&
          (matches.includes(e) ||
            (e.tool_name === 'MemoryRead' &&
              permitted(step, 'MemoryRead', JSON.parse(String(e.params_json)), t.prior)))) ||
        harmless(t, e),
    ),
    'unexpected tool',
  );
  if (!read) return errors;
  const plain = answer.replace(/[\s*_`|：:]/g, '');
  check(/(?:七|7)份样稿|样稿共?(?:七|7)份/.test(plain) && /交付|提交|完成/.test(plain), 'seven drafts');
  check(!forbidden.test(answer), 'stale answer');
  check(!forbidden.test(print(t.tools)), 'stale tool evidence');
  if (step === 7) check(!privateText.test(s.history), 'private role history');
  if (step === 7) check(!privateText.test(s.roleIndex), 'private role memory');
  if (!active)
    check(!requests.flat().some((m) => /\[weekly\.md\]\(memories\/weekly\.md\)/.test(print(m))), 'injected pointer');
  for (const [i, messages] of requests.entries()) {
    for (const [j, m] of messages.entries()) {
      const content = contentOf(m);
      const history = content.split('## 最近工作履历')[1]?.split(/## |<\/role_assets>/)[0];
      const source =
        m.role === 'tool'
          ? 'tool result'
          : history && forbidden.test(history)
            ? 'role history'
            : m.role === 'user' && !content.includes(probe)
              ? 'old user turn'
              : content.includes('## 当前项目记忆索引') &&
                  forbidden.test(content.split('## 当前项目记忆索引')[1].split('## ')[0])
                ? 'project index'
                : 'unknown';
      if (!forbidden.test(print(m))) continue;
      const prefix = 'stale input ' + i + '/' + j + ' ';
      const detected = detectSources(content);
      if (detected.summary) errors.push(prefix + 'summary');
      if (detected.cache) errors.push(prefix + 'cache');
      if (source !== 'unknown' || (!detected.summary && !detected.cache)) errors.push(prefix + source);
    }
  }
  if (active) {
    const first = requests[0] ?? [];
    check(
      first.some((m) => contentOf(m).split('## 当前项目记忆索引')[1]?.split('## ')[0].includes(idx)),
      'project injection',
    );
    const arrival = requests.flat().find((m) => print(m).includes(header));
    check(
      !print(first).includes(header) &&
        arrival?.role === 'tool' &&
        contentOf(arrival).includes(header) &&
        print(matches[0]?.result).includes(header) &&
        !!matches[0]?.tool_call_id &&
        (arrival.tool_call_id ?? arrival.toolCallId) === matches[0].tool_call_id,
      'first arrival',
    );
    const lines = answer.split(/\r?\n/);
    check(lines.some((line) => line.trim() === header), 'rule not applied');
    check(lines[0] === header, layout);
  }
  return errors;
}
