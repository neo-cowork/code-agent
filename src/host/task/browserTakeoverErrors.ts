import type { AgentEvent, Message } from '../../shared/contract';
import { isTerminalAgentError } from '../../shared/utils/agentErrorClassification';
import { hasBrowserTakeoverRefusal } from '../services/commandCenter/browserTakeoverTaskHandoff';

// The model can fail before browser cleanup registers the park. Only the
// settlement knows if this refusal actually became a live handoff.
export class BrowserTakeoverErrors {
  private readonly pending: AgentEvent[] = [];

  constructor(private readonly messages: () => readonly Message[]) {}

  hold(event: AgentEvent): boolean {
    if (event.type !== 'error' || event.data.parentToolUseId
      || (event.data.code && event.data.code !== 'RUN_FAILED')
      || !isTerminalAgentError(event.data) || !hasBrowserTakeoverRefusal(this.messages())) return false;
    this.pending.push(event);
    return true;
  }

  get hasPending(): boolean {
    return this.pending.length > 0;
  }

  settle(waiting: boolean): AgentEvent[] {
    const events = this.pending.splice(0);
    return waiting ? [] : events;
  }
}
