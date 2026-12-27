// Host tool exposure for native connectors must not inherit the stricter matcher used by the
// schedule confirm card precheck: foreground turns and scheduled runs (deferred preload) still
// need the Reminders tools for reminder reads/edits, including the built-in multi-source templates.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enabledNative: [] as string[] }));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ connectors: { enabledNative: mocks.enabledNative } }),
    getApiKey: () => undefined,
  }),
}));

import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { getNativeConnectorToolNamesForIntent } from '../../../src/host/connectors/nativeConnectorIntent';
import { buildCronAgentPrompt } from '../../../src/host/cron/cronAgentPrompt';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';

const REMINDER_TOOLS = ['reminders', 'reminders_create', 'reminders_update', 'reminders_delete'];

function enableReadyReminders(): void {
  mocks.enabledNative = ['reminders'];
  const registry = getConnectorRegistry();
  registry.configure([]);
  registry.register({
    id: 'reminders',
    label: 'reminders',
    capabilities: ['get_status'],
    getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: ['get_status'] }),
    async getStatus() { return this.getCachedStatus!(); },
    async execute() { return { data: null }; },
  });
}

function templateRunPrompt(id: string, locale: 'zh' | 'en'): string {
  const template = CRON_TEMPLATES.find((entry) => entry.id === id);
  if (!template) throw new Error(`template ${id} not found`);
  const { agentPrompt } = template.generate({}, locale);
  return buildCronAgentPrompt(agentPrompt, null, false, new Date('2026-12-16T01:00:00.000Z'), undefined, undefined, 'Asia/Shanghai');
}

describe('getNativeConnectorToolNamesForIntent keeps Reminders tools for reminder reads in schedule wording', () => {
  beforeEach(() => {
    enableReadyReminders();
  });

  it.each([
    '每天早上9点查看待办事项并整理成清单',
    '每天早上9点提醒我查看待办，现在先帮我看一下今天的待办',
  ])('exposes Reminders read and write tools for %s', (userText) => {
    expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual(expect.arrayContaining(REMINDER_TOOLS));
  });

  describe.each(['zh', 'en'] as const)('built-in template run prompts (%s)', (locale) => {
    it.each(['daily-lookahead', 'weekly-review'])('exposes Reminders tools when %s fires', (id) => {
      const userText = templateRunPrompt(id, locale);
      expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual(expect.arrayContaining(REMINDER_TOOLS));
    });
  });

  it('keeps the Reminders tools on the foreground allowlist for the mixed schedule + read-now sentence', async () => {
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { isToolDeniedByRunPolicy } = await import('../../../src/host/tools/runToolPolicy');
    const allowedToolNames = getTextForegroundToolNamesForPrompt('每天早上9点提醒我查看待办，现在先帮我看一下今天的待办');
    for (const toolName of REMINDER_TOOLS) {
      expect(isToolDeniedByRunPolicy({ allowedToolNames }, toolName)).toBe(false);
    }
  });

  it('still withholds Reminders for a plain notification-style scheduled task', () => {
    expect(getNativeConnectorToolNamesForIntent({ userText: '每天早上10点提醒我喝水' })).toEqual([]);
  });
});

describe('private read continuation after a declined lookup', () => {
  beforeEach(enableReadyReminders);
  const priorMessages = [{ role: 'user' as const, content: 'Show my reminders' }];

  it.each(['OK, go ahead and read them.', '好的，继续查看吧'])('exposes only the read tool for %s', userText => {
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages })).toEqual(['reminders']);
  });

  it('keeps bare acknowledgements, unrelated topics and excluded connectors out', () => {
    const userText = 'OK, go ahead and read them.';
    expect(getNativeConnectorToolNamesForIntent({ userText: 'OK', priorMessages })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages, allowedConnectorIds: ['mail'] })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({
      userText, priorMessages: [...priorMessages, { role: 'user', content: 'Show my files' }],
    })).toEqual([]);
  });
});

it('keeps inherited calendar scope beyond a short acknowledgement despite a partial view', () => {
  mocks.enabledNative = ['calendar'];
  const registry = getConnectorRegistry();
  registry.configure([]);
  registry.register({
    id: 'calendar', label: 'calendar', capabilities: ['get_status'],
    getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: ['get_status'] }),
    async getStatus() { return this.getCachedStatus!(); },
    async execute() { return { data: null }; },
  });
  const priorMessages = ['在日历加个会', '好吧'].map(content => ({ role:'user' as const, content }));
  const input = { userText: '改到下午4点', priorMessages, signals: { calendar:false, reminders:false, mail:false } };
  expect(getNativeConnectorToolNamesForIntent(input)).toContain('calendar_create_event');
  expect(getNativeConnectorToolNamesForIntent({...input, allowedConnectorIds:['mail']})).not.toContain('calendar_create_event');
  expect(getNativeConnectorToolNamesForIntent({...input, userText:'换个话题', signals: {...input.signals, newTopic:true}})).not.toContain('calendar_create_event');
});
