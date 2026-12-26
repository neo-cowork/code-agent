import { beforeEach, describe, expect, it, vi } from 'vitest';

const register = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/mailboxWaitReply/registerWait', () => ({ registerApprovedMailboxWait: register }));

import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import type { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { clearEnvBlockedNote, envBlockedNotes } from '../../../../src/host/agent/runtime/envBlockedNotes';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import type { RuntimeControlPort } from '../../../../src/host/agent/runtime/runtimeControl';
import { handleToolResultBookkeeping } from '../../../../src/host/agent/runtime/toolResultLifecycle';

const runId = 'inquiry-run';

async function settleSend(stop: (control: ControlState) => void) {
  const control = ControlState.forTest();
  stop(control);
  const metadata = { mailboxWaitRequested: true, userApproved: true, sent: true };
  const ctx = {
    sessionId: 'inquiry', runId, control, artifact: ArtifactState.forTest(), turn: { currentTurnId: 'turn' },
    messages: [{ id: 'ask', role: 'user', content: 'Email the venue', timestamp: 1 }],
    onEvent: () => undefined,
    circuitBreaker: { recordFailure: () => false, recordSuccess: () => undefined },
    goalTracker: { recordAction: () => undefined },
    nudgeManager: { recordVerification: () => undefined },
    antiPatternDetector: {
      trackToolFailure: () => undefined, clearToolFailure: () => undefined,
      trackDuplicateCall: () => undefined, trackSuccessfulWrite: () => undefined,
    },
  } as unknown as RuntimeContext;
  await handleToolResultBookkeeping({
    ctx,
    contextAssembly: { injectSystemMessage: vi.fn(), pushPersistentSystemContext: vi.fn() } as unknown as ContextAssembly,
    runtimeControl: {
      setPlanMode: () => undefined, isPlanMode: () => false, generateAutoContinuationPrompt: () => '',
    } satisfies RuntimeControlPort,
    toolCall: { id: 'send', name: 'mail_send', arguments: { waitForReply: true } },
    normalizedResult: { success: true, output: 'Sent', metadata },
    toolResult: { toolCallId: 'send', success: true, output: 'Sent', metadata },
  });
}

describe('mailbox reply wait registration after a stop', () => {
  beforeEach(() => {
    register.mockReset();
    clearEnvBlockedNote(runId);
  });

  it('registers the approved send of a live run', async () => {
    await settleSend(() => undefined);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('does not start a background wait once the user has stopped the run', async () => {
    await settleSend((control) => control.markCancelled());
    expect(register).not.toHaveBeenCalled();
  });

  it('keeps the wait when another step parked the run until Calendar access is granted', async () => {
    envBlockedNotes.set(runId, { class: 'perm_calendars', target: 'calendar', toolCallId: 'other' });
    await settleSend((control) => control.markCancelled());
    clearEnvBlockedNote(runId);
    expect(register).toHaveBeenCalledTimes(1);
  });
});
