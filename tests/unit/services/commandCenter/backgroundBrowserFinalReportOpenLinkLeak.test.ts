import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import type { WorkspaceScope } from '../../../../src/shared/contract/project';
import type { TaskManager } from '../../../../src/host/task/TaskManager';

const harness = vi.hoisted(() => ({
  added: [] as Array<{ sessionId: string; message: Message }>,
  language: 'zh' as 'zh' | 'en',
  sessionWorkingDir: undefined as string | undefined,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (sessionId: string, message: Message) => {
      harness.added.push({ sessionId, message });
    },
    getMessages: async () => [],
    getSession: async () => (harness.sessionWorkingDir ? { id: 's-voice', workingDirectory: harness.sessionWorkingDir, messages: [] } : null),
  }),
}));

vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: harness.language } }) }),
}));

import { buildDelegatedTaskPrompt } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  buildSessionTaskResultMessage,
  clearSessionCommandTaskMarker,
  recoverInterruptedSessionCommandTasks,
  settleSessionCommandTaskMarkerForDeferredProjection,
} from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { projectVoiceTaskTerminalResult } from '../../../../src/host/services/voice/voiceTaskResultProjector';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { collectToolArtifactsFromMetadata } from '../../../../src/shared/contract/artifactBlob';
import { collectDeliverableFileArtifacts } from '../../../../src/host/tools/artifacts/collectDeliverableFileArtifacts';
import { adaptVisionLegacyResult } from '../../../../src/host/tools/modules/vision/resultMeta';

class FakeTaskManager extends EventEmitter {
  private readonly observers = new Set<(sessionId: string, event: AgentEvent, taskId?: string) => void>();

  observeAgentEvents(listener: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  emitAgent(sessionId: string, event: AgentEvent, taskId?: string): void {
    for (const observer of this.observers) observer(sessionId, event, taskId);
  }

  async startBackgroundTask(): Promise<void> {}
  async cancelBackgroundTask(): Promise<boolean> { return true; }
  getSessionState(): { status: 'idle' } { return { status: 'idle' }; }
  hasActivePrimaryRun(): boolean { return false; }
  emitAgentEventForSession(): void {}
  broadcastPersistedMessage(): void {}
}

function makeWorkspaceScope(root: string): WorkspaceScope {
  return {
    projectId: 'proj-bg-browser',
    primaryRoot: root,
    roots: [{ sourceId: 'src-1', path: root, access: 'read_write', role: 'primary' }],
    version: '1',
  };
}

describe('N-FIX-BG-BROWSER-FINAL-REPORT-OPEN-LINK-LEAK', () => {
  let workspaceDir: string;
  let dataDir: string;
  let previousDataDir: string | undefined;
  let fakeManager: FakeTaskManager;
  let center: SessionCommandCenter;

  beforeEach(() => {
    workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), 'bg-browser-leak-')));
    // Restart recovery reads and deletes every running marker under the data dir:
    // keep this suite's markers away from the real one and from concurrent suites.
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = mkdtempSync(join(tmpdir(), 'bg-browser-leak-data-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    harness.added = [];
    harness.language = 'zh';
    harness.sessionWorkingDir = undefined;
    resetBackgroundTaskLedgerForTest();
    fakeManager = new FakeTaskManager();
    center = new SessionCommandCenter(fakeManager as unknown as TaskManager, {
      wakeForegroundBrain: async () => {},
    });
  });

  afterEach(() => {
    center.dispose();
    resetBackgroundTaskLedgerForTest();
    rmSync(workspaceDir, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe('inline (!open) / (!preview) normalization in background task reports', () => {
    async function relay(conclusion: string) {
      const sessionId = 's-relay';
      const spawned = await center.spawn({
        sessionId, title: 'Trip summary', shortName: 'Trip', laneKey: 'trip', submissionKey: 'trip',
        prompt: 'Summarize trip notes.', workspaceScope: makeWorkspaceScope(workspaceDir),
      });
      expect(spawned.outcome).toBe('started');
      if (spawned.outcome !== 'started') throw new Error('Expected a new task');
      fakeManager.emit('task_completed', {
        type: 'task_completed', sessionId, data: { taskId: spawned.task.id, conclusion },
      });
      await vi.waitFor(() => expect(harness.added).toHaveLength(1));
      const row = harness.added[0].message;
      return {
        texts: [center.list(sessionId)[0].resultText, row.content, row.metadata?.backgroundTaskResult?.summary],
        ledger: getBackgroundTaskLedger().getTask(spawned.task.id)?.summary,
      };
    }

    it('relays plain choices and short paths while preserving file targets', async () => {
      const file = join(workspaceDir, 'trip (1).md');
      writeFileSync(file, '# Trip');
      const report = [
        '[Try it in a temp folder](!send) [Add](!add) [Ticket](!ticket)',
        join(workspaceDir, 'out', 'summary.md'), join(homedir(), 'Documents', 'x.md'), '/etc/hosts',
        `[${file}](!open:${file}) [Preview](!preview:${file})`,
      ];
      const { texts, ledger } = await relay(report.join(' '));
      const plain = `Try it in a temp folder Add Ticket ${join('out', 'summary.md')} ~${sep}${join('Documents', 'x.md')} /etc/hosts`;
      for (const text of texts) {
        expect(text).toContain(`${plain} [trip (1).md](!open:${file}) [Preview](!preview:${file})`);
        expect(text).not.toMatch(/\]\(!(send|add|ticket)\)/);
      }
      expect(ledger).toContain(`${plain} trip (1).md Preview`);
    });

    it('keeps an absolute destination when the file label itself supplied the target', async () => {
      const file = join(workspaceDir, 'trip.md');
      writeFileSync(file, '# Trip');
      const { texts } = await relay(`[${file}](!open)`);
      for (const text of texts) expect(text).toContain(`[trip.md](!open:${encodeURI(file)})`);
    });

    it('shortens standalone paths but leaves sibling prefixes, URLs and fenced examples intact', async () => {
      const example = `[Try](!send) ${workspaceDir}/demo`;
      const untouched = [
        `![slides](${workspaceDir}/slides/a(1).png) [doc](<${workspaceDir}/a b.md>)`,
        `${homedir()}-other/example`, `https://example.org${homedir()}/example`,
        `\`\`\`md\n${example}\n\`\`\``, `~~~md\n${example}\n~~~`,
      ].join('\n');
      const { texts } = await relay(`保存到：\`${join(workspaceDir, 'report.md')}\`\n${untouched}`);
      for (const text of texts) expect(text).toContain(`保存到：\`report.md\`\n${untouched}`);
    });

    it('normalizes non-path labels, real file paths, and URL targets in buildSessionTaskResultMessage (zh & en)', () => {
      const realReportPath = join(workspaceDir, 'signup-summary.md');
      writeFileSync(realReportPath, '# Confirmed\n');

      const zhRaw = [
        '报名表已提交。',
        'Screenshots: 填写时(!open), 结果页(!open)',
        'Bracketed non-path: [填写时](!open), [结果页](!preview)',
        'Real file: [signup-summary.md](!open) and bare signup-summary.md(!open)',
        'Page URLs: [http://127.0.0.1:18080/result.html](!open), [结果页](!open:http://127.0.0.1:18080/result.html)',
      ].join('\n');

      const zhMsg = buildSessionTaskResultMessage(
        { id: 'task-zh', shortName: '报名表', workingDirectory: workspaceDir },
        'completed',
        zhRaw,
        'msg-zh',
        'zh',
      );
      const zhSummary = zhMsg.metadata?.backgroundTaskResult?.summary ?? '';
      expect(zhMsg.content).toContain('[signup-summary.md](!open)');
      expect(zhSummary).toContain('Real file: [signup-summary.md](!open) and bare [signup-summary.md](!open)');
      expect(zhSummary).toContain('Screenshots: 填写时, 结果页');
      expect(zhSummary).toContain('Bracketed non-path: 填写时, 结果页');
      expect(zhSummary).toContain('Page URLs: http://127.0.0.1:18080/result.html, 结果页 (http://127.0.0.1:18080/result.html)');
      expect(zhSummary).not.toMatch(/填写时\]?\(!open|结果页\]?\(!(?:open|preview)|result\.html\]?\(!open/);
      expect(zhMsg.content).not.toMatch(/填写时\]?\(!open|结果页\]?\(!(?:open|preview)|result\.html\]?\(!open/);

      const enRaw = [
        'Form submitted successfully.',
        'Screenshots: while filling(!open), [result page](!open), [missing.png](!preview)',
        'Saved file: [signup-summary.md](!open)',
        'Confirmation page: [Result Page](!open:http://127.0.0.1:18080/result.html)',
      ].join('\n');

      const enMsg = buildSessionTaskResultMessage(
        { id: 'task-en', shortName: 'Signup', workingDirectory: workspaceDir },
        'completed',
        enRaw,
        'msg-en',
        'en',
      );
      const enSummary = enMsg.metadata?.backgroundTaskResult?.summary ?? '';
      expect(enMsg.content).toMatch(/^\[Task result\] Signup \| finished \| /);
      expect(enSummary).toContain('Screenshots: while filling, result page, missing.png');
      expect(enSummary).toContain('Saved file: [signup-summary.md](!open)');
      expect(enSummary).toContain('Confirmation page: Result Page (http://127.0.0.1:18080/result.html)');
      expect(enSummary).not.toMatch(/while filling\(!open|result page\]?\(!open|missing\.png\]?\(!preview|Result Page\]\(!open/);
    });

    it('settles through SessionCommandCenter without leaking (!open) to chat, expanded markdown, or plain-text ledger summary', async () => {
      harness.language = 'en';
      const realFile = join(workspaceDir, 'receipt.txt');
      writeFileSync(realFile, 'BD-2026-088');

      const spawned = await center.spawn({
        sessionId: 's-settle',
        title: 'Submit badminton form',
        shortName: 'Signup',
        laneKey: 'browser-form',
        submissionKey: 'sub-1',
        prompt: 'Submit the form in the background.',
        workspaceScope: makeWorkspaceScope(workspaceDir),
      });
      expect(spawned.outcome).toBe('started');
      if (spawned.outcome === 'requires_choice') return;

      fakeManager.emit('task_completed', {
        type: 'task_completed',
        sessionId: 's-settle',
        data: {
          taskId: spawned.task.id,
          conclusion: 'Done. Screenshots: while filling(!open), [result page](!open). Receipt: [receipt.txt](!open). URL: http://127.0.0.1:18080/result.html(!open)',
        },
      });

      await vi.waitFor(() => expect(harness.added).toHaveLength(1));
      const resultMsg = harness.added[0].message;
      expect(resultMsg.metadata?.backgroundTaskResult?.summary).toBe(
        'Done. Screenshots: while filling, result page. Receipt: [receipt.txt](!open). URL: http://127.0.0.1:18080/result.html',
      );

      const ledgerTask = getBackgroundTaskLedger().getTask(spawned.task.id);
      expect(ledgerTask?.metadata?.resultMarkdown).toBe(
        'Done. Screenshots: while filling, result page. Receipt: [receipt.txt](!open). URL: http://127.0.0.1:18080/result.html',
      );
      // Plain-text ledger summary must not contain raw (!open) even for existing files.
      expect(ledgerTask?.summary).not.toContain('!open');
      expect(ledgerTask?.summary).toContain('Receipt: receipt.txt.');
    });

    it('preserves relative real-file (!open) links in deferred restart recovery and voice task projection', async () => {
      const reportFile = join(workspaceDir, '报告.md');
      writeFileSync(reportFile, '# 纪要\n');

      const deferredTaskId = `deferred-task-${Date.now()}`;
      try {
        settleSessionCommandTaskMarkerForDeferredProjection({
          id: deferredTaskId,
          sessionId: 's-deferred',
          title: '整理报名报告',
          shortName: '报告',
          createdAt: Date.now() - 1000,
          status: 'completed',
          resultText: '已生成 [报告.md](!open)，核对页：填写时(!open)',
          summary: '已生成 报告.md',
          detail: '已生成 [报告.md](!open)，核对页：填写时(!open)',
          workspaceScope: makeWorkspaceScope(workspaceDir),
        });
        await recoverInterruptedSessionCommandTasks();
        expect(harness.added).toHaveLength(1);
        expect(harness.added[0].message.metadata?.backgroundTaskResult?.summary).toBe(
          '已生成 [报告.md](!open)，核对页：填写时',
        );
      } finally {
        clearSessionCommandTaskMarker(deferredTaskId);
      }

      harness.added = [];
      harness.sessionWorkingDir = workspaceDir;
      await projectVoiceTaskTerminalResult(
        's-voice',
        { id: 'voice-work-1', title: '整理报名报告', shortName: '报告', status: 'done' },
        'done',
        undefined,
        '已保存 [报告.md](!open)，截图：结果页(!open)',
      );
      expect(harness.added).toHaveLength(1);
      expect(harness.added[0].message.metadata?.backgroundTaskResult?.summary).toBe(
        '已保存 [报告.md](!open)，截图：结果页',
      );
    });
  });

  describe('background browser/computer screenshots role & deliverable filtering', () => {
    it('demotes unrequested background screenshots to role=material even when delegated plan mentions screenshots, keeping files on disk', async () => {
      const screenshotPath = join(workspaceDir, 'screenshot_1796022482371.png');
      writeFileSync(screenshotPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const originalUserRequest = 'In the background, fill this community badminton sign-up form with name Test User and phone 13800000000, submit it, visually verify the result page, then tell me how it went.';
      const draftedPlan = '1. Open form.\n2. Take a screenshot while filling.\n3. Take a screenshot of the result page as evidence.';

      const spawned = await center.spawn({
        sessionId: 's-unrequested',
        title: 'Fill badminton sign-up form',
        shortName: 'Signup',
        laneKey: 'browser-signup',
        submissionKey: 'signup-unrequested',
        prompt: buildDelegatedTaskPrompt(draftedPlan, originalUserRequest),
        workspaceScope: makeWorkspaceScope(workspaceDir),
        options: {
          mode: 'normal',
          browserShellDetourUserPrompt: originalUserRequest,
        },
      });
      expect(spawned.outcome).toBe('started');
      if (spawned.outcome === 'requires_choice') return;

      const adapted = await adaptVisionLegacyResult(
        {
          success: true,
          output: `Screenshot saved: ${screenshotPath}`,
          metadata: { path: screenshotPath },
        },
        {
          tool: 'Browser',
          args: { action: 'screenshot' },
          ctx: { sessionId: 's-unrequested', runId: spawned.task.id },
        },
      );

      expect(adapted.ok).toBe(true);
      if (!adapted.ok) return;
      const metaArtifacts = collectToolArtifactsFromMetadata(adapted.meta);
      expect(metaArtifacts).toHaveLength(1);
      expect(metaArtifacts[0]).toMatchObject({
        kind: 'image',
        role: 'material',
        sourceTool: 'Browser',
        label: 'screenshot_1796022482371.png',
      });
      expect(collectDeliverableFileArtifacts([{ toolCallId: 'c1', success: true, metadata: adapted.meta } as never])).toEqual([]);

      fakeManager.emitAgent('s-unrequested', {
        type: 'tool_call_end',
        data: { toolCallId: 'c1', success: true, output: adapted.output, metadata: adapted.meta },
      } as unknown as AgentEvent, spawned.task.id);

      fakeManager.emit('task_completed', {
        type: 'task_completed',
        sessionId: 's-unrequested',
        data: {
          taskId: spawned.task.id,
          conclusion: 'Form filled and submitted.',
          artifacts: metaArtifacts,
        },
      });

      await vi.waitFor(() => expect(harness.added).toHaveLength(1));
      expect(harness.added[0].message.metadata?.backgroundTaskResult?.artifacts).toBeUndefined();
      expect(getBackgroundTaskLedger().getTask(spawned.task.id)?.outputRefs ?? []).toEqual([]);
      expect(existsSync(screenshotPath)).toBe(true);
    });

    it('keeps background screenshots as deliverables when the original user request asks for a screenshot or evidence (en & zh)', async () => {
      for (const [idx, userRequest] of [
        'In the background, fill this sign-up form and keep a screenshot of the result page for me.',
        '在后台帮我填写报名表，提交后截个图留证。',
      ].entries()) {
        harness.added = [];
        const screenshotPath = join(workspaceDir, `screenshot_179602250446${idx}.png`);
        writeFileSync(screenshotPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

        const spawned = await center.spawn({
          sessionId: `s-requested-${idx}`,
          title: 'Fill form with screenshot',
          shortName: '报名截图',
          laneKey: `lane-${idx}`,
          submissionKey: `sub-req-${idx}`,
          prompt: buildDelegatedTaskPrompt('Fill form and take screenshot.', userRequest),
          workspaceScope: makeWorkspaceScope(workspaceDir),
          options: {
            mode: 'normal',
            browserShellDetourUserPrompt: userRequest,
          },
        });
        expect(spawned.outcome).toBe('started');
        if (spawned.outcome === 'requires_choice') return;

        const adapted = await adaptVisionLegacyResult(
          {
            success: true,
            output: `Screenshot saved: ${screenshotPath}`,
            metadata: { path: screenshotPath },
          },
          {
            tool: 'Browser',
            args: { action: 'screenshot' },
            ctx: { sessionId: `s-requested-${idx}`, runId: spawned.task.id },
          },
        );

        expect(adapted.ok).toBe(true);
        if (!adapted.ok) return;
        const deliverables = collectDeliverableFileArtifacts([
          { toolCallId: `c-req-${idx}`, success: true, metadata: adapted.meta } as never,
        ]);
        expect(deliverables).toHaveLength(1);
        expect(deliverables[0]).toMatchObject({ role: 'deliverable', path: screenshotPath });

        fakeManager.emitAgent(`s-requested-${idx}`, {
          type: 'tool_call_end',
          data: { toolCallId: `c-req-${idx}`, success: true, output: adapted.output, metadata: adapted.meta },
        } as unknown as AgentEvent, spawned.task.id);

        fakeManager.emit('task_completed', {
          type: 'task_completed',
          sessionId: `s-requested-${idx}`,
          data: {
            taskId: spawned.task.id,
            conclusion: 'Submitted and saved screenshot.',
            artifacts: deliverables,
          },
        });

        await vi.waitFor(() => expect(harness.added).toHaveLength(1));
        expect(harness.added[0].message.metadata?.backgroundTaskResult?.artifacts).toEqual([
          expect.objectContaining({ path: screenshotPath, role: 'deliverable' }),
        ]);
        expect(getBackgroundTaskLedger().getTask(spawned.task.id)?.outputRefs).toEqual([
          expect.objectContaining({ path: screenshotPath, label: `screenshot_179602250446${idx}.png` }),
        ]);
      }
    });

    it('leaves foreground browser screenshots unchanged as deliverables', async () => {
      const fgScreenshot = join(workspaceDir, 'screenshot_1796022999999.png');
      writeFileSync(fgScreenshot, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const adapted = await adaptVisionLegacyResult(
        {
          success: true,
          output: `Screenshot saved: ${fgScreenshot}`,
          metadata: { path: fgScreenshot },
        },
        {
          tool: 'Browser',
          args: { action: 'screenshot' },
          ctx: { sessionId: 's-foreground', runId: 'run-foreground-main' },
        },
      );

      const deliverables = collectDeliverableFileArtifacts([
        { toolCallId: 'c-fg', success: true, metadata: adapted.meta } as never,
      ]);
      expect(deliverables).toHaveLength(1);
      expect(deliverables[0]).toMatchObject({ path: fgScreenshot, role: 'deliverable' });
    });
  });
});
