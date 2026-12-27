import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const broadcastMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: broadcastMock,
}));

import {
  markDecisionRequestExpired,
  notifyIfLateDecisionResponse,
} from '../../../src/host/permissions/userDecision';

beforeEach(() => vi.clearAllMocks());

describe('late user decision feedback', () => {
  it.each([
    'mcp_elicitation',
    'mcp_oauth_consent',
    'confirm_action',
    'workflow_launch_approval',
    'user_question',
  ] as const)('超时请求的迟到应答只提示一次可见反馈 (%s)', async (kind) => {
    const requestId = `expired-${kind}`;
    markDecisionRequestExpired(requestId, kind);
    expect(notifyIfLateDecisionResponse(requestId)).toBe(true);
    expect(notifyIfLateDecisionResponse(requestId)).toBe(false);

    await vi.waitFor(() => expect(broadcastMock).toHaveBeenCalledWith(
      IPC_CHANNELS.AGENT_NOTICE,
      expect.objectContaining({
        reasonCode: 'interaction_response_expired',
        params: { kind },
      }),
    ));
  });
});
