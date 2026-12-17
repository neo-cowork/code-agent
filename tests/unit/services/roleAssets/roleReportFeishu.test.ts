import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type * as lark from '@larksuiteoapi/node-sdk';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import { ChannelManager } from '../../../../src/host/channels/channelManager';
import { ChannelAgentBridge } from '../../../../src/host/channels/channelAgentBridge';
import { TelegramChannel } from '../../../../src/host/channels/telegram/telegramChannel';
import { reportTarget as telegramReportTarget } from '../../../../src/host/channels/telegram/reportTarget';
import { getHostUiLocale } from '../../../../src/host/config/hostUiLocale';
import {
  beginReportRouting,
  installReportDelivery,
  reportDelivery,
  settleReport,
} from '../../../../src/host/services/roleAssets/roleReportRouting';
import { ROLE_PROACTIVITY } from '../../../../src/shared/constants';
import type { FeishuChannelConfig, TelegramChannelConfig } from '../../../../src/shared/contract/channel';

vi.unmock('better-sqlite3');

const sdkHarness = vi.hoisted(() => ({
  db: null as Database.Database | null,
  dispatchers: new Map<string, lark.EventDispatcher>(),
  sentCards: [] as Array<{
    receiveIdType: string;
    receiveId: string;
    msgType: string;
    card: Record<string, unknown>;
    messageId: string;
  }>,
  createHandler: null as ((params: {
    params: { receive_id_type: string };
    data: { receive_id: string; msg_type: string; content: string };
  }) => Promise<unknown>) | null,
  logs: [] as Array<{ context: string; level: string; message: string; payload?: unknown }>,
  msgSeq: 0,
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => sdkHarness.db }),
}));

vi.mock('../../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: vi.fn(() => 'en'),
}));

vi.mock('../../../../src/host/channels/feishu/feishuWsHolderLock', () => ({
  claimFeishuWsHolderLock: () => ({ otherHolderDetected: false }),
  releaseFeishuWsHolderLock: () => undefined,
}));

vi.mock('../../../../src/host/services/infra/logger', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/host/services/infra/logger')>(
    '../../../../src/host/services/infra/logger',
  );
  return {
    ...actual,
    createLogger: (context: string, options?: Parameters<typeof actual.createLogger>[1]) => {
      const created = actual.createLogger(context, options);
      if (context === 'FeishuChannel' || context === 'RoleReportDelivery') {
        for (const level of ['info', 'warn', 'error'] as const) {
          const orig = created[level].bind(created);
          created[level] = ((message: string, payload?: unknown) => {
            sdkHarness.logs.push({ context, level, message, payload });
            return orig(message, payload as never);
          }) as typeof created[typeof level];
        }
      }
      return created;
    },
  };
});

vi.mock('@larksuiteoapi/node-sdk', async () => {
  const actual = await vi.importActual<typeof import('@larksuiteoapi/node-sdk')>(
    '@larksuiteoapi/node-sdk',
  );
  class StubClient {
    im = {
      message: {
        create: async (args: {
          params: { receive_id_type: string };
          data: { receive_id: string; msg_type: string; content: string };
        }) => {
          if (sdkHarness.createHandler) {
            return sdkHarness.createHandler(args);
          }
          const messageId = `om_msg_${++sdkHarness.msgSeq}`;
          sdkHarness.sentCards.push({
            receiveIdType: args.params.receive_id_type,
            receiveId: args.data.receive_id,
            msgType: args.data.msg_type,
            card: JSON.parse(args.data.content) as Record<string, unknown>,
            messageId,
          });
          return { code: 0, data: { message_id: messageId, chat_id: args.data.receive_id } };
        },
      },
    };
    contact = {
      user: {
        get: async () => ({ code: 0, data: { user: { name: 'Alice' } } }),
      },
    };
    request = async () => ({ code: 0, bot: { open_id: 'ou_bot_self' } });
  }
  class StubWSClient {
    private appId: string;
    private onReady?: () => void;
    constructor(opts: { appId: string; onReady?: () => void }) {
      this.appId = opts.appId;
      this.onReady = opts.onReady;
    }
    async start(params: { eventDispatcher: lark.EventDispatcher; onReady?: () => void }) {
      sdkHarness.dispatchers.set(this.appId, params.eventDispatcher);
      (params.onReady ?? this.onReady)?.();
    }
    close() {
      // Stub socket close
    }
  }
  return {
    ...actual,
    Client: StubClient,
    WSClient: StubWSClient,
  };
});

const APP_ID = 'cli_feishu_test_app';
const APP_SECRET = 'sec_feishu_test_secret';
const DM_CHAT = 'oc_dm_private_1234';
const OWNER_OPEN_ID = 'ou_owner_paired_1';
const OTHER_OPEN_ID = 'ou_other_operator_2';
const CALLBACK_TOKEN = 'c-secret-callback-token-9999';

function buildInboundMessageEvent(overrides: {
  messageId?: string;
  chatId?: string;
  chatType?: 'p2p' | 'group';
  senderOpenId?: string;
  senderType?: string;
  text?: string;
} = {}) {
  return {
    schema: '2.0',
    header: {
      event_id: `evt_${overrides.messageId ?? '1'}`,
      event_type: 'im.message.receive_v1',
      create_time: '1700000000000',
      app_id: APP_ID,
      tenant_key: 'tenant_test',
    },
    event: {
      sender: {
        sender_id: { open_id: overrides.senderOpenId ?? OWNER_OPEN_ID, user_id: 'u_owner' },
        sender_type: overrides.senderType ?? 'user',
      },
      message: {
        message_id: overrides.messageId ?? `om_in_${++sdkHarness.msgSeq}`,
        create_time: '1700000000000',
        chat_id: overrides.chatId ?? DM_CHAT,
        chat_type: overrides.chatType ?? 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: overrides.text ?? 'hello bot' }),
      },
    },
  };
}

function buildCardActionEvent(params: {
  appId?: string | null;
  host?: string | null;
  actionTag?: string | null;
  actionValue?: Record<string, unknown> | null;
  chatId?: string | null;
  messageId?: string | null;
  operatorOpenId?: string | null;
  operatorExtra?: Record<string, unknown>;
  contextExtra?: Record<string, unknown>;
  eventExtra?: Record<string, unknown>;
  omitContext?: boolean;
  omitOperator?: boolean;
}) {
  const context: Record<string, unknown> = { ...(params.contextExtra ?? {}) };
  if (params.messageId !== null) context.open_message_id = params.messageId;
  if (params.chatId !== null) context.open_chat_id = params.chatId;

  const operator: Record<string, unknown> = { tenant_key: 'tenant_test', ...(params.operatorExtra ?? {}) };
  if (params.operatorOpenId !== null) operator.open_id = params.operatorOpenId;

  const event: Record<string, unknown> = {
    token: CALLBACK_TOKEN,
    action: {
      ...(params.actionTag !== null ? { tag: params.actionTag ?? 'button' } : {}),
      ...(params.actionValue !== null ? { value: params.actionValue } : {}),
    },
    ...(params.host !== null ? { host: params.host ?? 'im_message' } : {}),
    ...(params.omitContext ? {} : { context }),
    ...(params.omitOperator ? {} : { operator }),
    ...(params.eventExtra ?? {}),
  };

  const header: Record<string, unknown> = {
    event_id: `evt_cb_${++sdkHarness.msgSeq}`,
    event_type: 'card.action.trigger',
    create_time: '1700000001000',
    tenant_key: 'tenant_test',
  };
  if (params.appId !== null) header.app_id = params.appId ?? APP_ID;

  return { schema: '2.0', header, event };
}

function extractCardElements(card: Record<string, unknown>) {
  const body = card.body as { elements: Array<Record<string, unknown>> };
  return body.elements;
}

function extractButtonAction(card: Record<string, unknown>): { text: string; action: string } | undefined {
  const btn = extractCardElements(card).find(e => e.tag === 'button');
  if (!btn) return undefined;
  const text = (btn.text as { content: string }).content;
  const behaviors = btn.behaviors as Array<{ type: string; value: { action: string } }>;
  return { text, action: behaviors[0].value.action };
}

function extractCardText(card: Record<string, unknown>): string {
  const div = extractCardElements(card).find(e => e.tag === 'div');
  return (div?.text as { content: string }).content;
}

describe('Feishu role report delivery & card callback through ChannelManager / ChannelAgentBridge', () => {
  let db: Database.Database;
  let manager: ChannelManager;
  let bridge: ChannelAgentBridge;
  let feishuAccountId: string;

  async function setupBridge(feishuOverrides: Partial<FeishuChannelConfig> = {}) {
    manager = ChannelManager.getInstance();
    await manager.disconnectAll();
    // Clear any residual accounts from other suites
    for (const acc of manager.getAccounts()) {
      await manager.deleteAccount(acc.id);
    }
    vi.spyOn(manager, 'loadAccounts').mockResolvedValue(undefined);
    vi.spyOn(manager as unknown as { saveAccounts: () => void }, 'saveAccounts').mockImplementation(() => undefined);

    const config: FeishuChannelConfig = {
      type: 'feishu',
      appId: APP_ID,
      appSecret: APP_SECRET,
      useWebSocket: true,
      inboundAllowlist: [OWNER_OPEN_ID],
      outboundAllowlist: [DM_CHAT],
      ...feishuOverrides,
    };
    const account = await manager.addAccount('Feishu Test Bot', 'feishu', config);
    feishuAccountId = account.id;

    bridge = new ChannelAgentBridge({
      configService: {} as never,
    });
    // Prevent real agent turn dispatch on inbound DM confirmation messages
    vi.spyOn(
      bridge as unknown as { handleChannelMessage: () => Promise<void> },
      'handleChannelMessage',
    ).mockResolvedValue(undefined);
    await bridge.initialize();
  }

  async function confirmFeishuDm(overrides: Parameters<typeof buildInboundMessageEvent>[0] = {}) {
    const dispatcher = sdkHarness.dispatchers.get(APP_ID);
    if (!dispatcher) throw new Error('Feishu EventDispatcher not registered');
    await dispatcher.invoke(buildInboundMessageEvent(overrides), { needCheck: false });
  }

  async function enableFeishuForRole(role = 'Launch') {
    await confirmFeishuDm();
    const delivery = reportDelivery()!;
    const dest = delivery.settings(role).destinations.find(d => d.label.includes('Feishu'));
    if (!dest) throw new Error('Expected confirmed Feishu destination');
    delivery.set(role, dest.value);
    return dest.value;
  }

  async function deliverReport(sessionId: string, body: string, role = 'Launch') {
    const raw = `${body}\n<decision>report</decision>`;
    const messageId = `${sessionId}-assistant`;
    db.prepare(`INSERT INTO sessions(id,origin,title,model_provider,model_name,created_at,updated_at)
      VALUES(?,?,'Wake','test','test',1,1)`).run(
      sessionId,
      JSON.stringify({ kind: 'cron', name: 'role-cadence', metadata: { roleId: role } }),
    );
    db.prepare("INSERT INTO messages(id,session_id,content,role,timestamp) VALUES(?,?,?,'assistant',1)")
      .run(messageId, sessionId, raw);

    const beforeCount = sdkHarness.sentCards.length;
    const finish = beginReportRouting(sessionId, role);
    settleReport(role, sessionId, 'report', raw, messageId);
    finish();

    await vi.waitFor(() => {
      const row = db.prepare('SELECT state, receipts FROM role_report_outbox WHERE report=?').get(sessionId) as
        { state: string; receipts: string } | undefined;
      expect(row?.state).toBe('sent');
    });

    const deliveredCards = sdkHarness.sentCards.slice(beforeCount);
    const finalCard = deliveredCards[deliveredCards.length - 1];
    const button = extractButtonAction(finalCard.card);
    if (!button) throw new Error('Missing report button on final card');
    return {
      sessionId,
      messageId,
      receipt: finalCard.messageId,
      action: button.action,
      deliveredCards,
    };
  }

  async function invokeCardCallback(payload: Record<string, unknown>, appId = APP_ID) {
    const dispatcher = sdkHarness.dispatchers.get(appId);
    if (!dispatcher) throw new Error(`No dispatcher for ${appId}`);
    return dispatcher.invoke(payload, { needCheck: false }) as Promise<Record<string, unknown> | undefined>;
  }

  beforeEach(async () => {
    sdkHarness.dispatchers.clear();
    sdkHarness.sentCards.length = 0;
    sdkHarness.logs.length = 0;
    sdkHarness.createHandler = null;
    sdkHarness.msgSeq = 0;
    vi.mocked(getHostUiLocale).mockReturnValue('en');

    db = new Database(':memory:');
    applyTestSessionSchema(db);
    sdkHarness.db = db;

    await setupBridge();
  });

  afterEach(async () => {
    await bridge.shutdown();
    for (const acc of manager.getAccounts()) {
      await manager.deleteAccount(acc.id);
    }
    installReportDelivery();
    db.close();
    sdkHarness.db = null;
    vi.restoreAllMocks();
  });

  it('discovers a paired Feishu DM via SDK dispatch, defaults off, distinguishes Feishu and Telegram in picker, and rejects groups/guests/bots/Lark', async () => {
    const delivery = reportDelivery()!;
    expect(delivery.settings('Launch')).toEqual({ selected: null, destinations: [] });

    // Reject group, unpaired guest, bot sender
    await confirmFeishuDm({ chatType: 'group', chatId: 'oc_group_1' });
    await confirmFeishuDm({ senderOpenId: OTHER_OPEN_ID });
    await confirmFeishuDm({ senderType: 'bot' });
    expect(delivery.settings('Launch').destinations).toEqual([]);

    // Reject Lark account (out of scope)
    const larkAcc = await manager.addAccount('Lark Test', 'lark', {
      type: 'lark',
      appId: 'cli_lark_out_of_scope',
      appSecret: 'sec_lark',
      useWebSocket: true,
      inboundAllowlist: [OWNER_OPEN_ID],
      outboundAllowlist: [DM_CHAT],
    });
    await manager.connectAccount(larkAcc.id);
    const larkDispatcher = sdkHarness.dispatchers.get('cli_lark_out_of_scope')!;
    await larkDispatcher.invoke({
      ...buildInboundMessageEvent({ messageId: 'om_lark_1' }),
      header: { event_id: 'evt_lark', event_type: 'im.message.receive_v1', create_time: '1700000000000', app_id: 'cli_lark_out_of_scope' },
    }, { needCheck: false });
    expect(delivery.settings('Launch').destinations).toEqual([]);

    // Confirm valid paired Feishu p2p DM
    await confirmFeishuDm({ text: "I'd like to receive launch updates here." });
    const enSettings = delivery.settings('Launch');
    expect(enSettings.selected).toBeNull();
    expect(enSettings.destinations).toEqual([
      { value: expect.stringMatching(/^[a-f0-9]{64}$/), label: 'Feishu · Feishu Test Bot · ••••1234' },
    ]);

    // Check ZH localization distinguishes Feishu cleanly
    vi.mocked(getHostUiLocale).mockReturnValue('zh');
    expect(delivery.settings('Launch').destinations[0].label).toBe('飞书 · Feishu Test Bot · ••••1234');
    vi.mocked(getHostUiLocale).mockReturnValue('en');

    // Also add a Telegram destination and verify both are distinguished in the same picker
    const tgConfig: TelegramChannelConfig = {
      type: 'telegram',
      botToken: '100:fixture',
      allowedUserIds: [42],
      outboundAllowlist: ['42'],
    };
    const tgAcc = await manager.addAccount('TG Alerts', 'telegram', tgConfig);
    const tgChannel = new TelegramChannel(tgAcc.id);
    await tgChannel.initialize(tgConfig);
    Object.assign(tgChannel, { _status: 'connected', bot: { botInfo: { id: 100 }, api: { sendMessage: vi.fn() } } });
    (manager as unknown as { activeChannels: Map<string, unknown> }).activeChannels.set(tgAcc.id, tgChannel);
    manager.emit('message', tgAcc.id, {
      id: 'tg-1',
      channelId: tgAcc.id,
      sender: { id: '42', name: 'Owner', isBot: false },
      context: { chatId: '42', chatType: 'p2p' },
      content: 'hi',
      timestamp: 1,
      ingressAuth: 'paired',
    });

    const bothLabels = delivery.settings('Launch').destinations.map(d => d.label);
    expect(bothLabels).toContain('Feishu · Feishu Test Bot · ••••1234');
    expect(bothLabels).toContain('Telegram · TG Alerts · ••••42');

    // Setting an unconfirmed target fails
    expect(() => delivery.set('Launch', 'unconfirmed-target')).toThrow('INVALID_REPORT_TARGET');
  });

  it('delivers multi-part V2 cards with View original report on the final part and reopens the exact original after a later report', async () => {
    await enableFeishuForRole('Launch');
    const longBody = 'First paragraph.\n\n' + 'A'.repeat(4200) + '\nLast line of original report.';
    const first = await deliverReport('wake-1', longBody);

    expect(first.deliveredCards).toHaveLength(3);
    expect(first.deliveredCards[0].receiveIdType).toBe('chat_id');
    expect(first.deliveredCards[0].receiveId).toBe(DM_CHAT);
    expect(first.deliveredCards[0].msgType).toBe('interactive');
    expect(first.deliveredCards[0].card.schema).toBe('2.0');
    expect((first.deliveredCards[0].card.config as Record<string, unknown>).update_multi).toBe(true);
    expect(extractButtonAction(first.deliveredCards[0].card)).toBeUndefined();
    expect(extractButtonAction(first.deliveredCards[1].card)).toBeUndefined();
    expect(extractButtonAction(first.deliveredCards[2].card)).toEqual({
      text: 'View original report',
      action: expect.stringMatching(/^rr:[a-f0-9-]{36}$/),
    });
    expect(first.deliveredCards.map(c => extractCardText(c.card)).join('')).toBe(longBody);

    // Deliver a later report for the same role
    const second = await deliverReport('wake-2', 'Later report body.');
    expect(second.deliveredCards).toHaveLength(1);
    const countBeforeClick = sdkHarness.sentCards.length;

    // Click the OLD card's button -> must resolve wake-1's exact original body, never wake-2
    const resp = await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: first.action },
      chatId: DM_CHAT,
      messageId: first.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }));
    expect(resp).toEqual({});

    await vi.waitFor(() => expect(sdkHarness.sentCards.length).toBe(countBeforeClick + 3));
    const readback = sdkHarness.sentCards.slice(countBeforeClick);
    expect(readback.map(c => extractCardText(c.card)).join('')).toBe(longBody);
    expect(readback.every(c => extractButtonAction(c.card) === undefined)).toBe(true);
  });

  it('fails closed on wrong operator for Feishu report callback', async () => {
    // Allow OTHER_OPEN_ID in inboundAllowlist too so only the operator-match check distinguishes the bound sender
    const acc = manager.getAccount(feishuAccountId)!;
    (acc.config as FeishuChannelConfig).inboundAllowlist = [OWNER_OPEN_ID, OTHER_OPEN_ID];

    await enableFeishuForRole('Launch');
    const delivered = await deliverReport('wake-op', 'Acme contract due at 11:00.');
    const countBefore = sdkHarness.sentCards.length;

    const resp = await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OTHER_OPEN_ID,
    }));

    expect(resp).toEqual({
      toast: { type: 'warning', content: 'This report is no longer available.' },
    });
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(sdkHarness.sentCards.length).toBe(countBefore);
  });

  it('fails closed on wrong app, replaced account, wrong chat, wrong receipt, forwarded/missing metadata, revoked/re-granted consent, and missing/changed source', async () => {
    await enableFeishuForRole('Launch');
    const delivered = await deliverReport('wake-sec', 'Sensitive launch contract brief.');
    const countBefore = sdkHarness.sentCards.length;
    const deniedToast = { toast: { type: 'warning', content: 'This report is no longer available.' } };

    // 1. Wrong app_id
    expect(await invokeCardCallback(buildCardActionEvent({
      appId: 'cli_wrong_app',
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 2. Wrong chat
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: 'oc_other_chat_9999',
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 3. Wrong receipt
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: 'om_wrong_receipt',
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 4. Forwarded metadata
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
      contextExtra: { forward_origin: 'oc_src' },
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
      eventExtra: { forwarded: true },
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
      contextExtra: { root_id: 'om_parent' },
    }))).toEqual(deniedToast);

    // 5. Missing metadata (host, context, operator, app_id, action tag, malformed action)
    expect(await invokeCardCallback(buildCardActionEvent({
      host: null,
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      omitContext: true,
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      omitOperator: true,
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      appId: null,
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionTag: 'select_static',
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: 'rr:not-a-uuid' },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 6. Outbound allowlist removed fails closed
    const acc = manager.getAccount(feishuAccountId)!;
    (acc.config as FeishuChannelConfig).outboundAllowlist = [];
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    (acc.config as FeishuChannelConfig).outboundAllowlist = [DM_CHAT];

    // 7. Replaced appSecret fails closed
    (acc.config as FeishuChannelConfig).appSecret = 'sec_rotated_other';
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);
    (acc.config as FeishuChannelConfig).appSecret = APP_SECRET;

    // 8. Changed source fails closed
    db.prepare('UPDATE messages SET content=? WHERE id=?')
      .run('Tampered body\n<decision>report</decision>', delivered.messageId);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 9. Missing source fails closed
    db.prepare('DELETE FROM messages WHERE id=?').run(delivered.messageId);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // 10. Revoked consent AND re-granted consent fail closed for old card
    const fresh = await deliverReport('wake-revoke', 'Before revoke.');
    const countAfterFresh = sdkHarness.sentCards.length;
    const delivery = reportDelivery()!;
    delivery.set('Launch', null);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: fresh.action },
      chatId: DM_CHAT,
      messageId: fresh.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    // Re-grant same DM -> new generation, old card MUST still be denied!
    const target = delivery.settings('Launch').destinations[0].value;
    delivery.set('Launch', target);
    expect(await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: fresh.action },
      chatId: DM_CHAT,
      messageId: fresh.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }))).toEqual(deniedToast);

    await new Promise(resolve => setTimeout(resolve, 25));
    expect(sdkHarness.sentCards.length).toBe(countAfterFresh);
    expect(countAfterFresh).toBe(countBefore + 1);
  });

  it('stops readback if consent is revoked immediately after prompt acknowledgment', async () => {
    await enableFeishuForRole('Launch');
    const delivered = await deliverReport('wake-race', 'Race body.');
    const countBefore = sdkHarness.sentCards.length;

    const resp = await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }));
    expect(resp).toEqual({});
    // Withdraw consent before setImmediate readback runs
    reportDelivery()!.set('Launch', null);

    await new Promise(resolve => setTimeout(resolve, 30));
    expect(sdkHarness.sentCards.length).toBe(countBefore);
  });

  it('retries 429, marks 4xx failed, quarantines ambiguous errors, and preserves legacy Telegram role_report_dm rows', async () => {
    await enableFeishuForRole('Launch');

    // Rate limit 429 -> pending with retry, then succeeds on flush
    sdkHarness.createHandler = async () => {
      sdkHarness.createHandler = null;
      throw { response: { status: 429, headers: { 'retry-after': '1' }, data: { code: 99991400 } } };
    };
    reportDelivery()!.settle('Launch', 'r-429', 'report', 'Retry me\n<decision>report</decision>');
    await vi.waitFor(() => {
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-429')).toEqual({ state: 'pending' });
    });
    db.prepare('UPDATE role_report_outbox SET retry_at=0 WHERE report=?').run('r-429');
    await reportDelivery()!.flush();
    expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-429')).toEqual({ state: 'sent' });

    // Rate limit HTTP 400 + Feishu code 230020 (thrown) -> pending, then succeeds on retry
    sdkHarness.createHandler = async () => {
      sdkHarness.createHandler = null;
      throw { response: { status: 400, data: { code: 230020 } } };
    };
    reportDelivery()!.settle('Launch', 'r-230020-http', 'report', 'Retry 230020 HTTP\n<decision>report</decision>');
    await vi.waitFor(() => {
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-230020-http')).toEqual({ state: 'pending' });
    });
    db.prepare('UPDATE role_report_outbox SET retry_at=0 WHERE report=?').run('r-230020-http');
    await reportDelivery()!.flush();
    expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-230020-http')).toEqual({ state: 'sent' });

    // Rate limit non-throwing response code 230020 -> pending, then succeeds on retry
    sdkHarness.createHandler = async () => {
      sdkHarness.createHandler = null;
      return { code: 230020, msg: 'rate limited' };
    };
    reportDelivery()!.settle('Launch', 'r-230020-resp', 'report', 'Retry 230020 resp\n<decision>report</decision>');
    await vi.waitFor(() => {
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-230020-resp')).toEqual({ state: 'pending' });
    });
    db.prepare('UPDATE role_report_outbox SET retry_at=0 WHERE report=?').run('r-230020-resp');
    await reportDelivery()!.flush();
    expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-230020-resp')).toEqual({ state: 'sent' });

    // 4xx permanent error -> failed
    sdkHarness.createHandler = async () => {
      sdkHarness.createHandler = null;
      throw { response: { status: 400, data: { code: 230001 } } };
    };
    reportDelivery()!.settle('Launch', 'r-400', 'report', 'Bad req\n<decision>report</decision>');
    await vi.waitFor(() => {
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-400')).toEqual({ state: 'failed' });
    });

    // Ambiguous network drop -> quarantined as ambiguous and never replayed
    const countBeforeAmbig = sdkHarness.sentCards.length;
    sdkHarness.createHandler = async () => {
      throw new Error('socket hang up');
    };
    reportDelivery()!.settle('Launch', 'r-ambig', 'report', 'Uncertain\n<decision>report</decision>');
    await vi.waitFor(() => {
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-ambig')).toEqual({ state: 'ambiguous' });
    });
    sdkHarness.createHandler = null;
    await reportDelivery()!.flush();
    expect(sdkHarness.sentCards.length).toBe(countBeforeAmbig);

    // Legacy Telegram role_report_dm row (sender = NULL) is preserved across refresh
    const tgConfig: TelegramChannelConfig = {
      type: 'telegram',
      botToken: '100:legacy',
      allowedUserIds: [42],
      outboundAllowlist: ['42'],
    };
    const tgAcc = await manager.addAccount('Legacy TG', 'telegram', tgConfig);
    const tgTarget = telegramReportTarget(tgAcc.id, tgConfig, '42')!;
    db.prepare('INSERT INTO role_report_dm(target,account,chat,sender) VALUES(?,?,?,NULL)')
      .run(tgTarget, tgAcc.id, '42');
    manager.emit('accounts_changed', manager.getAccounts());
    const surviving = db.prepare('SELECT target,account,chat,sender FROM role_report_dm WHERE target=?').get(tgTarget);
    expect(surviving).toEqual({ target: tgTarget, account: tgAcc.id, chat: '42', sender: null });
  });

  it('bounds a hanging Feishu send with a timeout so the shared flush queue recovers for subsequent reports', async () => {
    await enableFeishuForRole('Launch');
    vi.useFakeTimers();
    try {
      sdkHarness.createHandler = () => new Promise(() => {
        // Never settles to simulate a hung Feishu HTTP connection
      });
      reportDelivery()!.settle('Launch', 'r-hung', 'report', 'Hung report\n<decision>report</decision>');
      await vi.advanceTimersByTimeAsync(ROLE_PROACTIVITY.REPORT_SEND_TIMEOUT_MS + 50);

      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-hung')).toEqual({ state: 'ambiguous' });

      // Subsequent report must still drain because flush() released its running lock
      sdkHarness.createHandler = null;
      reportDelivery()!.settle('Launch', 'r-after-hung', 'report', 'Follow-up report\n<decision>report</decision>');
      await vi.advanceTimersByTimeAsync(50);
      expect(db.prepare('SELECT state FROM role_report_outbox WHERE report=?').get('r-after-hung')).toEqual({ state: 'sent' });
    } finally {
      sdkHarness.createHandler = null;
      vi.useRealTimers();
    }
  });

  it('logs structured callback outcomes with receipt and allow/deny while redacting bodies, actions, tokens and private IDs', async () => {
    await enableFeishuForRole('Launch');
    const secretBody = 'TOP_SECRET_REPORT_BODY_XYZ';
    const delivered = await deliverReport('wake-log', secretBody);
    sdkHarness.logs.length = 0;

    // Allowed click
    await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }));
    await vi.waitFor(() => expect(sdkHarness.logs.some(l => l.message === 'Report readback sent')).toBe(true));

    // Denied click
    reportDelivery()!.set('Launch', null);
    await invokeCardCallback(buildCardActionEvent({
      actionValue: { action: delivered.action },
      chatId: DM_CHAT,
      messageId: delivered.receipt,
      operatorOpenId: OWNER_OPEN_ID,
    }));

    const callbackLogs = sdkHarness.logs.filter(l => l.message === 'Feishu report callback handled');
    expect(callbackLogs).toHaveLength(2);
    expect(callbackLogs[0].payload).toEqual({ receipt: delivered.receipt, allowed: true, reason: 'ok' });
    expect(callbackLogs[1].payload).toEqual({ receipt: delivered.receipt, allowed: false, reason: 'denied' });

    const serialized = JSON.stringify(sdkHarness.logs);
    for (const forbidden of [secretBody, delivered.action, CALLBACK_TOKEN, DM_CHAT, OWNER_OPEN_ID, APP_ID, APP_SECRET, feishuAccountId]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});
