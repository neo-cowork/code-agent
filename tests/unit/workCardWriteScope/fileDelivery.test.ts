import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { registerTagHandlers } from '../../../src/host/ipc/tag.ipc';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../../../src/host/services/core/databaseService';
import type { CreateNeoWorkCardDraftInput } from '../../../src/shared/contract/tag';
import type { Message } from '../../../src/shared/contract/message';

const host = vi.hoisted(() => {
  const originalWebMode = process.env.CODE_AGENT_WEB_MODE;
  process.env.CODE_AGENT_WEB_MODE = 'true';
  return {
    originalWebMode,
    db: undefined as DatabaseService | undefined,
    user: 'report-owner',
    getSession: vi.fn(),
  };
});

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/core/databaseService', async (original) => ({
  ...await original<object>(),
  getDatabase: () => host.db,
}));
vi.mock('../../../src/host/services/auth/authService', async (original) => ({
  ...await original<object>(),
  getAuthService: () => ({ getCurrentUser: () => ({ id: host.user }) }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', async (original) => ({
  ...await original<object>(),
  getSessionManager: () => ({ getSession: host.getSession }),
}));

import { DatabaseService as Database } from '../../../src/host/services/core/databaseService';
import { NeoWorkCardRepository } from '../../../src/host/services/core/repositories/NeoWorkCardRepository';
import { NeoWorkCardService } from '../../../src/host/services/project/neoWorkCardService';
import { getProjectService } from '../../../src/host/services/project/projectService';
import {
  continueAndRunNeoWorkCard,
  createAndRunNeoWorkCard,
  type NeoTagTaskManager,
} from '../../../src/host/services/project/neoTagRuntimeService';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { resetPolicyEnforcer } from '../../../src/host/security/policyEnforcer';
import { resolveSessionDefaultModelConfig } from '../../../src/host/services/core/sessionDefaults';

const file = 'weekly-update.md';
const firstPages = '# Page 1: Progress\n\n# Page 2: Risks\n\n# Page 3: Next steps\n';
let fixture: string;
let root: string;
let otherRoot: string;
let draft: CreateNeoWorkCardDraftInput;
let service: NeoWorkCardService;

beforeEach(async () => {
  fixture = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'work-card-file-')));
  root = path.join(fixture, 'project');
  otherRoot = path.join(fixture, 'other-project');
  mkdirSync(root);
  mkdirSync(otherRoot);
  host.user = 'report-owner';
  host.db = new Database(path.join(fixture, 'data'));
  await host.db.initialize();
  const repo = new NeoWorkCardRepository(host.db.getDb()!);
  service = new NeoWorkCardService(() => repo, undefined);
  const project = await getProjectService().ensureProjectForWorkspace(root, Date.now());
  const otherProject = await getProjectService().ensureProjectForWorkspace(otherRoot, Date.now());
  for (const [id, workingDirectory, projectId] of [
    ['source-session', root, project.id],
    ['other-session', otherRoot, otherProject.id],
  ]) {
    host.db.createSession({
      id, workingDirectory, projectId, userId: host.user, title: id,
      modelConfig: resolveSessionDefaultModelConfig(), createdAt: 1, updatedAt: 1,
    });
  }
  host.getSession.mockImplementation(async (id: string) => ({ id, workingDirectory: root, messages: [] }));
  draft = {
    projectId: project.id,
    sourceConversationId: 'source-session',
    requesterUserId: 'untrusted-requester-field',
    sourceTurnId: 'source-turn',
    title: 'Weekly report',
    fileOutput: { path: file, allowWrite: true },
    revision: { intent: 'plan', taskSummary: 'Summarize this week in the report.' },
  };
});

afterAll(() => {
  if (host.originalWebMode === undefined) delete process.env.CODE_AGENT_WEB_MODE;
  else process.env.CODE_AGENT_WEB_MODE = host.originalWebMode;
});

afterEach(() => {
  host.db?.close();
  resetPolicyEnforcer();
  rmSync(fixture, { recursive: true, force: true });
});

type Execute = (name: string, params: Record<string, unknown>) => ReturnType<ToolExecutor['execute']>;

function runtime(runTools?: (execute: Execute) => Promise<void>, requestPermission = async () => true) {
  const messages: Message[] = [];
  const executor = new ToolExecutor({ workingDirectory: root, requestPermission });
  executor.setAuditEnabled(false);
  const startTask = vi.fn<NeoTagTaskManager['startTask']>(async (id, content, _attachments, options, metadata, turnId) => {
    messages.push({ id: turnId!, role: 'user', content, metadata, timestamp: 1 });
    await runTools?.((name, params) => executor.execute(name, params, { sessionId: id, neoTag: options?.neoTag }));
    messages.push({ id: turnId + '-reply', role: 'assistant', content: 'The report is ready.', timestamp: 2 });
  });
  return {
    startTask,
    getOrCreateCurrentOrchestrator: () => ({ getMessages: () => messages }),
    getSessionState: () => ({ status: 'idle' }),
  };
}

describe('work-card file delivery', () => {
  it.each(['never created', 'stale', 'deleted', 'empty', 'unrelated'] as const)(
    'does not complete a work card with an undelivered file (%s)',
    async (scenario) => {
      const target = path.join(root, file);
      if (scenario === 'stale') writeFileSync(target, firstPages);
      const taskManager = runtime(async (execute) => {
        if (scenario === 'deleted' || scenario === 'empty') {
          const write = await execute('Write', { file_path: file, content: scenario === 'empty' ? '' : firstPages });
          expect(write.error ?? write.success).toBe(true);
          if (scenario === 'deleted') rmSync(target);
        }
        if (scenario === 'unrelated') writeFileSync(path.join(root, 'other-report.md'), firstPages);
      });
      const result = createAndRunNeoWorkCard({ draft, service, taskManager });
      await result.run;
      expect(service.get(result.workCard.id)?.workCard).toMatchObject({
        status: 'failed',
        blockedReason: 'WORK_CARD_FILE_NOT_WRITTEN',
      });
    },
  );

  it('denies a write by default and retains the requested file', async () => {
    draft.fileOutput = { path: file, allowWrite: false };
    draft.revision.writeScope = { mode: 'current_project', allowedPaths: [file], canCreateFiles: true };
    const taskManager = runtime(async (execute) => {
      const result = await execute('Write', { file_path: file, content: firstPages });
      expect(result.error).toContain('exact work-card file');
    });
    const result = createAndRunNeoWorkCard({ draft, service, taskManager });
    await result.run;
    const card = service.get(result.workCard.id)!;
    expect(card.approvedRevision?.writeScope).toMatchObject({ mode: 'none', allowedPaths: [], canCreateFiles: false });
    expect(card.approvedRevision?.expectedOutputs).toEqual([{ kind: 'artifact', title: file, projectRelativePath: file }]);
    expect(card.workCard).toMatchObject({ status: 'failed', blockedReason: 'WORK_CARD_FILE_NOT_AUTHORIZED' });
    expect(() => readFileSync(path.join(root, file))).toThrow(/ENOENT/);
  });

  it('writes the next page to the same authorized file on continuation', async () => {
    const taskManager = runtime(async (execute) => {
      const result = await execute('Write', { file_path: file, content: firstPages });
      expect(result.error ?? result.success).toBe(true);
    });
    const firstRound = createAndRunNeoWorkCard({ draft, service, taskManager });
    const firstRun = await firstRound.run;
    const workCardId = firstRound.workCard.id;
    expect(service.get(workCardId)?.workCard).toMatchObject({ status: 'in_result_review', requesterUserId: host.user });

    const conclusion = '# Page 4: Conclusions\n';
    const continued = continueAndRunNeoWorkCard({
      workCardId, conversationId: draft.sourceConversationId, turnId: 'round-two',
      userText: 'Add one more page of conclusions', requesterUserId: draft.requesterUserId, service,
      taskManager: runtime(async (execute) => {
        const read = await execute('Read', { file_path: file });
        expect(read.error ?? read.success).toBe(true);
        const edit = await execute('Edit', {
          file_path: file, edits: [{ old_text: '# Page 3: Next steps', new_text: '# Page 3: Next steps\n\n' + conclusion.trim() }],
        });
        expect(edit.error ?? edit.success).toBe(true);
      }),
    });
    const nextRun = await continued.run;
    expect(readFileSync(path.join(root, file), 'utf8')).toBe(firstPages + '\n' + conclusion);
    expect(service.listByProject(draft.projectId)).toHaveLength(1);
    const detail = service.get(workCardId)!;
    expect(detail.workCard.status).toBe('in_result_review');
    expect(detail.revisions.map(revision => revision.writeScope)).toEqual([firstRound.revision.writeScope, firstRound.revision.writeScope]);
    expect(detail.deltas.filter(delta => delta.changedFiles.length).map(delta => [delta.workCardId, delta.runId, delta.changedFiles]))
      .toEqual([[workCardId, firstRun.runId, [file]], [workCardId, nextRun.runId, [file]]]);
  });

  it('preserves project policy denial and refuses sibling and other-project writes', async () => {
    writeFileSync(path.join(root, 'code-agent-policy.toml'), '[filesystem]\ndenied_paths = ["' + path.join(root, file) + '"]\n');
    const taskManager = runtime(async (execute) => {
      for (const file_path of ['decision-notes.txt', path.join(otherRoot, file)]) {
        const deny = await execute('Write', { file_path, content: firstPages });
        expect(deny.error).toContain('exact work-card file');
      }
      const deny = await execute('Write', { file_path: file, content: firstPages });
      expect(deny.error).toContain('Blocked by policy:');
    });
    const result = createAndRunNeoWorkCard({ draft, service, taskManager });
    await result.run;
    expect(service.get(result.workCard.id)?.workCard).toMatchObject({
      status: 'failed', blockedReason: 'WORK_CARD_FILE_WRITE_DENIED',
    });
    expect(() => continueAndRunNeoWorkCard({
      workCardId: result.workCard.id, conversationId: 'other-session', turnId: 'outside',
      userText: 'Continue', requesterUserId: host.user, service, taskManager,
    })).toThrow('WORK_CARD_FILE_SCOPE_UNAVAILABLE');
    host.user = 'another-user';
    expect(() => continueAndRunNeoWorkCard({
      workCardId: result.workCard.id, conversationId: draft.sourceConversationId, turnId: 'other-user',
      userText: 'Continue', requesterUserId: draft.requesterUserId, service, taskManager,
    })).toThrow('WORK_CARD_FILE_SCOPE_UNAVAILABLE');
  });

  it('rechecks the original owner after a normal file approval', async () => {
    writeFileSync(path.join(root, 'code-agent-policy.toml'), '[tools]\nalways_confirm = ["Write"]\n');
    const requestPermission = vi.fn(async () => {
      host.user = 'different-owner';
      return true;
    });
    const taskManager = runtime(async (execute) => {
      await execute('Write', { file_path: file, content: firstPages });
    }, requestPermission);
    const result = createAndRunNeoWorkCard({ draft, service, taskManager });
    await result.run;
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(() => readFileSync(path.join(root, file))).toThrow(/ENOENT/);
    expect(service.get(result.workCard.id)?.workCard.status).toBe('failed');
  });

  it('refuses a grant for a symlink and blocks unknown write routes on a file card', async () => {
    const target = path.join(root, file);
    symlinkSync(path.join(otherRoot, file), target);
    expect(() => createAndRunNeoWorkCard({ draft, service, taskManager: runtime() })).toThrow('WORK_CARD_FILE_SCOPE_UNAVAILABLE');
    rmSync(target);
    const result = createAndRunNeoWorkCard({
      draft, service, taskManager: runtime(async (execute) => {
        const deny = await execute('Bash', { command: 'pwd' });
        expect(deny.error).toContain('only supports native file reads and writes');
      }),
    });
    await result.run;
    expect(service.get(result.workCard.id)?.workCard.blockedReason).toBe('WORK_CARD_FILE_NOT_WRITTEN');
  });
});

vi.mock('../../../src/host/task', async (original) => ({
  ...await original<object>(),
  getTaskManager: () => routeManager,
}));
vi.mock('../../../src/host/services/project/neoWorkCardService', async (original) => ({
  ...await original<object>(),
  getNeoWorkCardService: () => service,
}));

let routeManager: ReturnType<typeof runtime>;

describe('grantFile and continueAndRun tag routes', () => {
  let call: (action: string, payload: unknown) => Promise<IPCResponse>;
  let workCardId: string;
  const grant = (target = file) => call('grantFile', { workCardId, path: target });
  const follow = (userText: string) => call('continueAndRun', {
    workCardId, userText, conversationId: draft.sourceConversationId, requesterUserId: host.user,
  });

  beforeEach(async () => {
    registerTagHandlers({
      handle(channel: string, handler: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) {
        if (channel === IPC_DOMAINS.TAG) call = (action, payload) => handler(null, { action, payload });
      },
    } as never);
    draft.fileOutput = { path: file, allowWrite: false };
    const initial = createAndRunNeoWorkCard({ draft, service, taskManager: runtime() });
    await initial.run;
    workCardId = initial.workCard.id;
    routeManager = runtime(async (execute) => {
      await execute('Write', { file_path: file, content: firstPages });
    });
  });

  it('approves one revision without running, delivers on continuation and isolates a second card', async () => {
    const other = createAndRunNeoWorkCard({
      draft: { ...draft, sourceTurnId: 'other-turn' }, service, taskManager: runtime(),
    });
    await other.run;
    expect(await grant()).toMatchObject({ success: true });
    expect(routeManager.startTask).not.toHaveBeenCalled();
    expect(() => readFileSync(path.join(root, file))).toThrow(/ENOENT/);
    const scope = service.get(workCardId)?.approvedRevision?.writeScope;
    expect(scope).toMatchObject({ allowedPaths: [file], fileGrant: { absolutePath: path.join(root, file) } });
    expect(service.get(other.workCard.id)?.approvedRevision?.writeScope.fileGrant).toBeUndefined();
    expect(await grant()).toMatchObject({ success: false });
    expect(await follow('Save the report')).toMatchObject({ success: true });
    await vi.waitFor(() => expect(service.get(workCardId)?.workCard.status).toBe('in_result_review'));
    expect(readFileSync(path.join(root, file), 'utf8')).toBe(firstPages);
    expect(service.get(workCardId)?.approvedRevision?.writeScope).toEqual(scope);
  });

  it('refuses a different target before preparing a new revision, including project escapes', async () => {
    const update = vi.spyOn(service, 'updateDraftRevision');
    for (const target of ['other.md', '../outside.md', path.join(otherRoot, file)]) {
      expect(await grant(target)).toMatchObject({ success: false, error: { code: 'INVALID_ARGS' } });
    }
    expect(update).not.toHaveBeenCalled();
    expect(service.get(workCardId)?.revisions).toHaveLength(1);
  });

  it('rejects another owner and a symlink escape before grant and before continuation', async () => {
    host.user = 'another-owner';
    expect(await grant()).toMatchObject({ success: false });
    host.user = 'report-owner';
    const target = path.join(root, file);
    const outside = path.join(otherRoot, file);
    writeFileSync(outside, 'unchanged');
    symlinkSync(outside, target);
    expect(await grant()).toMatchObject({ success: false });
    rmSync(target);
    expect(await grant()).toMatchObject({ success: true });
    symlinkSync(outside, target);
    expect(await follow('Save')).toMatchObject({ success: false, error: { message: 'WORK_CARD_FILE_SCOPE_UNAVAILABLE' } });
    expect(readFileSync(outside, 'utf8')).toBe('unchanged');
  });

  it.each(['working', 'waiting_for_user'] as const)('rejects grant while %s', async (status) => {
    service.setStatus(workCardId, status);
    expect(await grant()).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
  });

  it.each(['Continue', '确认，允许保存'])('never grants from text alone: %s', async (text) => {
    expect(await follow(text)).toMatchObject({ success: true });
    await vi.waitFor(() => expect(service.get(workCardId)?.workCard.blockedReason).toBe('WORK_CARD_FILE_NOT_AUTHORIZED'));
    expect(service.get(workCardId)?.approvedRevision?.writeScope.fileGrant).toBeUndefined();
    expect(() => readFileSync(path.join(root, file))).toThrow(/ENOENT/);
  });
});
