// N-FIX-DOCX ... FU1 rework: a finished background task whose Bash step wrote a .docx
// puts that file on backgroundTaskResult.artifacts (production entry: projectTerminalResult + bashModule).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '../../../../src/shared/contract';
import type { ToolContext, Logger } from '../../../../src/host/protocol/tools';

const harness = vi.hoisted(() => ({
  added: [] as Array<{ sessionId: string; message: Message }>,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (sessionId: string, message: Message) => { harness.added.push({ sessionId, message }); },
  }),
}));
vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));
vi.mock('../../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: () => Promise.resolve(null),
}));

import { projectTerminalResult } from '../../../../src/host/services/commandCenter/terminalResultProjection';
import { pptSampleRequestedOutputs, type PptSampleJob } from '../../../../src/host/services/commandCenter/pptSample';
import { buildSessionTaskResultMessage } from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { composeModelResultText } from '../../../../src/host/services/commandCenter/sessionTaskOutcomeFields';
import { formatSessionTaskCommandFailed, formatSessionTaskOutcomeNotDone } from '../../../../src/shared/constants/sessionCommandCenter';
import type { SessionCommandTask } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { collectDeliverableFileArtifacts } from '../../../../src/host/tools/artifacts/collectDeliverableFileArtifacts';
import { bashModule } from '../../../../src/host/tools/modules/shell/bash';

function makeCtx(workingDir: string): ToolContext {
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { sessionId: 's1', workingDir, abortSignal: new AbortController().signal, logger, emit: () => void 0, policyEnforcer: null } as unknown as ToolContext;
}

describe('projectTerminalResult carries background-run file artifacts', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'bg-docx-')));
    harness.added = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const task = (createdAt: number) => ({
    id: 'session-work-1', sessionId: 's1', title: '纪要', shortName: '纪要do', createdAt, resultText: '已生成', summary: '已生成',
  }) as unknown as SessionCommandTask;

  it('puts the .docx written by a Bash step on backgroundTaskResult.artifacts', async () => {
    const createdAt = Date.now() - 1000;
    const script = join(dir, 'gen.cjs');
    writeFileSync(script, `const fs=require('fs');const d=require(${JSON.stringify(require.resolve('docx'))});
d.Packer.toBuffer(new d.Document({sections:[{children:[new d.Paragraph('minutes')]}]})).then(b=>fs.writeFileSync('minutes.docx',b));`);
    const bash = await (await bashModule.createHandler()).execute({ command: 'node gen.cjs' }, makeCtx(dir), async () => ({ allow: true }));
    expect(bash.ok).toBe(true);
    if (!bash.ok) return;
    const finished = { ...task(createdAt), deliverableArtifacts: collectDeliverableFileArtifacts([{ toolCallId: 'call-bash', success: true, metadata: bash.meta } as never]) };

    await projectTerminalResult(finished, 'completed');

    const result = harness.added[0].message.metadata?.backgroundTaskResult;
    console.log('BG_TASK_RESULT_ARTIFACTS', JSON.stringify(result?.artifacts));
    expect(result?.artifacts).toHaveLength(1);
    expect(result?.artifacts?.[0]).toMatchObject({ role: 'deliverable', label: 'minutes.docx', path: join(dir, 'minutes.docx') });
  });

  it('puts the .pptx written by a Bash step on backgroundTaskResult.artifacts', async () => {
    const createdAt = Date.now() - 1000;
    const script = join(dir, 'gen-pptx.cjs');
    writeFileSync(script, `const Pptx=require(${JSON.stringify(require.resolve('pptxgenjs'))});
void (async()=>{const p=new Pptx();p.addSlide().addText('Sales',{x:1,y:1,w:5,h:1,isTextBox:true});await p.writeFile({fileName:'sales.pptx'});})();`);
    const bash = await (await bashModule.createHandler()).execute({ command: 'node gen-pptx.cjs' }, makeCtx(dir), async () => ({ allow: true }));
    expect(bash.ok).toBe(true);
    if (!bash.ok) return;
    const finished = { ...task(createdAt), deliverableArtifacts: collectDeliverableFileArtifacts([{ toolCallId: 'call-bash', success: true, metadata: bash.meta } as never]) };

    await projectTerminalResult(finished, 'completed');

    const result = harness.added[0].message.metadata?.backgroundTaskResult;
    expect(result?.artifacts).toHaveLength(1);
    expect(result?.artifacts?.[0]).toMatchObject({
      kind: 'document',
      role: 'deliverable',
      sourceTool: 'Bash',
      label: 'sales.pptx',
      path: join(dir, 'sales.pptx'),
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
  });

  it('names the packaged PPT samples on a completed preview only, outside the model-facing text', async () => {
    const directory = join(dir, 'slides-1');
    const withJob = (pptSample: PptSampleJob) => ({
      ...task(Date.now() - 1000), options: { pptSample, requestedOutputs: pptSampleRequestedOutputs(pptSample) },
    }) as SessionCommandTask;
    const preview = withJob({ stage: 'preview', directory });
    await projectTerminalResult(preview, 'completed');
    await projectTerminalResult({ ...preview, options: undefined }, 'completed');
    await projectTerminalResult(preview, 'failed');
    await projectTerminalResult(withJob({ stage: 'compose', directory, theme: 'minimal' }), 'completed');

    const [completed, ordinary, failed, compose] = harness.added.map(({ message }) => message);
    expect(completed.metadata?.backgroundTaskResult?.pptSamples).toEqual(
      ['corporate', 'minimal', 'bold-editorial'].map((theme) => join(directory, 'theme-samples', `${theme}.png`)),
    );
    expect(completed.content).toBe(ordinary.content);
    for (const message of [ordinary, failed, compose]) {
      expect(message.metadata?.backgroundTaskResult).not.toHaveProperty('pptSamples');
    }
  });

  it('writes no artifacts field when the run produced no file', async () => {
    await projectTerminalResult(task(Date.now() - 1000), 'completed');
    expect(harness.added[0].message.metadata?.backgroundTaskResult).not.toHaveProperty('artifacts');
  });
});

describe('background command failure result', () => {
  const command = 'cp reports/q3.txt archive/';
  const detail = formatSessionTaskOutcomeNotDone('zh', 'failed');
  const rawDetail = formatSessionTaskCommandFailed('zh', command, 'No such file or directory');
  const task = {
    id: 'copy-task', sessionId: 's1', shortName: '归档', detail, rawDetail,
    outcome: { status: 'failed', reason: 'command_failed' },
  } satisfies Pick<SessionCommandTask, 'id' | 'sessionId' | 'shortName' | 'detail' | 'rawDetail' | 'outcome'>;

  it('buildSessionTaskResultMessage keeps a failed command in model text and off the card', () => {
    const resultText = composeModelResultText(task, detail);
    const message = buildSessionTaskResultMessage({ ...task, resultDisplayText: detail }, 'failed', resultText);

    expect(message.content).toContain(command);
    expect(message.metadata?.backgroundTaskResult?.summary).toBe(detail);
  });

  it('projects the collapsed failure sentence and preserves diagnostics for the model', async () => {
    harness.added = [];
    await projectTerminalResult({ ...task, resultText: composeModelResultText(task, detail) } as SessionCommandTask, 'failed');

    const { message } = harness.added[0];
    expect(message.content).toContain(rawDetail);
    expect(message.metadata?.backgroundTaskResult).toMatchObject({ summary: detail, outcome: task.outcome });
  });

  it('uses a plain summary when a failed result carries execution details only in its report', () => {
    const report = '打不开网页。程序退出码 7，无法建立连接。';
    const message = buildSessionTaskResultMessage({ id: task.id, shortName: task.shortName }, 'failed', report);

    expect(message.content).toContain(report);
    expect(message.metadata?.backgroundTaskResult?.summary).toBe(detail);
  });
});

describe('projectTerminalResult with only a failed report', () => {
  const plain = formatSessionTaskOutcomeNotDone('zh', 'failed');
  const workout = 'Do three sets of bicep curls, then curl up and rest.';
  it.each([
    ['getaddrinfo ENOTFOUND files.example.com', plain],
    ['curl -v https://files.example.com/q3-sales.csv', plain],
    [workout, workout],
  ])('projects the card and retains the report: %s', async (report, summary) => {
    harness.added = [];
    await projectTerminalResult({
      id: 'report-task', sessionId: 's1', shortName: '周报', resultText: report,
    } as SessionCommandTask, 'failed');

    const { message } = harness.added[0];
    expect(message.content).toContain(report);
    expect(message.metadata?.backgroundTaskResult?.summary).toBe(summary);
  });
});
