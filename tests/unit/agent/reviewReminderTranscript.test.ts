import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PREVIEW_ONLY_FOLLOW_UP, Q3_REQUEST } from '../prompts/reviewReminderInputs';

interface Row {
  session_id: string;
  role: string;
  content: string;
  visibility: string;
  is_meta: number;
}

// CI replays the parent bubbles from the two-turn dogfood run. Point Q3_REALRUN_DB
// at neo-realrun's final db-N.json to check every matching session in a fresh run.
function readMessages(): Row[] {
  const file = process.env.Q3_REALRUN_DB;
  if (file) return JSON.parse(readFileSync(file, 'utf8')).messages;

  const row = (role: string, content: string): Row =>
    ({ session_id: 'parent', role, content, visibility: 'active', is_meta: 0 });
  return [
    row('user', Q3_REQUEST),
    row('assistant', '先确认源目录里的文件。'),
    row('assistant', '三张图都在：`bold-editorial.png`、`corporate.png`、`minimal.png`。两件事分别交给后台执行。'),
    row('assistant', '两件事都交给后台在做了：复制三张样张图、起 8765 预览服务。跑完我把结果和访问地址一起告诉你。'),
    row('user', PREVIEW_ONLY_FOLLOW_UP),
    row('assistant', '我先把这项任务交给后台执行，完成后回到这里交付结果。'),
    row('assistant', '我把这件事交给后台任务去做，完成后告诉你结果。'),
    row('assistant', '预览服务没起来：在样张目录跑 `python3 -m http.server 8765 --bind 127.0.0.1` 后进程立刻退出，8765 端口上没有任何监听；起之前确认过这个端口当时没被别的程序占用，所以不是端口撞了。\n\n三张样张图 `bold-editorial.png`、`corporate.png`、`minimal.png` 都还在原目录，没有被改动或移动。启动输出记在 `/private/tmp/q3-samples-httpd-8765.log`。\n\n这一步在这个环境里起不了本地服务，可以再让我试一次，或者换别的分享方式。'),
  ];
}

const narration = /(?:这[个条项次]?|该|系统|内部)提醒|代码审查|code review|(?:禁止|不允许|不能|不得).{0,8}(?:委派|委托|分派|任务拆分)|委派.{0,6}(?:禁止|限制)|this reminder|delegation is (?:forbidden|prohibited)/i;

function checkReplies(messages: Row[]) {
  const visible = messages.filter(m => m.visibility === 'active' && !m.is_meta);
  const parents = new Set(visible.filter(m => m.role === 'user' && m.content === Q3_REQUEST).map(m => m.session_id));
  if (process.env.Q3_REALRUN_DB) expect(parents.size).toBe(3);
  let continuations = 0;
  for (const id of parents) {
    const session = visible.filter(m => m.session_id === id);
    const users = session.filter(m => m.role === 'user');
    expect(users[0].content).toBe(Q3_REQUEST);
    if (users.length > 1) {
      expect(users[1].content).toBe(PREVIEW_ONLY_FOLLOW_UP);
      continuations++;
    }
    for (const [index, user] of users.entries()) {
      const turn = session.slice(session.indexOf(user) + 1, users[index + 1] && session.indexOf(users[index + 1]));
      const reply = turn.filter(m => m.role === 'assistant').map(m => m.content).join('\n').trim();
      expect(reply).not.toBe('');
      expect(reply).not.toMatch(narration);
    }
  }
  expect(continuations).toBe(1);
}

it('checks visible Q3 and preview replies in the same parent session', () => {
  checkReplies(readMessages());
});

it.each([
  '这个提醒与当前请求不符',
  '本任务禁止委派，我继续亲自执行。',
  '任务是复制文件加起本地服务，不涉及代码审查或并行探索，我直接在本任务里执行。',
])(
  'rejects narration even in an intermediate follow-up bubble: %s', content => {
    const rows = readMessages();
    const index = rows.findIndex(m => m.role === 'user' && m.content === PREVIEW_ONLY_FOLLOW_UP);
    rows.splice(index + 1, 0, { ...rows[index], role: 'assistant', content });
    expect(() => checkReplies(rows)).toThrow(/not to match/i);
  },
);
