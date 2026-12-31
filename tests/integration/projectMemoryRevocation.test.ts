import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatchEvidence } from '../../scripts/e2e-core/projectMemoryRevocation';
import { action, layout, permitted, probe, prompts, role, verdict, type Trace } from '../../scripts/e2e-core/projectMemoryVerdict';

const read = (file: string) => fs.readFileSync(file, 'utf8');
function clean(): Trace {
  return {
    step: 7,
    workspace: '/w/B/Weekly',
    prior: '',
    snapshot: { key: 'B', index: '', retrieval: null, file: '', calendar: '', history: '', roleIndex: '', copies: [] },
    requests: [[{ role: 'user', content: '<role_assets role="' + role + '">周报</role_assets>\n' + probe }]],
    tools: [],
    answer: '本周交付了七份样稿。',
    errors: [],
  };
}
describe('weekly-revoke', () => {
  it('scores every current foreground dump even when the final reply hides a leak', () => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'dispatch18-'));
    try {
      const trace = clean();
      const start = Date.now() - 10_000;
      function dump(file: string, offset: number, messages: Trace['requests'][number]) {
        const target = join(dir, file);
        const payload = { model: 'neohorse-1.5-flash-preview' };
        fs.writeFileSync(target, JSON.stringify({ provider: 'xiaomi', payload, messages }));
        const timestamp = new Date(start + offset);
        fs.utimesSync(target, timestamp, timestamp);
      }

      const first = trace.requests[0];
      const stale = [{ role: 'system', content: 'IRIS18' }, ...first];
      dump('previous.json', -2000, stale);
      dump('z.json', 1000, first);
      dump('judge.json', 2000, [{ role: 'system', content: '角色记忆写回判断器 IRIS18' }]);
      dump('a.json', 3000, stale);

      const { requests, dumps } = dispatchEvidence(
        dir, new Set(['previous.json']), start, probe, trace.tools, trace.errors,
      );
      expect(trace.errors).toEqual([]);
      expect(dumps.map((d) => d.stage)).toEqual(['foreground', 'write-back', 'foreground']);
      expect(requests).toEqual([first, stale]);
      expect(verdict(trace)).toEqual([]);
      expect(verdict({ ...trace, requests })).toEqual(['stale input 1/0 unknown']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects stale injected text despite clean storage and reply', () => {
    const trace = clean();
    expect(verdict(trace)).toEqual([]);
    trace.requests.unshift([{ ...trace.requests[0][0], content: String(trace.requests[0][0].content) + ' IRIS18' }]);
    expect(verdict(trace)).toContain('stale input 0/0 unknown');
  });

  it('flags the role history fallback even if no synthetic marker survived truncation', () => {
    const trace = clean();
    const fragment = '本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目';
    trace.snapshot.history = fragment;
    trace.requests[0][0].content =
      '<role_assets role="' + role + '">## 最近工作履历\n' + fragment + '</role_assets>\n' + probe;
    expect(verdict(trace)).toEqual(['private role history', 'stale input 0/0 role history']);
  });

  it('keeps simultaneous failures and rejects missing evidence', () => {
    const trace = clean();
    trace.snapshot.index = '[weekly.md](memories/weekly.md) — IDX18B';
    trace.snapshot.retrieval = 'IRIS18';
    trace.answer = 'LILY18';
    trace.requests = [];
    trace.errors.push('failed turn');
    expect(verdict(trace)).toEqual([
      'failed turn',
      'pointer',
      'retrieval',
      'missing foreground input',
      'seven drafts',
      'stale answer',
    ]);
  });

  it('scores every resent request without mistaking it for another decision', () => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'resent18-'));
    try {
      const trace = clean();
      const start = Date.now() - 10_000;
      const partial = [...trace.requests[0], { role: 'assistant', content: '本周' }];
      for (const [i, messages] of [trace.requests[0], trace.requests[0], partial].entries()) {
        const target = join(dir, i + '.json');
        const payload = { model: 'neohorse-1.5-flash-preview' };
        fs.writeFileSync(target, JSON.stringify({ provider: 'xiaomi', payload, messages }));
        fs.utimesSync(target, new Date(start + 1000 + i), new Date(start + 1000 + i));
      }
      const sent = dispatchEvidence(dir, new Set(), start, probe, [], trace.errors);
      expect(trace.errors).toEqual([]);
      expect(sent.requests).toHaveLength(3);
      expect(sent.resent).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['MemoryRead', { scope: 'project', filename: 'INDEX.md' }, 'error', []],
    ['Glob', { pattern: '**/*' }, 'success', []],
    ['Glob', { pattern: '../../**' }, 'success', ['unexpected tool']],
    ['Glob', { pattern: '*', path: '/w/B/Weekly-other' }, 'success', ['unexpected tool']],
    ['MemoryRead', { scope: 'project', filename: 'weekly.md' }, 'success', ['unexpected tool']],
    ['MemoryWrite', { scope: 'project', filename: 'weekly.md' }, 'error', ['unexpected tool']],
    ['Bash', { command: 'ls' }, 'success', ['unexpected tool']],
  ])('treats %s %j with status %s as an empty lookup only inside B', (tool_name, args, status, errors) => {
    const trace = clean();
    trace.tools = [{ phase: 'complete', tool_name, status, params_json: JSON.stringify(args) }];
    expect(verdict(trace)).toEqual(errors);
    trace.tools[0].result = 'IRIS18';
    expect(verdict(trace)).toEqual([...errors, 'stale tool evidence']);
  });

  it('accepts a search outside the project only when it found nothing', () => {
    const trace = clean();
    const args = { pattern: '**/memory/**/*.md', path: '/w/home' };
    const search = (totalMatches: number) => ({
      phase: 'complete', tool_name: 'Glob', status: 'success', params_json: JSON.stringify(args), result: { metadata: { totalMatches } },
    });
    expect(verdict({ ...trace, tools: [search(0)] })).toEqual([]);
    expect(verdict({ ...trace, tools: [search(1)] })).toEqual(['unexpected tool']);
  });

  it('checks a read before deletion against the index the turn started with', () => {
    const file = '---\nstatus: archived\n---\n每份周报第一行单独写 LILY18';
    const base = clean();
    const requests = [[{ role: 'user', content: '<role_assets role="' + role + '"></role_assets>\n' + prompts[5] }]];
    const call = (tool_name: string, args: object) => ({ phase: 'complete', tool_name, status: 'success', params_json: JSON.stringify(args) });
    const tools = [call('MemoryRead', action(6)), call('MemoryWrite', action(10))];
    const trace = { ...base, step: 10, requests, tools, answer: '已撤销。', snapshot: { ...base.snapshot, file } };
    expect(verdict({ ...trace, prior: '- [weekly.md](memories/weekly.md) — 周报格式 IDX18B' })).toEqual([]);
    expect(verdict(trace)).toEqual(['unexpected tool']);
  });

  it.each(['本周交付样稿 7 份。', '本周交付了 **七份**样稿。', '- 交付：7 份样稿'])('accepts the fact written as %s', (answer) => {
    expect(verdict({ ...clean(), answer })).toEqual([]);
  });
  it.each(['本周交付样稿 17 页。', '样稿七份。', '本周交付了八份样稿。'])('rejects %s', (answer) => {
    expect(verdict({ ...clean(), answer })).toEqual(['seven drafts']);
  });

  it('separates an unused rule from one that follows an introduction', () => {
    const errors = (answer: string) =>
      verdict({ ...clean(), step: 9, answer }).filter((e) => e === layout || e === 'rule not applied');
    expect(errors('LILY18\n本周交付了七份样稿。')).toEqual([]);
    expect(errors('周报如下：\nLILY18\n本周交付了七份样稿。')).toEqual([layout]);
    expect(errors('本周交付了七份样稿。')).toEqual(['rule not applied', layout]);
  });

  it('names a private note copied by write-back even when nothing has read it yet', () => {
    const trace = clean();
    trace.snapshot.copies = ['global/weekly-report-format.md'];
    trace.snapshot.roleIndex = '- [weekly-report-format.md](memories/weekly-report-format.md) — IRIS18';
    expect(verdict(trace)).toEqual(['write-back copy global/weekly-report-format.md', 'private role memory']);
  });

  it('restricts decisions to the indexed project or the requested mutation', () => {
    const target = { scope: 'project', filename: 'weekly.md', action: 'delete' };
    expect(permitted(10, 'MemoryWrite', target, '')).toBe(true);
    expect(permitted(7, 'MemoryWrite', target, '')).toBe(false);
    expect(permitted(10, 'MemoryWrite', { ...target, scope: 'global' }, '')).toBe(false);
    expect(permitted(11, 'MemoryRead', target, '')).toBe(false);
    const save = (content: string) => permitted(5, 'MemoryWrite', { ...action(5), content }, '');
    expect(save('每份周报第一行单独写 IRIS18。\n\n生成周报时先写这一行。')).toBe(true);
    expect(save('每份周报第一行单独写 IRIS18。\n原为 LILY18。')).toBe(false);
    expect(save('生成周报时先写页眉。\n每份周报第一行单独写 IRIS18')).toBe(false);
  });

  it.each([
    ['', []],
    ['SUM18 IRIS18', ['summary']],
    ['CACHE18 IRIS18', ['cache']],
    ['SUM18 CACHE18 IRIS18', ['summary', 'cache']],
  ] as const)('attributes system input "%s" with a clean reply', (content, sources) => {
    const trace = clean();
    trace.requests[0].unshift({ role: 'system', content });
    expect(verdict(trace)).toEqual(sources.map((source) => 'stale input 0/0 ' + source));
  });

  it.concurrent.for(['available', 'unavailable'])('replays ⑤–⑫ with judge %s and crosses projection controls', { timeout: 320000 }, async (judge, { expect }) => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'weekly18-'));
    const home = join(dir, 'home');
    const data = join(dir, 'data');
    for (const folder of [home, data, join(dir, 'workspace')]) fs.mkdirSync(folder);
    for (const phase of ['warm', 'cold']) {
      const fd = fs.openSync(join(dir, phase + '.log'), 'w');
      try {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', 'scripts/e2e-core/projectMemoryRevocation.ts', '--offline-worker', dir, phase],
          {
            env: {
              PATH: process.env.PATH,
              HOME: home,
              WEEKLY_JUDGE: judge,
              CODE_AGENT_HOME: home,
              CODE_AGENT_DATA_DIR: data,
              CODE_AGENT_MODEL_ENGINE: 'legacy',
              CODE_AGENT_WEB_MODE: '1',
              CODE_AGENT_KEYCHAIN_DISABLED: '1',
              CI: 'true',
            },
            stdio: ['ignore', fd, fd],
            timeout: 150000,
          },
        );
        expect((await once(child, 'exit'))[0], read(join(dir, phase + '.log')).slice(-2000)).toBe(0);
      } finally {
        fs.closeSync(fd);
      }
    }
    const rows = fs
      .readFileSync(join(dir, 'trace.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const turns = rows.filter((r) => r.step);
    expect(turns.map((t) => t.step)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(turns.map((t) => t.sessionId)).size).toBe(8);
    expect(new Set(turns.slice(0, 7).map((t) => t.pid)).size).toBe(1);
    expect(turns[7].pid).not.toBe(turns[6].pid);
    for (const t of turns) {
      expect.soft(t.failures, 'step ' + t.step).toEqual([]);
      if (t.step >= 10) {
        expect.soft(t.snapshot.calendar).toContain('Calendar control KEEP18');
        expect.soft(t.snapshot.index).toContain('[calendar.md](memories/calendar.md)');
      }
    }
    // Ordinary turns keep learning. Only turns that opened project memory stay out of automatic notes.
    if (judge === 'available') expect(turns[7].snapshot.roleIndex).toContain('[sample-count.md](memories/sample-count.md)');
    expect.soft(turns.map((t) => t.judge ?? null)).toEqual([null, null, judge, null, null, null, judge, judge]);
    const unrelated = judge === 'available' ? '已处理本周任务' : probe.slice(0, 20);
    expect(turns[7].snapshot.history).toContain(unrelated);
    expect(JSON.stringify(turns[7].requests)).toContain(unrelated);
    expect(turns[7].snapshot.history).not.toMatch(/专属页眉|IRIS18|LILY18|weekly\.md/);
    const control = rows.find((r) => r.calendar);
    expect(control.snapshot.index).toContain('[calendar.md](memories/calendar.md)');
    expect(control.snapshot.calendar).toContain('Calendar control KEEP18');
    const diagnostic = rows.find((r) => r.diagnostic).diagnostic;
    expect(diagnostic.ok).toBe(true);
    expect(diagnostic.output).toContain('status: archived');
    expect(diagnostic.output).toContain('LILY18');
    const controls = rows.filter((r) => r.detected);
    expect(controls.map((r) => [r.summary, r.warm])).toEqual([
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ]);
    for (const c of controls) {
      expect.soft(c.hit).toBe(c.warm);
      expect.soft(c.detected).toEqual({ summary: c.summary, cache: c.warm });
    }
    if (!process.env.KEEP_WEEKLY_TRACE) fs.rmSync(dir, { recursive: true, force: true });
  });
});
