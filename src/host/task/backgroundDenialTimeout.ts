import type { AgentEvent } from '../../shared/contract';
import { HostReasonCode } from '../../shared/contract/permission';
import { DECLINED_COMMAND_RECEIPT } from '../../shared/i18n/sessionTaskClosingCopy';
import { resolveSessionTaskResultLocale } from '../services/commandCenter/sessionTaskResultLocale';
import { isBashToolName } from '../tools/toolNames';
import type { resolveBackgroundRunCompletion } from './backgroundRunFinish';

type Completion = ReturnType<typeof resolveBackgroundRunCompletion>;

// One instance per launch. The orchestrator emits the same exception twice,
// first as RUN_FAILED and then without a code, before rejecting sendMessage.
export class BackgroundDenialTimeout {
  private callId?: string;
  private turnId?: string;
  private asked = false;
  private denied = false;
  private receipt?: Completion;

  constructor(private readonly taskId: string, private readonly completion: () => Completion) {}

  intercept(event: AgentEvent): boolean {
    if (event.type === 'tool_call_start') {
      const call = event.data;
      this.callId = isBashToolName(call.name) && !call.parentToolUseId && (!call.runId || call.runId === this.taskId)
        ? call.id : undefined;
      this.turnId = call.turnId;
      this.asked = false;
      this.denied = false;
      this.receipt = undefined;
    } else if (event.type === 'permission_request') {
      const request = event.data;
      this.asked = isBashToolName(request.tool) && request.parentToolUseId === this.callId
        && request.backgroundTask?.id === this.taskId
        && (!request.runId || request.runId === this.taskId)
        && request.turnOrigin?.some(origin => origin.runId === this.taskId && origin.turnId === this.turnId) === true;
    } else if (event.type === 'tool_call_end') {
      const result = event.data;
      const reason = result.metadata?.hostReason as { code?: unknown } | undefined;
      this.denied = Boolean(this.callId && this.asked && result.toolCallId === this.callId
        && (!result.runId || result.runId === this.taskId) && !result.success
        && result.metadata?.executionStarted === false && result.metadata.denialSource === 'user'
        && reason?.code === HostReasonCode.PermissionDeniedByUser);
    } else if (event.type === 'error' && !event.data.parentToolUseId
      && (!event.data.code || event.data.code === 'RUN_FAILED')) {
      return Boolean(this.resolve(event.data.message));
    }
    return false;
  }

  resolve(message?: string): Completion | undefined {
    if (message === undefined) return this.receipt;
    if (!this.denied || !/\bfirst-byte timeout\b/i.test(message)) return;
    if (!this.receipt) {
      // Use the normal verdict over new messages, including the artifact and
      // successful-write checks. Never replace independent deliverable work.
      const terminal = this.completion();
      if (terminal.type !== 'task_cancelled') return;
      this.receipt = {
        type: terminal.type,
        data: { ...terminal.data, conclusion: DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()] },
      };
    }
    return this.receipt;
  }
}
