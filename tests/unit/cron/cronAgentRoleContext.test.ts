import { beforeEach, describe, expect, it, vi } from 'vitest';

const buildRoleContextBlock = vi.hoisted(() => vi.fn());
const runtimeRole = vi.hoisted(() => ({ value: undefined as undefined | { id: string; tools: string[] } }));
const resolveRoleToolBoundary = vi.hoisted(() => vi.fn());
const enabledNativeRef = vi.hoisted(() => ({ value: [] as string[] }));
const mailConnectorRef = vi.hoisted(() => ({
  value: undefined as undefined | {
    getCachedStatus?: () => { connected: boolean; readiness?: 'unchecked' | 'ready' | 'failed' | 'unavailable'; errorCode?: 'not_authorized'; capabilities: string[] };
    getStatus: () => Promise<{ connected: boolean; readiness?: 'unchecked' | 'ready' | 'failed' | 'unavailable'; errorCode?: 'not_authorized'; capabilities: string[] }>;
  },
}));

vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock,
}));
vi.mock('../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => runtimeRole.value,
}));
vi.mock('../../../src/host/services/roleAssets/rolePersonalization', () => ({
  resolveRoleToolBoundary,
  toRoleBoundaryRunAllowlist: (tools: string[]) => tools.length > 0 ? tools : ['__role_boundary_deny_all__'],
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({
      connectors: { enabledNative: enabledNativeRef.value },
    }),
  }),
}));
vi.mock('../../../src/host/connectors/registry', () => ({
  getConnectorRegistry: () => ({
    get: (id: string) => (id === 'mail' ? mailConnectorRef.value : undefined),
  }),
}));

import { buildCronAgentRunOptions } from '../../../src/host/cron/cronAgentRoleContext';

describe('buildCronAgentRunOptions', () => {
  beforeEach(() => {
    buildRoleContextBlock.mockReset();
    resolveRoleToolBoundary.mockReset().mockReturnValue(null);
    runtimeRole.value = undefined;
    enabledNativeRef.value = [];
    mailConnectorRef.value = undefined;
  });

  it('returns undefined without a roleId and does not resolve role assets', async () => {
    expect(await buildCronAgentRunOptions(undefined, '/workspace')).toBeUndefined();
    expect(buildRoleContextBlock).not.toHaveBeenCalled();
  });

  it('injects persistent role L0 and L1 context', async () => {
    buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\\n...');

    await expect(buildCronAgentRunOptions('muzhi', '/workspace')).resolves.toEqual({
      mode: 'normal',
      agentOverrideId: 'muzhi',
      turnSystemContext: ['## 角色记忆索引\\n...'],
    });
    expect(buildRoleContextBlock).toHaveBeenCalledWith('muzhi', '/workspace');
  });

  it('falls back to the default agent when the persistent role cannot be resolved', async () => {
    buildRoleContextBlock.mockResolvedValue(null);

    await expect(buildCronAgentRunOptions('deleted-role', '/workspace')).resolves.toBeUndefined();
  });

  it('passes the translated tool allowlist into the actual cron run options', async () => {
    buildRoleContextBlock.mockResolvedValue('## 常驻边界\n不允许对外发送');
    runtimeRole.value = { id: 'mailer', tools: ['mail_draft', 'mail_send'] };
    resolveRoleToolBoundary.mockReturnValue({
      boundaryText: '不允许对外发送',
      allowedTools: ['mail_draft'],
      blockedTools: ['mail_send'],
    });

    await expect(buildCronAgentRunOptions('mailer', '/workspace')).resolves.toEqual({
      mode: 'normal',
      agentOverrideId: 'mailer',
      turnSystemContext: ['## 常驻边界\n不允许对外发送'],
      allowedToolNames: ['mail_draft'],
    });
  });

  const calendarBlock = expect.stringMatching(/^<role_calendar_permission>[\s\S]+<\/role_calendar_permission>$/);

  it('gives a read-only calendar role a Calendar app next step, independently of connector settings', async () => {
    buildRoleContextBlock.mockResolvedValue('role context');
    runtimeRole.value = { id: 'triage', tools: ['calendar', 'mail'] };
    const result = await buildCronAgentRunOptions('triage', '/workspace');
    expect(result?.turnSystemContext).toEqual(['role context', calendarBlock]);
    const block = result?.turnSystemContext?.[1];
    expect(block).toContain('这位专家只能查看日历');
    expect(block).toContain('Calendar app');
    expect(block).toContain('自己在「日历」应用里');
    expect(block).not.toContain('ask Neo in a normal chat');
    expect(block).toContain('Never suggest approval or confirmation');
    expect(block).toContain('Never advise changing settings or permissions');
    expect(block).toContain('A request to add, move, edit or delete an event is not completed: write outcome: not_done on its own line inside <cron_summary>, never in the user-facing reply.');
    expect(block).toContain('A task that only asks to view the calendar and does so is complete; omit the outcome line.');
    expect(block).toContain('Never show internal event or calendar identifiers');
  });

  it.each(['calendar_create_event', 'calendar_update_event', 'calendar_delete_event'])(
    'omits the read-only calendar block for roles declaring %s', async (writeTool) => {
      buildRoleContextBlock.mockResolvedValue('role context');
      runtimeRole.value = { id: 'writer', tools: ['calendar', writeTool] };
      const result = await buildCronAgentRunOptions('writer', '/workspace');
      expect(result?.turnSystemContext).toEqual(['role context']);
    },
  );

  describe('role mail permission context (4 connector x role combinations)', () => {
    const readyMailConnector = {
      getCachedStatus: () => ({ connected: true, readiness: 'ready' as const, capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready' as const, capabilities: [] }),
    };

    it('connected + no role permission injects <role_mail_permission> and forbids not-connected wording', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail', 'calendar'];
      mailConnectorRef.value = readyMailConnector;

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toHaveLength(3);
      expect(result?.turnSystemContext?.[2]).toEqual(calendarBlock);
      const block = result?.turnSystemContext?.[1] ?? '';
      expect(block).toContain('<role_mail_permission>');
      expect(block).toContain('未读取：邮件 — 这位角色没开邮件权限（邮箱本身已连接）');
      expect(block).toContain('Unread: mail — this role has no mail permission (the mailbox itself is connected)');
      expect(block).toContain('这位角色没有开邮件权限，草稿没有存进邮箱');
      expect(block).toContain('This role has no mail permission, the draft was not saved to the mailbox');
      expect(block).toContain('技能与工具');
      expect(block).toContain('Skills and tools');
      expect(block).toContain('Never say the mailbox is not connected');
    });

    it('connector off + role with mail does not inject <role_mail_permission>', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n邮件助手');
      runtimeRole.value = { id: 'mail-role', tools: ['mail', 'calendar'] };
      enabledNativeRef.value = ['calendar'];

      const result = await buildCronAgentRunOptions('mail-role', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n邮件助手', calendarBlock]);
    });

    it('connector off + role without mail (both missing) keeps old not-connected path with no block', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['calendar'];

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it.each([['mail'], ['mail_draft']])('connector on + role declaring %s (both present) does not inject block', async (mailTool) => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n邮件助手');
      runtimeRole.value = { id: 'mail-role', tools: ['calendar', mailTool] };
      enabledNativeRef.value = ['mail', 'calendar'];

      const result = await buildCronAgentRunOptions('mail-role', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n邮件助手', calendarBlock]);
    });

    it('role with no declared tools does not inject <role_mail_permission>', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n通用角色');
      runtimeRole.value = { id: 'no-tools-role', tools: [] };
      enabledNativeRef.value = ['mail'];

      const result = await buildCronAgentRunOptions('no-tools-role', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n通用角色']);
    });

    it('enabled mail connector with failed/not_authorized readiness does NOT claim mailbox is connected', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      mailConnectorRef.value = {
        getCachedStatus: () => ({ connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] }),
        getStatus: async () => ({ connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] }),
      };

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it('enabled mail connector with unavailable readiness does NOT claim mailbox is connected', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      mailConnectorRef.value = {
        getCachedStatus: () => ({ connected: false, readiness: 'unavailable', capabilities: [] }),
        getStatus: async () => ({ connected: false, readiness: 'unavailable', capabilities: [] }),
      };

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it('cold-start unchecked mail connector whose passive getStatus reports not_authorized does NOT claim mailbox is connected', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      const getStatus = vi.fn(async () => ({
        connected: false,
        readiness: 'failed' as const,
        errorCode: 'not_authorized' as const,
        capabilities: [],
      }));
      mailConnectorRef.value = {
        getCachedStatus: () => ({ connected: false, readiness: 'unchecked', capabilities: [] }),
        getStatus,
      };

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(getStatus).toHaveBeenCalledTimes(1);
      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it('enabled mail connector not registered in ConnectorRegistry fails closed (no block)', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      mailConnectorRef.value = undefined;

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it('enabled mail connector whose getStatus throws fails closed (no block)', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      mailConnectorRef.value = {
        getCachedStatus: () => ({ connected: false, readiness: 'unchecked', capabilities: [] }),
        getStatus: async () => { throw new Error('probe failed'); },
      };

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(result?.turnSystemContext).toEqual(['## 角色记忆索引\n日程顾问', calendarBlock]);
    });

    it('enabled mail connector with ready status injects <role_mail_permission> without re-probing', async () => {
      buildRoleContextBlock.mockResolvedValue('## 角色记忆索引\n日程顾问');
      runtimeRole.value = { id: 'calendar-only', tools: ['calendar'] };
      enabledNativeRef.value = ['mail'];
      const getStatus = vi.fn(async () => ({ connected: true, readiness: 'ready' as const, capabilities: [] }));
      mailConnectorRef.value = {
        getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
        getStatus,
      };

      const result = await buildCronAgentRunOptions('calendar-only', '/workspace');

      expect(getStatus).not.toHaveBeenCalled();
      expect(result?.turnSystemContext).toHaveLength(3);
      expect(result?.turnSystemContext?.[2]).toEqual(calendarBlock);
      expect(result?.turnSystemContext?.[1]).toContain('<role_mail_permission>');
    });
  });
});
