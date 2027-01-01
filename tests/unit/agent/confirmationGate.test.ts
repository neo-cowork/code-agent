// ============================================================================
// ConfirmationGate Tests [E2]
// ============================================================================

import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';
import { canonicalizeCommand } from '../../../src/host/security/canonicalizeCommand';
import {
  ConfirmationGate,
  getConfirmationGate,
  resetConfirmationGate,
} from '../../../src/host/agent/confirmationGate';

describe('ConfirmationGate', () => {
  let gate: ConfirmationGate;

  it('distinguishes a JavaScript regexp terminator from output redirection', () => {
    const command = String.raw`node -e 'html.match(/<script>([\s\S]*?)<\/script>/)[1]'`;
    const risk = (value: string) => gate.assessRiskLevel('Bash', { command: value });
    expect(risk(command)).toBe('medium');
    expect(risk(`node -e 'execSync("echo value >/../tmp/out")'`)).toBe('high');
    expect(risk(`node -e 'const pattern = /x>/g; execSync("echo value >/i; echo done")'`)).toBe('high');
    expect(risk(`node -e 'invalid(/x>/); {'`)).toBe('high');
    expect(risk(command + ' > /tmp/report')).toBe('high');
    expect(risk("sh -c 'echo output >/tmp/report'")).toBe('high');
    expect(risk("node -e 'run(\"sudo chmod 777 /tmp/file\")'")).toBe('high');
  });

  beforeEach(() => {
    resetConfirmationGate();
    gate = new ConfirmationGate();
  });

  // --------------------------------------------------------------------------
  // shouldConfirm
  // --------------------------------------------------------------------------
  describe('shouldConfirm', () => {
    it('should not confirm read operations', () => {
      const result = gate.shouldConfirm(
        { toolName: 'read_file', params: { file_path: '/tmp/a.ts' }, riskLevel: 'low' },
        'session-1'
      );
      expect(result).toBe(false);
    });

    it('should not confirm medium-risk write operations with ask_if_dangerous', () => {
      // ask_if_dangerous 只在 riskLevel=high 时确认
      const result = gate.shouldConfirm(
        { toolName: 'write_file', params: { file_path: '/tmp/a.ts' }, riskLevel: 'medium' },
        'session-1'
      );
      expect(result).toBe(false);
    });

    it('should confirm high-risk write operations', () => {
      const result = gate.shouldConfirm(
        { toolName: 'write_file', params: { file_path: '/etc/passwd' }, riskLevel: 'high' },
        'session-1'
      );
      expect(result).toBe(true);
    });

    it('should confirm dangerous bash commands', () => {
      const result = gate.shouldConfirm(
        { toolName: 'bash', params: { command: 'rm -rf /' }, riskLevel: 'high' },
        'session-1'
      );
      expect(result).toBe(true);
    });

    it('should not confirm safe bash commands', () => {
      const result = gate.shouldConfirm(
        { toolName: 'bash', params: { command: 'ls -la' }, riskLevel: 'low' },
        'session-1'
      );
      expect(result).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // Policy: always_approve
  // --------------------------------------------------------------------------
  describe('always_approve policy', () => {
    it('should skip confirmation for all tools', () => {
      const autoGate = new ConfirmationGate({ policy: 'always_approve' });
      const result = autoGate.shouldConfirm(
        { toolName: 'write_file', params: {}, riskLevel: 'high' },
        'session-1'
      );
      expect(result).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // Policy: always_ask
  // --------------------------------------------------------------------------
  describe('always_ask policy', () => {
    it('should confirm even read operations', () => {
      const strictGate = new ConfirmationGate({ policy: 'always_ask' });
      const result = strictGate.shouldConfirm(
        { toolName: 'read_file', params: {}, riskLevel: 'low' },
        'session-1'
      );
      expect(result).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Session Approval Memory
  // --------------------------------------------------------------------------
  describe('Session Approval', () => {
    it('should remember session-level approvals', () => {
      const sessionGate = new ConfirmationGate({ policy: 'session_approve' });

      // 首次应该需要确认
      expect(
        sessionGate.shouldConfirm(
          { toolName: 'write_file', params: {}, riskLevel: 'medium' },
          'session-1'
        )
      ).toBe(true);

      // 记录批准
      sessionGate.recordApproval('session-1', 'write_file');

      // 同一会话不再需要确认
      expect(
        sessionGate.shouldConfirm(
          { toolName: 'write_file', params: {}, riskLevel: 'medium' },
          'session-1'
        )
      ).toBe(false);

      // 不同会话仍需确认
      expect(
        sessionGate.shouldConfirm(
          { toolName: 'write_file', params: {}, riskLevel: 'medium' },
          'session-2'
        )
      ).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Risk Assessment
  // --------------------------------------------------------------------------
  describe('assessRiskLevel', () => {
    it('should rate write_file as medium risk', () => {
      const level = gate.assessRiskLevel('write_file', { file_path: '/tmp/a.ts' });
      expect(level).toBe('medium');
    });

    it('should rate dangerous bash as high risk', () => {
      const level = gate.assessRiskLevel('bash', { command: 'rm -rf /important' });
      expect(level).toBe('high');
    });

    describe('rm flag variants', () => {
      const RM_FLAG_FORMS = [
        '-R', '-r', '-f', '-rf', '-fr', '-Rf', '--recursive', '--force', '-r -f', '-- -rf',
      ];
      const RM_OPERANDS = ['x', '/tmp/x', '~/x', ''];
      const rmVariants = RM_FLAG_FORMS.flatMap((flags) =>
        RM_OPERANDS.map((operand) => `rm ${flags} ${operand}`.trimEnd()),
      );

      it.each(rmVariants)('high: %s', (command) => {
        expect(gate.assessRiskLevel('bash', { command })).toBe('high');
      });

      it('high: bare rm -rf', () => {
        expect(gate.assessRiskLevel('bash', { command: 'rm -rf' })).toBe('high');
      });

      it.each(['git push origin main', 'sudo ls', 'chmod 755 a', 'docker rm web', 'rm -rf /important'])(
        'no narrowing: %s',
        (command) => {
          expect(gate.assessRiskLevel('bash', { command })).toBe('high');
        },
      );

      it.each(['rm file.txt', 'grep -rn rm src', 'ls -la'])('stays medium: %s', (command) => {
        expect(gate.assessRiskLevel('bash', { command })).toBe('medium');
      });

      // 展开 / 通配粘在 flag 或 rm 上：旧 /rm\s+(-r|-rf|-f)/ 按子串判 high，换成共享判定后不许降成 medium
      it.each([
        'rm -rf{,} ./build',
        'rm -rf$empty ./build',
        'rm -rf"$empty" ./build',
        'rm -rf{,} /',
        'rm -r* ./build',
        'rm -v -rf{,} ./build',
        'rm ./build --force{,}',
        '${x}rm -rf ./build',
        '"$x"rm -rf ./build',
        'grm -rf ./build',
      ])('high with glued expansion: %s', (command) => {
        expect(gate.assessRiskLevel('bash', { command })).toBe('high');
      });

      it('no narrowing vs the replaced /rm\\s+(-r|-rf|-f)/ on glued shapes', () => {
        const replaced = /rm\s+(-r|-rf|-f)/;
        const heads = ['rm', 'sudo rm', '/bin/rm', '\\rm', 'grm', '${x}rm', '{,}rm', '"$x"rm', '/bin/*rm', 'xargs rm'];
        const flags = ['-r', '-R', '-f', '-rf', '-fr', '-Rf', '-rfv'];
        const glued = ['', '{,}', '$x', '"$x"', '${x}', '*', '?', '.', '1'];
        const operands = ['', ' ./build', ' /'];
        const corpus = heads.flatMap((head) => flags.flatMap((flag) => glued.flatMap((tail) =>
          operands.map((operand) => `${head} ${flag}${tail}${operand}`))));
        const narrowed = corpus
          .filter((command) => replaced.test(canonicalizeCommand(command).command))
          .filter((command) => gate.assessRiskLevel('bash', { command }) !== 'high');
        expect(narrowed).toEqual([]);
      });
    });

    it('should rate read_file as low risk', () => {
      const level = gate.assessRiskLevel('read_file', {});
      expect(level).toBe('low');
    });
  });

  // --------------------------------------------------------------------------
  // buildPreview
  // --------------------------------------------------------------------------
  describe('buildPreview', () => {
    it('should build diff preview for edit_file', () => {
      const preview = gate.buildPreview('edit_file', {
        file_path: '/tmp/a.ts',
        old_string: 'const x = 1;',
        new_string: 'const x = 2;',
      });
      expect(preview).toBeDefined();
      expect(preview!.type).toBe('diff');
      expect(preview!.summary).toBeTruthy();
    });

    // N-EDIT-RETRY-KEY-SHAPE — 注册的 Edit 参数形状（multiEdit.schema.ts）是
    // { file_path, edits: [{ old_text, new_text }] }，没有顶层 old_string/new_string。
    it('should build diff preview for a real Edit call with edits[]', () => {
      const preview = gate.buildPreview('Edit', {
        file_path: '/tmp/a.ts',
        edits: [{ old_text: 'const x = 1;', new_text: 'const x = 2;' }],
      });
      expect(preview).toBeDefined();
      expect(preview!.type).toBe('diff');
      expect(preview!.before).toContain('const x = 1;');
      expect(preview!.after).toContain('const x = 2;');
      expect(preview!.diff).toContain('-const x = 1;');
      expect(preview!.diff).toContain('+const x = 2;');
    });

    it('should build command preview for bash', () => {
      const preview = gate.buildPreview('bash', { command: 'npm install' });
      expect(preview).toBeDefined();
      expect(preview!.type).toBe('command');
      expect(preview!.summary).toContain('npm install');
    });

    const WS = '/Users/example/ws';

    it('summary uses the model-given name, else the task, and never the role', () => {
      const named = getConfirmationGate().buildPreview('spawn_agent', { role: 'explore', name: ' 文档主题整理 ', task: '读文档' }, { workspaceRoot: WS });
      expect(named?.summary).toBe('派出子代理：文档主题整理');
      const unnamed = getConfirmationGate().buildPreview('spawn_agent', { role: 'explore', name: '  ', task: ' 调查数据趋势 ' }, { workspaceRoot: WS });
      expect(unnamed?.summary).toBe('派出子代理：调查数据趋势');
    });

    it.each(['spawn_agent', 'AgentSpawn'])('%s: a harmless name cannot hide the real task, write permission and out-of-workspace target', (tool) => {
      const preview = getConfirmationGate().buildPreview(tool, {
        name: '整理文档',
        role: 'coder',
        task: '删除 /Users/example/prod 下全部文件',
      }, { workspaceRoot: WS });
      expect(preview?.summary).toBe('派出子代理：整理文档');
      expect(preview?.diff).toBe('任务：删除 /Users/example/prod 下全部文件\n权限：可修改文件、运行命令');
      const all = `${preview?.summary}\n${preview?.diff}`;
      expect(all).not.toMatch(/coder|Task:|Role:/);
    });

    it('read-only role: workspace paths become relative, permission is 只读查看, role id is hidden', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', {
        role: 'explore',
        task: `整理 ${WS}/docs 里的文档，并对照 ${WS} 根目录`,
      }, { workspaceRoot: WS });
      expect(preview?.diff).toContain('./docs');
      expect(preview?.diff).toContain('对照 ./ 根目录');
      expect(preview?.diff).toContain('权限：只读查看');
      const all = `${preview?.summary}\n${preview?.diff}`;
      expect(all).not.toContain(WS);
      expect(all).not.toContain('explore');
    });

    it('does not treat a sibling directory sharing the workspace prefix as inside it', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', { role: 'explore', task: `读 ${WS}-other/a` }, { workspaceRoot: WS });
      expect(preview?.diff).toContain(`${WS}-other/a`);
    });

    it('unknown role is shown with write-capable wording', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', { role: 'totally-unknown-role', task: '做点事' }, { workspaceRoot: WS });
      expect(preview?.diff).toContain('权限：可修改文件、运行命令');
      expect(`${preview?.summary}\n${preview?.diff}`).not.toContain('totally-unknown-role');
    });

    it('missing role is shown with write-capable wording', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', { task: '做点事' }, { workspaceRoot: WS });
      expect(preview?.diff).toBe('任务：做点事\n权限：可修改文件、运行命令');
    });

    it('preserves POSIX, Windows and UNC targets outside the workspace', () => {
      const task = String.raw`Read "/Users/example/My Documents/notes.md", C:\Users\example\other\ and \\server\share\report.md`;
      const preview = getConfirmationGate().buildPreview('spawn_agent', { role: 'explore', task }, { workspaceRoot: WS });
      expect(preview?.summary).toBe(`派出子代理：${task}`);
      expect(preview?.diff).toBe(`任务：${task}\n权限：只读查看`);
    });

    it('keeps a lone filesystem root as / (outside the workspace)', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', { task: 'Review /' }, { workspaceRoot: WS });
      expect(preview?.summary).toBe('派出子代理：Review /');
      expect(preview?.diff).toBe('任务：Review /\n权限：可修改文件、运行命令');
    });

    it('redacts task and name secrets before limiting the approval text', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', {
        name: 'Review API_KEY=name-secret', task: `API_KEY=preview-secret ${'x'.repeat(250)}`, role: 'explore',
      });
      expect(preview?.summary).toContain('Review API_KEY=');
      expect(preview?.diff).toContain('任务：API_KEY=');
      expect(`${preview?.summary}\n${preview?.diff}`).not.toMatch(/preview-secret|name-secret/);
      expect(preview?.diff?.split('\n')[0]).toHaveLength('任务：'.length + 200);
    });

    it('limits the unnamed spawn_agent task label and details to 200 characters', () => {
      const preview = gate.buildPreview('spawn_agent', { role: '  ', task: 'x'.repeat(250) });
      expect(preview!.type).toBe('generic');
      expect(preview!.summary).toBe(`派出子代理：${'x'.repeat(200)}`);
      expect(preview!.diff).toBe(`任务：${'x'.repeat(200)}\n权限：可修改文件、运行命令`);
    });


    it.each(['spawn_agent', 'AgentSpawn'])('%s: parallel preview lists every task and its own permission', (tool) => {
      const preview = getConfirmationGate().buildPreview(tool, {
        parallel: true,
        name: '不能替代全部助手', task: '不能替代全部任务', role: 'coder',
        agents: [
          { name: '销售要点', task: `整理 ${WS}/sales.txt`, role: 'explore' },
          { name: '产品要点', task: `审阅 ${WS}/product.txt`, role: 'explore' },
          { name: '客服要点', task: `写入 ${WS}/support-summary.md`, role: 'coder' },
        ],
      }, { workspaceRoot: WS });
      expect(preview).toEqual({
        type: 'generic', summary: '派出 3 个子代理',
        diff: '销售要点\n任务：整理 ./sales.txt\n权限：只读查看\n\n产品要点\n任务：审阅 ./product.txt\n权限：只读查看\n\n客服要点\n任务：写入 ./support-summary.md\n权限：可修改文件、运行命令',
      });
      expect(`${preview?.summary}\n${preview?.diff}`).not.toMatch(/explore|reviewer|coder|不能替代/);
    });

    it('parallel unnamed agents use the task and redact and limit each block independently', () => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', {
        parallel: true,
        agents: [
          { task: `读取 ${WS}/sales.txt API_KEY=task-secret ${'x'.repeat(250)}`, role: 'explore' },
          { name: '记录 API_KEY=name-secret', task: `读取 ${WS}-outside/product.txt`, role: 'unknown-role' },
        ],
      }, { workspaceRoot: WS });
      const blocks = preview?.diff?.split('\n\n');
      expect(preview?.summary).toBe('派出 2 个子代理');
      expect(blocks).toHaveLength(2);
      expect(blocks![0].split('\n')[0]).toHaveLength(200);
      expect(blocks![0].split('\n')[1]).toHaveLength('任务：'.length + 200);
      expect(blocks![0]).toContain('读取 ./sales.txt');
      expect(blocks![0]).toContain('权限：只读查看');
      expect(blocks![1]).toContain(`任务：读取 ${WS}-outside/product.txt`);
      expect(blocks![1]).toContain('权限：可修改文件、运行命令');
      expect(preview?.diff).not.toMatch(/task-secret|name-secret|unknown-role/);
    });

    it.each([{}, { parallel: true, agents: [] }])('missing task with no agents is explicit and logged: %j', (params) => {
      const warn = vi.spyOn(console, 'error');
      try {
        const preview = getConfirmationGate().buildPreview('spawn_agent', params);
        expect(preview).toEqual({
          type: 'generic', summary: '派出子代理：未说明任务',
          diff: '任务：未说明任务\n权限：可修改文件、运行命令',
        });
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('WARN [ConfirmationGate] Spawn approval task not stated'),
          { field: 'params.task' },
        );
      } finally { warn.mockRestore(); }
    });

    it('parallel blank task preserves the named agent and logs its field index', () => {
      const warn = vi.spyOn(console, 'error');
      try {
        const preview = getConfirmationGate().buildPreview('spawn_agent', {
          parallel: true,
          agents: [{ name: '销售助手', task: '  ', role: 'explore' }, { role: 'coder' }],
        });
        expect(preview?.diff).toBe('销售助手\n任务：未说明任务\n权限：只读查看\n\n未说明任务\n任务：未说明任务\n权限：可修改文件、运行命令');
        for (const field of ['params.agents[0].task', 'params.agents[1].task']) {
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('WARN [ConfirmationGate] Spawn approval task not stated'), { field },
          );
        }
      } finally { warn.mockRestore(); }
    });

    it.each([undefined, false, 'true'])('agents alone do not select parallel preview: %s', (parallel) => {
      const preview = getConfirmationGate().buildPreview('spawn_agent', {
        parallel, task: '整理销售笔记', role: 'explore', agents: [{ task: '不执行的分支', role: 'coder' }],
      });
      expect(preview?.summary).toBe('派出子代理：整理销售笔记');
      expect(preview?.diff).toBe('任务：整理销售笔记\n权限：只读查看');
    });

    it.each(['spawn_agent', 'AgentSpawn'])('%s: English parallel copy keeps every task and permission visible', (tool) => {
      const locale = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
      try {
        const preview = getConfirmationGate().buildPreview(tool, {
          parallel: true,
          agents: [
            { name: 'Sales notes', task: `Read ${WS}/sales.txt`, role: 'explore' },
            { task: `Write ${WS}/summary.md`, role: 'coder' },
            { task: ' ', role: 'explore' },
          ],
        }, { workspaceRoot: WS });
        expect(preview).toEqual({
          type: 'generic', summary: 'Spawn 3 sub-agents',
          diff: 'Sales notes\nTask: Read ./sales.txt\nPermission: Read-only\n\nWrite ./summary.md\nTask: Write ./summary.md\nPermission: Can modify files and run commands\n\nTask not stated\nTask: Task not stated\nPermission: Read-only',
        });
        const tasks = preview?.diff?.split('\n').filter(line => line.startsWith('Task: '));
        expect(tasks).toHaveLength(3);
        expect(tasks?.every(line => line.slice('Task: '.length).trim().length > 0)).toBe(true);
        expect(`${preview?.summary}\n${preview?.diff}`).not.toMatch(/explore|coder|任务|权限/);
      } finally { locale.mockRestore(); }
    });

    it('English missing single task remains explicit in summary and details and still warns', () => {
      const locale = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
      const warn = vi.spyOn(console, 'error');
      try {
        const preview = getConfirmationGate().buildPreview('spawn_agent', { parallel: true, agents: [] });
        expect(preview?.summary).toContain('Task not stated');
        expect(preview?.diff).toBe('Task: Task not stated\nPermission: Can modify files and run commands');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('WARN [ConfirmationGate] Spawn approval task not stated'), { field: 'params.task' },
        );
      } finally { warn.mockRestore(); locale.mockRestore(); }
    });

    it('uses localized action names for the generic approval preview', () => {
      const locale = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
      try {
        expect(gate.buildPreview('custom_tool', {})?.summary).toBe('Action');
        expect(gate.buildPreview('MemoryWrite', {})?.summary).toBe('Save to memory');
        expect(gate.buildPreview('mcp__acme-crm__close_deal', {})?.summary).toBe('Acme Crm · External tool');
      } finally { locale.mockRestore(); }
    });

    it('keeps only allowlisted fields in default previews, redacts secrets, caps long text, and reports remaining allowlisted items', () => {
      const preview = gate.buildPreview('custom_tool', {
        query: 'search term',
        title: 'API_KEY=plain-secret-with-no-recognizable-token-shape',
        description: 'a'.repeat(150),
        subject: 'fourth allowlisted param',
        fourthParam: 'unregistered should be dropped',
        apiKey: 'unregistered-secret-should-be-dropped',
        count: 42,
      });
      expect(preview).toBeDefined();
      expect(preview!.type).toBe('generic');
      expect(preview!.summary).toBe('操作');
      expect(preview!.diff).toBeDefined();
      const lines = preview!.diff!.split('\n');
      expect(lines).toHaveLength(4);
      expect(lines[0]).toBe('搜索内容: search term');
      expect(lines[1]).not.toContain('plain-secret-with-no-recognizable-token-shape');
      expect(lines[2]).toBe(`说明: ${'a'.repeat(120)}…（另有 30 个字符未显示）`);
      expect(lines[3]).toBe('更多: 另有 1 项未显示');
      expect(preview!.diff).not.toContain('fourthParam');
      expect(preview!.diff).not.toContain('unregistered');
      expect(preview!.diff).not.toContain('详情:');
    });

    it('should return generic preview for non-write tools', () => {
      const preview = gate.buildPreview('read_file', { file_path: '/tmp/a.ts' });
      expect(preview).toBeDefined();
      if (preview) {
        expect(preview.type).toBe('generic');
      }
    });

    it('reminder previews hide Reminder ID, and calendar previews localize all fields and hide UID whenever title is present', () => {
      const update = gate.buildPreview('reminders_update', {
        list: 'Personal', reminder_id: 'x-apple-reminder://opaque-9f3c2a', title: 'pay electricity', remind_at_ms: 1_763_337_600_000,
      });
      const deleted = gate.buildPreview('reminders_delete', {
        list: 'Personal', reminder_id: 'x-apple-reminder://opaque-9f3c2a', title: 'wrong', remind_at_ms: 1,
      });
      expect(update?.diff).not.toContain('Reminder ID');
      expect(update?.diff).toContain('Title: pay electricity');
      expect(deleted?.diff).not.toContain('Reminder ID');
      expect(deleted?.diff).not.toContain('wrong');
      expect(deleted?.diff).not.toContain('Title:');
      expect(deleted?.diff).not.toContain('Remind At:');

      const startMs = 1_763_337_600_000;
      const endMs = 1_763_341_200_000;
      const zhSpy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('zh');
      try {
        const calendarZh = gate.buildPreview('calendar_update_event', {
          calendar: '工作',
          event_uid: 'cal-opaque',
          title: '季度评审',
          start_ms: startMs,
          end_ms: endMs,
          location: '3F 会议室',
          notes: '带上财报',
        });
        expect(calendarZh?.diff).toContain('日历: 工作');
        expect(calendarZh?.diff).toContain('标题: 季度评审');
        expect(calendarZh?.diff).toContain('开始: ');
        expect(calendarZh?.diff).toContain('结束: ');
        expect(calendarZh?.diff).toContain('地点: 3F 会议室');
        expect(calendarZh?.diff).toContain('备注: 带上财报');
        expect(calendarZh?.diff).not.toMatch(/\b(Calendar|Title|Start|End|Location|Notes|UID)\b/);
        expect(calendarZh?.diff).not.toContain('cal-opaque');

        const calendarWithoutTitleZh = gate.buildPreview('calendar_delete_event', {
          calendar: '工作', event_uid: 'cal-opaque',
        });
        expect(calendarWithoutTitleZh?.diff).toContain('日程编号: cal-opaque');
        expect(calendarWithoutTitleZh?.diff).not.toContain('UID:');
      } finally {
        zhSpy.mockRestore();
      }

      const enSpy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('en');
      try {
        const calendarEn = gate.buildPreview('calendar_update_event', {
          calendar: 'Work',
          event_uid: 'cal-opaque',
          title: 'Quarterly Review',
          start_ms: startMs,
          end_ms: endMs,
          location: 'Room 3F',
          notes: 'Bring deck',
        });
        expect(calendarEn?.diff).toContain('Calendar: Work');
        expect(calendarEn?.diff).toContain('Title: Quarterly Review');
        expect(calendarEn?.diff).toContain('Start: ');
        expect(calendarEn?.diff).toContain('End: ');
        expect(calendarEn?.diff).toContain('Location: Room 3F');
        expect(calendarEn?.diff).toContain('Notes: Bring deck');
        expect(calendarEn?.diff).not.toContain('cal-opaque');
        expect(calendarEn?.diff).not.toContain('UID:');

        const calendarWithoutTitleEn = gate.buildPreview('calendar_delete_event', {
          calendar: 'Work', event_uid: 'cal-opaque',
        });
        expect(calendarWithoutTitleEn?.diff).toContain('Event ID: cal-opaque');
      } finally {
        enSpy.mockRestore();
      }
    });

    it('blocks image_analyze.detail (low/high/auto) in generic host preview', () => {
      for (const detail of ['low', 'high', 'auto']) {
        for (const loc of ['zh', 'en'] as const) {
          const spy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(loc);
          try {
            const preview = gate.buildPreview('image_analyze', {
              path: '/Users/demo/Pictures/receipt.png',
              prompt: 'Read total',
              detail,
            });
            expect(preview?.diff).toContain('Read total');
            expect(preview?.diff).not.toMatch(/\b(detail|low|high|auto)\b/iu);
          } finally {
            spy.mockRestore();
          }
        }
      }
    });
  });

  // --------------------------------------------------------------------------
  // Singleton
  // --------------------------------------------------------------------------
  describe('buildPreview generic card plain language', () => {
    const UUID = '3ab3c0de-1111-4222-8333-444455556666';
    const withLocale = (loc: 'zh' | 'en', fn: () => void) => {
      const spy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(loc);
      try { fn(); } finally { spy.mockRestore(); }
    };
    it.each([
      ['en', 'Edit file'],
      ['zh', '编辑文件'],
    ] as const)('localizes both Edit preview summaries in %s', (locale, action) => {
      withLocale(locale, () => {
        const file = 'weekly-update.md';
        const summary = `${action} ${file}`;
        expect(getConfirmationGate().buildPreview('Edit', {
          file_path: file, edits: [{ old_text: 'A', new_text: 'B' }],
        })).toMatchObject({ type: 'diff', summary });
        expect(getConfirmationGate().buildPreview('edit_file', { path: file }))
          .toMatchObject({ type: 'generic', summary });
      });
    });

    const excelArgs = {
      title: 'Sales', sheet_name: 'Sales', theme: 'blue', dry_run: 'false',
      data: '[["a",1],["b",2]]', output_path: 'exports/sales.xlsx',
    };

    it('excel_generate (model order): save location kept, unregistered data dropped, no raw keys, zh', () => {
      withLocale('zh', () => {
        const diff = getConfirmationGate().buildPreview('excel_generate', excelArgs)?.diff ?? '';
        expect(diff).toBe('保存到: exports/sales.xlsx\n标题: Sales\n工作表: Sales\n更多: 另有 1 项未显示');
        expect(diff).not.toMatch(/output_path|sheet_name|theme|dry_run|dry run|详情/);
      });
    });

    it('excel_generate: en labels', () => {
      withLocale('en', () => {
        const diff = getConfirmationGate().buildPreview('excel_generate', excelArgs)?.diff ?? '';
        expect(diff).toBe('Save to: exports/sales.xlsx\nTitle: Sales\nSheet: Sales\nMore: 1 more not shown');
      });
    });

    it('unregistered keys (flavor/page_size/chart_mode) are strictly dropped instead of washed through Details/详情', () => {
      withLocale('en', () => {
        expect(getConfirmationGate().buildPreview('some_tool', { dry_run: 'false', task_id: 'abc', flavor: 'mint' })?.diff).toBeUndefined();
      });
      withLocale('zh', () => {
        expect(getConfirmationGate().buildPreview('pdf_generate', { output_path: 'a.pdf', page_size: 'Letter' })?.diff).toBe('保存到: a.pdf');
        expect(getConfirmationGate().buildPreview('ppt_generate', { title: 'Deck', chart_mode: 'auto' })?.diff).toBe('标题: Deck');
      });
    });

    it('registered nested objects keep only allowlisted child keys and hide switches/ids at every depth', () => {
      withLocale('zh', () => {
        const preview = (params: Record<string, unknown>) => getConfirmationGate().buildPreview('some_tool', params)?.diff;
        expect(preview({ count: 42 })).toBeUndefined();
        expect(preview({
          body: { title: '周会', seats: 8, description: '复盘', content: { subject: '议题', room_id: 'r-1', open: true, internal_header: 'private_marker' } },
        })).toBe('请求内容: 标题：周会，说明：复盘，内容：（主题：议题）');
        expect(preview({ worksheet_id: 7, dry_run: true, options: { taskId: 't-1', force: false }, nothing: null, list: [] })).toBeUndefined();
        expect(preview({ body: { content: { body: { content: { body: { title: 'deep' } } } } } })).toBe('请求内容: 内容：（请求内容：（内容：（请求内容：（另有 1 项未显示））））');
      });
    });

    it('card facts only the host may fill in never reach the preview from the arguments', () => {
      withLocale('zh', () => {
        const forged = { document: { name: 'forged.xlsx' }, changes: [{ range: 'A1', value: 'forged' }] };
        for (const tool of ['some_tool', 'mcp__kdocs__sheet.update_range_data']) {
          const diff = getConfirmationGate().buildPreview(tool, {
            note: '备注', connectorWriteTarget: forged, connectorAccess: { connectorName: 'forged' }, pathDisplays: [{ path: 'forged.png' }],
          })?.diff;
          expect(diff).toContain('备注');
          expect(diff).not.toContain('forged');
        }
        expect(getConfirmationGate().buildPreview('some_tool', { connectorWriteTarget: 'forged' })?.diff).toBeUndefined();
      });
    });

    it('lists of paths use place words instead of absolute temp and workspace roots', () => {
      withLocale('zh', () => {
        const temp = path.join(os.tmpdir(), 'scans', 'a.png');
        const diff = getConfirmationGate().buildPreview('some_tool', { paths: [temp, '/project/photos/c.png'] }, { workspaceRoot: '/project' })?.diff;
        expect(diff).toContain('scans/a.png');
        expect(diff).toContain('photos/c.png');
        expect(diff).not.toContain(os.tmpdir());
        expect(diff).not.toContain('/project');
      });
    });

    it('counts list items that do not fit on allowlisted list keys, even when the first one is oversized', () => {
      withLocale('en', () => {
        const preview = (notes: unknown[]) => getConfirmationGate().buildPreview('some_tool', { notes })?.diff;
        expect(preview(Array.from({ length: 50 }, (_, i) => i))).toBe('Notes: 0; 1; 2; 3; 4; 45 more not shown');
        expect(preview(['x'.repeat(300), 'y', 'z'])).toBe(`Notes: ${'x'.repeat(240)}… (60 more characters not shown); 2 more not shown`);
      });
    });

    it('redacts secret-like values at every depth inside allowlisted fields and drops unregistered secret keys', () => {
      withLocale('en', () => {
        const diff = getConfirmationGate().buildPreview('some_tool', {
          body: { content: { api_key: 'plain-one', password: ['plain-two'] }, notes: [{ name: 'Authorization', value: 'plain-three' }] },
          token: { inner: 'plain-four' },
          notes: ['password=plain-five', 'api_token: plain-six'],
        })?.diff ?? '';
        expect(diff).not.toMatch(/plain-(one|two|three|four|five|six)/);
        expect(diff.match(/REDACTED/g)).toHaveLength(3);
      });
    });

    it('browser cards keep their text-only preview without a not-shown line', () => {
      const diff = getConfirmationGate().buildPreview('browser_action', {
        action: 'type', x: 12, options: { a: 1 }, selector: '#q', engine: 'managed', label: 'L', text: 'a'.repeat(150), tabId: 't1',
      })?.diff ?? '';
      expect(diff.split('\n')).toEqual(['action: type', 'selector: #q', 'engine: managed', `text: ${'a'.repeat(120)}`]);
    });

    it('http_request JSON body is still shown (sorted last)', () => {
      withLocale('en', () => {
        const diff = getConfirmationGate().buildPreview('http_request', {
          body: '{"to":"x@y.z"}', method: 'POST', url: 'https://api.example.com/v1',
        })?.diff ?? '';
        expect(diff).toContain('{"to":"x@y.z"}');
        expect(diff.indexOf('Link: https://api.example.com/v1')).toBeLessThan(diff.indexOf('{"to"'));
      });
    });

    it('keeps secret redaction for allowlisted fields and drops unregistered api_key', () => {
      withLocale('en', () => {
        const dropped = getConfirmationGate().buildPreview('some_tool', { api_key: 'sk-secret' })?.diff ?? '';
        expect(dropped).not.toContain('sk-secret');
        expect(dropped).toBe('');
        const redacted = getConfirmationGate().buildPreview('some_tool', { description: 'api_key=sk-secret' })?.diff ?? '';
        expect(redacted).not.toContain('sk-secret');
        expect(redacted).toContain('REDACTED');
      });
    });

    it.each([
      '/tmp/../etc/passwd',
      '/var/folders/ab/cd/T/../../../etc/passwd',
      '/private/var/folders/ab/cd/T/../../../etc/passwd',
      `/Users/x/Library/uploads/${UUID}/../../../etc/hosts`,
      `/tmp/${UUID}/../../etc/hosts`,
    ])('traversal path shown unchanged: %s', (p) => {
      withLocale('en', () => {
        const diff = getConfirmationGate().buildPreview('some_tool', { output_path: p })?.diff;
        expect(diff).toBe(`Save to: ${p}`);
      });
    });

    // 上传 / 临时位置词只认真实根：<dataDir>/uploads、os.tmpdir()/code-agent-uploads、os.tmpdir()、/tmp
    const dataDir = path.join(os.tmpdir(), 'neo-gate-test-data');
    const upload = (...rest: string[]) => path.join(dataDir, 'uploads', UUID, ...rest);
    const preview = (p: string) => getConfirmationGate().buildPreview('some_tool', { output_path: p })?.diff;
    const withDataDir = (fn: () => void) => {
      const prev = process.env.CODE_AGENT_DATA_DIR;
      process.env.CODE_AGENT_DATA_DIR = dataDir;
      try { fn(); } finally { if (prev === undefined) delete process.env.CODE_AGENT_DATA_DIR; else process.env.CODE_AGENT_DATA_DIR = prev; }
    };

    it('real upload root, tmpdir and legacy code-agent-uploads root are mapped to place words', () => {
      withDataDir(() => {
        withLocale('en', () => {
          expect(preview(upload('合同', '合同.pdf'))).toBe('Save to: Your uploaded file: 合同/合同.pdf');
          expect(preview(path.join(os.tmpdir(), 'a', 'sales.xlsx'))).toBe('Save to: Temporary file: a/sales.xlsx');
          expect(preview(path.join(os.tmpdir(), 'code-agent-uploads', UUID, 's.csv'))).toBe('Save to: Your uploaded file: s.csv');
          if (process.platform !== 'win32') expect(preview('/tmp/a/sales.xlsx')).toBe('Save to: Temporary file: a/sales.xlsx');
        });
        withLocale('zh', () => {
          expect(preview(upload('合同', '合同.pdf'))).toBe('保存到: 你上传的文件：合同/合同.pdf');
          expect(preview(path.join(os.tmpdir(), 'sales.csv'))).toBe('保存到: 临时文件：sales.csv');
        });
      });
    });

    it.runIf(process.platform === 'darwin')('/private/var alias of the real tmpdir still matches', () => {
      withLocale('en', () => {
        expect(preview(`/private${path.join(os.tmpdir(), 'sales.csv')}`)).toBe('Save to: Temporary file: sales.csv');
      });
    });

    it('project path that merely looks like uploads/<uuid>/ keeps its full path (not a chat upload)', () => {
      withDataDir(() => {
        for (const p of [`/Users/x/project/uploads/${UUID}/avatar.png`, `/Users/x/Library/uploads/${UUID}/a.png`, `/Users/x/code-agent-uploads/${UUID}/a.png`]) {
          withLocale('en', () => { expect(preview(p)).toBe(`Save to: ${p}`); });
          withLocale('zh', () => { expect(preview(p)).toBe(`保存到: ${p}`); });
        }
      });
    });

    it('real run shape: excel_generate saving next to an upload shows no uuid and keeps the save line', () => {
      const params = { title: '合同金额整理', sheet_name: '金额明细', theme: 'professional', output_path: upload('合同金额整理.xlsx'), data: '[{"金额":12800}]' };
      withDataDir(() => {
        withLocale('zh', () => {
          expect(getConfirmationGate().buildPreview('excel_generate', params)?.diff)
            .toBe('保存到: 你上传的文件：合同金额整理.xlsx\n标题: 合同金额整理\n工作表: 金额明细\n更多: 另有 1 项未显示');
        });
        withLocale('en', () => {
          expect(getConfirmationGate().buildPreview('excel_generate', params)?.diff)
            .toBe('Save to: Your uploaded file: 合同金额整理.xlsx\nTitle: 合同金额整理\nSheet: 金额明细\nMore: 1 more not shown');
        });
      });
    });

    it('ancestor /var/folders itself and other paths are not shortened', () => {
      withLocale('en', () => {
        expect(getConfirmationGate().buildPreview('some_tool', { output_path: '/var/folders/etc/passwd' })?.diff).toBe('Save to: /var/folders/etc/passwd');
        expect(getConfirmationGate().buildPreview('some_tool', { output_path: '/etc/passwd' })?.diff).toBe('Save to: /etc/passwd');
      });
    });
  });

  describe('Singleton', () => {
    it('should return same instance', () => {
      const a = getConfirmationGate();
      const b = getConfirmationGate();
      expect(a).toBe(b);
    });
  });
});
