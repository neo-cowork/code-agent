import { AsyncLocalStorage } from 'node:async_hooks';

// AgentLoop also initiates write-back for unattended runs. Carry the actual
// origin through that async call without changing the prompt or session data.
export const roleWakeWriteBackContext = new AsyncLocalStorage<{
  roleId: string;
  sessionId: string;
  kind: 'introduction' | 'firstWeekProposal';
}>();
