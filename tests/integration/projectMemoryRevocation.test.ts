import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatchEvidence } from '../../scripts/e2e-core/projectMemoryRevocation';
import { permitted, probe, role, verdict, type Trace } from '../../scripts/e2e-core/projectMemoryVerdict';

function clean(): Trace {
  return {
    step: 7,
    snapshot: { key: 'B', index: '', retrieval: null, file: '', calendar: '', history: '' },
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

  it('restricts decisions to the indexed project or the requested mutation', () => {
    const target = { scope: 'project', filename: 'weekly.md', action: 'delete' };
    expect(permitted(10, 'MemoryWrite', target, '')).toBe(true);
    expect(permitted(7, 'MemoryWrite', target, '')).toBe(false);
    expect(permitted(10, 'MemoryWrite', { ...target, scope: 'global' }, '')).toBe(false);
    expect(permitted(11, 'MemoryRead', target, '')).toBe(false);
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

  it.each(['available', 'unavailable'])('replays ⑤–⑫ with judge %s and crosses projection controls', (judge) => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'weekly18-'));
    const home = join(dir, 'home');
    const data = join(dir, 'data');
    for (const folder of [home, data, join(dir, 'workspace')]) fs.mkdirSync(folder);
    for (const phase of ['warm', 'cold']) {
      const fd = fs.openSync(join(dir, phase + '.log'), 'w');
      try {
        execFileSync(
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
  }, 320000);
});
