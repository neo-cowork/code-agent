import type { Message } from '../../shared/contract';
import type { RunRegistry } from '../runtime/runRegistry';
import { NativeRecoveryHost, isNativeRecoveryDescriptor, type NativeRecoveryHostPorts } from '../runtime/nativeRecoveryHost';
import { settleModelOpsForManualContinue } from '../runtime/recoveredWaitingRun';
import { createApplicationNativeRecoveryPorts } from './nativeRecoveryHost';
import { resolveEnvAssistNotice } from '../permissions/envAssist/toolNotice';
import { noteRestartApproval } from '../permissions/parkedCallApproval';
import { createLogger } from '../services/infra/logger';
import type { TaskManager } from '../task';
import { ToolExecutor } from '../tools/toolExecutor';

const logger = createLogger('EnvBlockedContinuation');

/** Reuse native recovery's evidence lookup, replay classification and write interruption. */
export async function continueEnvBlockedRun(input: {
  runId: string;
  registry: RunRegistry;
  tasks: Pick<TaskManager, 'resumeExistingDurableRun'>;
  getMessages: (sessionId: string) => Promise<Message[]>;
  ports?: NativeRecoveryHostPorts;
  onResumeStarted?: () => void;
}): Promise<void> {
  const { registry, runId } = input;
  const parked = registry.getDurableEnvelope(runId);
  const envBlocked = parked?.envBlocked;
  const checkpointState = registry.getDurableCheckpointState(runId);
  if (!parked || !envBlocked || !isNativeRecoveryDescriptor(checkpointState)) {
    throw new Error('Environment continuation descriptor is unavailable');
  }
  const now = Date.now();
  await registry.checkpointDurable(runId, {
    now,
    status: 'running',
    // Model checkpoints keep envResumePending so a kill during inference re-parks
    // as env_blocked. The first tool checkpoint drops it, so a saved draft is not issued again.
    state: { ...checkpointState, envResumePending: envBlocked },
    engineCursor: parked.cursor.engineCursor,
    pendingOperations: settleModelOpsForManualContinue(parked.pendingOperations ?? [], now, parked),
    childRuns: parked.childRuns,
    clearInterruptCause: true,
    autoResumeCount: 0,
    events: [{ type: 'manual_resume_requested', payload: { sessionId: parked.sessionId }, recordedAt: now }],
  });
  const loaded = await registry.getDurableRehydrationPlan(runId);
  const plan = { ...loaded, envelope: { ...loaded.envelope, envBlocked } };
  if ('approvedCallKey' in envBlocked && typeof envBlocked.approvedCallKey === 'string') {
    noteRestartApproval(runId, parked.sessionId, envBlocked.approvedCallKey);
  }
  const descriptor = checkpointState;
  const ports = input.ports ?? createApplicationNativeRecoveryPorts(registry, {
    tasks: input.tasks,
    executeTool: async (tool) => {
      const handle = registry.bindRecoveredHandle(plan, descriptor.workspace.root, descriptor.workspace.cwd);
      try {
        // NativeRecoveryHost admits only automatic read-only replay here. A changed
        // permission requirement is denied rather than inferring fresh consent.
        const executor = new ToolExecutor({
          requestPermission: async () => false,
          workingDirectory: handle.context.cwd, runContext: handle.context,
        });
        return await executor.execute(tool.name, tool.arguments, {
          runId, sessionId: tool.sessionId, sourceMessageId: tool.sourceMessageId,
          currentToolCallId: tool.toolCallId, turnId: tool.toolCallId,
        });
      } finally { registry.unregister(runId, handle); }
    },
  });
  // Read history through the same source as manual Continue (web/desktop parity).
  const base = ports.continueLoop;
  const recoveryPorts: NativeRecoveryHostPorts = {
    ...ports,
    continueLoop: async (operation) => {
      if (input.ports && base) { await base(operation); return; }
      const messages = await input.getMessages(plan.envelope.sessionId);
      const source = messages.find((message) => message.id === descriptor.sourceMessageId && message.role === 'user');
      if (!source) throw new Error('Environment continuation source message is unavailable');
      await input.tasks.resumeExistingDurableRun(plan.envelope.sessionId, runId, messages,
        {
          mode: 'normal',
          disableAutoAgent: true,
          ...(envBlocked.class === 'offline' ? {
            recoveredWorkingDirectory: operation.descriptor.workspace.cwd,
            onRecoveredRunStart: async () => {
              try {
                const notice = messages.findLast(({ metadata }) => metadata?.envAssist?.runId === runId
                  && metadata.envAssist.class === 'offline')?.metadata?.envAssist;
                if (notice) await resolveEnvAssistNotice(notice);
              } catch {
                logger.warn('Could not resolve offline notice', { runId });
              }
              input.onResumeStarted?.();
            },
          } : {}),
        }, source.metadata, source.id);
    },
  };
  const result = await new NativeRecoveryHost(registry, recoveryPorts).createHandler().recover(plan, Date.now());
  if (result.status !== 'recovered') throw new Error(`Environment continuation stopped: ${result.reason}`);
}
