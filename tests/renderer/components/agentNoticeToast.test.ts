import { describe, expect, it } from 'vitest';
import { formatAgentNoticeToast } from '../../../src/renderer/components/AgentNoticeToast';
import type { AgentNoticeEvent } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

describe('AgentNoticeToast', () => {
  it('formats heartbeat_check_failed with name/error/count substitution in zh and en', () => {
    const event: AgentNoticeEvent = {
      reasonCode: 'heartbeat_check_failed',
      params: { name: 'db-ping', error: 'connection refused', consecutiveFailures: 3 },
    };
    expect(formatAgentNoticeToast(event, zh)).toBe(
      'Heartbeat「db-ping」检查失败：connection refused（连续 3 次）',
    );
    expect(formatAgentNoticeToast(event, en)).toBe(
      'Heartbeat "db-ping" check failed: connection refused (3 in a row)',
    );
  });

  it('formats heartbeat_status_alert with name/status substitution', () => {
    const event: AgentNoticeEvent = {
      reasonCode: 'heartbeat_status_alert',
      params: { name: 'disk-check', status: 'unhealthy' },
    };
    expect(formatAgentNoticeToast(event, zh)).toBe('Heartbeat「disk-check」状态：unhealthy');
    expect(formatAgentNoticeToast(event, en)).toBe('Heartbeat "disk-check" status: unhealthy');
  });

  it('formats auto_agent_awaiting_approval with no params', () => {
    const event: AgentNoticeEvent = { reasonCode: 'auto_agent_awaiting_approval' };
    expect(formatAgentNoticeToast(event, zh)).toBe('任务列表已生成，等你确认');
    expect(formatAgentNoticeToast(event, en)).toBe('Task list generated, waiting for you to confirm');
  });

  it('formats delegate_mode_active with no params', () => {
    const event: AgentNoticeEvent = { reasonCode: 'delegate_mode_active' };
    expect(formatAgentNoticeToast(event, zh)).toBe('Delegate 模式：任务将委派给子 Agent 执行');
    expect(formatAgentNoticeToast(event, en)).toBe(
      'Delegate mode: the task will be handed off to a sub-agent',
    );
  });

  it('formats agent_routed with agentName substitution', () => {
    const event: AgentNoticeEvent = {
      reasonCode: 'agent_routed',
      params: { agentName: 'code-reviewer' },
    };
    expect(formatAgentNoticeToast(event, zh)).toBe('已交给「code-reviewer」处理');
    expect(formatAgentNoticeToast(event, en)).toBe('Handed this to "code-reviewer"');
  });

  it('formats historical image omission with localized user-visible copy', () => {
    const event: AgentNoticeEvent = {
      reasonCode: 'historical_images_omitted',
      params: { count: 7 },
    };
    expect(formatAgentNoticeToast(event, zh)).toBe(
      '为控制模型请求大小，本轮已省略 7 张较早图片；聊天记录中的原图仍保留',
    );
    expect(formatAgentNoticeToast(event, en)).toBe(
      '7 older images were omitted from this model request; the originals remain in chat history',
    );
  });

  it.each([
    [
      'mcp_elicitation',
      'MCP 输入请求已经按规则处理，这次迟到的应答未生效。',
      'This MCP input request was already resolved by policy; the late response did not take effect.',
    ],
    [
      'mcp_oauth_consent',
      'MCP OAuth 授权请求已经按规则处理，这次迟到的应答未生效。',
      'This MCP OAuth authorization request was already resolved by policy; the late response did not take effect.',
    ],
    [
      'confirm_action',
      '确认操作已经按规则处理，这次迟到的应答未生效。',
      'This confirmation request was already resolved by policy; the late response did not take effect.',
    ],
    [
      'workflow_launch_approval',
      '工作流启动确认已经按规则处理，这次迟到的应答未生效。',
      'This workflow launch confirmation was already resolved by policy; the late response did not take effect.',
    ],
    [
      'user_question',
      '用户问题已经按规则处理，这次迟到的应答未生效。',
      'This question prompt was already resolved by policy; the late response did not take effect.',
    ],
  ] as const)('formats interaction_response_expired for %s in zh and en without CJK leakage', (kind, expectedZh, expectedEn) => {
    const event: AgentNoticeEvent = {
      reasonCode: 'interaction_response_expired',
      params: { kind },
    };
    expect(formatAgentNoticeToast(event, zh)).toBe(expectedZh);
    const renderedEn = formatAgentNoticeToast(event, en);
    expect(renderedEn).toBe(expectedEn);
    expect(renderedEn).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/);
  });
});
