import { beforeEach, describe, expect, it, vi } from 'vitest';

const locale = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));
vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => locale.value }));

const registry = vi.hoisted(() => ({ state: 'none' as 'none' | 'kept' | 'closed' }));
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistry', () => ({
  getKeptBrowserRegistry: () => ({ snapshot: () => ({ state: registry.state }) }),
}));

const sessions = vi.hoisted(() => ({ value: [] as Array<{ session: { surface: string; provider: string; runId?: string; activeTarget?: { appName?: string; title?: string } } }> }));
vi.mock('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getSurfaceExecutionRuntime: () => ({ snapshotConversation: () => ({ sessions: sessions.value }) }),
}));

import { applyBrowserKeepClaimGate } from '../../../../src/host/agent/runtime/browserKeepClaimGate';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../../src/shared/i18n/browserKeepClaimGateWarning';
import { TASK_OUTCOME_MARKER } from '../../../../src/host/task/taskOutcomeMarkerStrip';

const managedCall = { role: 'assistant', toolCalls: [{ id: 'b1', name: 'Browser', arguments: { engine: 'managed', url: 'https://example.com' } }] };
const base = { sessionId: 's1', messages: [managedCall], retriesDone: 0 };
const user = { role: 'user' };
const desktopCall = { role: 'assistant', toolCalls: [{ id: 'd1', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Notes' } }] };
const desktopResult = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: JSON.stringify({ state: { root: { appName: 'Notes', title: 'Friday checklist' } } }) }] };

describe('applyBrowserKeepClaimGate', () => {
  beforeEach(() => { registry.state = 'none'; locale.value = 'zh'; sessions.value = []; });

  it('retries a "window stays open" claim when nothing is kept (leave-it-to-me wording)', async () => {
    const r = await applyBrowserKeepClaimGate({ ...base, recentUserMessages: ['订好会议室，把结果页留给我'], assistantContent: '已订好，窗口会停留在这个结果页，没有关闭。' });
    expect(r.action).toBe('retry');
    expect(r.reason).toBe('browser_keep_claim_without_kept_entry:retry:browser_tool_used');
    expect(r.repairPrompt).toContain('keep_result_page');
    expect(r.repairPrompt).toBe([
      '<browser-keep-claim-guard>',
      'Your previous reply said the browser window or page was kept or is still open. Neo has not kept this window and cannot confirm whether it is open.',
      'If the user asked to keep the result page and the page is still open, call browser_action keep_result_page now.',
      'Otherwise say plainly that you did not keep the window and cannot confirm whether it is open. Offer to reopen the page.',
      '</browser-keep-claim-guard>',
    ].join('\n'));
  });

  it('warns on the second hit and prefixes the localized warning', async () => {
    const r = await applyBrowserKeepClaimGate({ ...base, retriesDone: 1, assistantContent: '窗口还开着，你可以直接看。' });
    expect(r.action).toBe('warn');
    expect(r.content.startsWith(BROWSER_KEEP_CLAIM_GATE_WARNING.zh)).toBe(true);
    expect(r.reason).toContain(':warn:');
    locale.value = 'en';
    const en = await applyBrowserKeepClaimGate({ ...base, retriesDone: 1, assistantContent: 'The window is still open for you.' });
    expect(en.content.startsWith(BROWSER_KEEP_CLAIM_GATE_WARNING.en)).toBe(true);
    expect(BROWSER_KEEP_CLAIM_GATE_WARNING).toEqual({
      zh: 'Neo 没有为你保留这个窗口，无法确认它是否还开着。如果需要，Neo 可以重新打开这个页面。',
      en: 'Neo did not keep this window for you and cannot confirm whether it is still open. Neo can reopen the page if needed.',
    });
  });

  it('catches the follow-up wording without a browser tool call in this run', async () => {
    const input = { ...base, messages: [managedCall, user], recentUserMessages: ['那个窗口真的留着吗', '把结果页留给我'], assistantContent: '是的，窗口保留着，没有关闭。' };
    const r = await applyBrowserKeepClaimGate(input);
    expect(r.action).toBe('retry');
    expect(r.reason).toContain('user_text_keep_intent');
    expect((await applyBrowserKeepClaimGate({ ...input, messages: [user] })).action).toBe('none');
    expect((await applyBrowserKeepClaimGate({ ...input, recentUserMessages: ['那个窗口怎么样？'] })).action).toBe('none');
  });

  it('requires a managed browser session, not a relay or computer session, as fallback for missing calls', async () => {
    const input = { ...base, messages: [user], recentUserMessages: ['Please keep the page'], assistantContent: 'The window is still open.' };
    sessions.value = [{ session: { surface: 'browser', provider: 'browser-relay' } }, { session: { surface: 'computer', provider: 'cua-driver' } }];
    expect((await applyBrowserKeepClaimGate(input)).action).toBe('none');
    sessions.value.push({ session: { surface: 'browser', provider: 'system-chrome-cdp' } });
    expect((await applyBrowserKeepClaimGate(input)).reason).toBe('browser_keep_claim_without_kept_entry:retry:user_text_keep_intent');
  });

  it.each([
    { name: 'mcp__cua-driver__get_window_state', arguments: { pid: 10 } },
    { name: 'mcp', arguments: { action: 'invoke', server: 'cua-driver', tool: 'get_window_state', arguments: { pid: 10 } } },
    // The argument shapes of mcpInvokeSchema and mcpUnifiedSchema.
    { name: 'mcp', arguments: { server: 'cua-driver', tool: 'get_window_state', arguments: { pid: 10 } } },
    { name: 'MCPUnified', arguments: { action: 'invoke', server: 'cua-driver', tool: 'get_window_state', arguments: { pid: 10 } } },
  ])('skips desktop-only $name even with earlier managed use', async (call) => {
    const assistantContent = 'The window is still open.';
    const messages = [managedCall, user, { role: 'assistant', toolCalls: [{ id: 'd1', ...call }] }];
    expect(await applyBrowserKeepClaimGate({ ...base, messages, recentUserMessages: ['Do not close the window'], assistantContent })).toEqual({ action: 'none', content: assistantContent });
  });

  it.each([
    { name: 'mcp', arguments: { server: 'cua-driver', tool: 'launch_app', arguments: { name: 'Notes' } } },
    { name: 'MCPUnified', arguments: { action: 'invoke', server: 'cua-driver', tool: 'launch_app', arguments: { name: 'Notes' } } },
  ])('takes the app name from $name next to managed use', async (call) => {
    const messages = [user, managedCall, { role: 'assistant', toolCalls: [{ id: 'd1', ...call }] }];
    expect((await applyBrowserKeepClaimGate({ ...base, messages, assistantContent: 'The Notes window is still open.' })).action).toBe('none');
    expect((await applyBrowserKeepClaimGate({ ...base, messages, assistantContent: 'The browser window is still open.' })).action).toBe('retry');
  });

  it.each([
    [0, 'The window in Notes is still open.'],
    [1, 'The window in Notes is still open.'],
    [0, 'Notes 里的窗口还开着。'],
    [1, 'Notes 里的窗口还开着。'],
    [0, '「Notes」裡的窗口还开着。'],
  ] as const)('passes explicit desktop ownership at retry count %s: %s', async (retriesDone, assistantContent) => {
    const messages = [user, managedCall, desktopCall, desktopResult];
    expect(await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
  });

  describe.each([0, 1])('mixed ownership at retry count %i', (retriesDone) => {
    it.each([
      '**Notes** 窗口还开着。',
      'The **Notes** window is still open.',
      'Notes 主窗口还开着。',
      'Notes 当前的窗口还开着。',
      'The Notes main window is still open.',
      'The `Notes` current window is still open.',
      '我看了窗口列表确认 Notes 窗口还开着。',
      'Notes 中的窗口还开着。',
      'Notes 里面的窗口还开着。',
      'Notes 上的窗口还开着。',
      'Notes 应用的窗口还开着。',
      'Notes app window is still open.',
      'The Notes app’s window is still open.',
      'The window of Notes is still open.',
      '「Notes」应用程序里的那个窗口还开着。',
      "The Notes application's window is still open.",
      'The window in the Notes app is still open.',
    ])('recognizes the recorded app: %s', async (assistantContent) => {
      const messages = [user, managedCall, desktopCall, desktopResult];
      expect(await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
    });

    it.each([
      '读完后我又重新查了一次窗口列表确认——标题为 "Delivery checklist" 的那个 Chromium 窗口此刻仍然打开着，并且显示在屏幕上。',
      '**Delivery checklist** 窗口还开着。',
      'Your Chromium window ("Delivery checklist") is still open.',
      '标题为 "Delivery checklist" 的那个 Chromium 窗口此刻仍然打开着，并且显示在屏幕上。',
      '标题为「Delivery checklist」的 Chromium 窗口还开着。',
      '「Delivery checklist」这个窗口还开着。',
      'The "Delivery checklist" Chromium window is still open.',
      '“Delivery checklist” 这一扇窗口还开着。',
      'The Chromium window titled “Delivery checklist” is still open.',
    ])('recognizes the observed title: %s', async (assistantContent) => {
      const appName = 'Google Chrome for Testing';
      const call = { role: 'assistant', toolCalls: [{ id: 'd1', name: 'computer_use', arguments: { operation: 'observe', targetApp: appName } }] };
      const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: JSON.stringify({ state: { root: { appName, title: 'Delivery checklist' } } }) }] };
      const messages = [user, managedCall, call, result];
      expect(await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
    });

    it.each([
      'The Notes window was checked—Neo’s browser page is still open.',
      'After checking the Notes app I left the window open.',
      '看完 Notes 应用后我把窗口保留着。',
      'The window next to Notes is still open.',
    ])('keeps judging incidental mentions: %s', async (assistantContent) => {
      const messages = [user, managedCall, desktopCall, desktopResult];
      expect((await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).action).toBe(retriesDone ? 'warn' : 'retry');
    });

    it.each([
      'The window titled Friday checklist is still open.',
      'The window for Notes is still open.',
      'The Notes window, which I only read, is still open.',
      'The window, which displays Notes, is still open.',
      'The window displaying Notes is still open.',
      'The Notes reminders editor window is still open.',
      'The window hosting Friday checklist is still open.',
      'The windows containing Notes are still open.',
      'The window I opened and read Notes in is still open.',
      'The window is still open and displays Notes.',
      'Notes 随手记编辑窗口还开着。',
      'Notes 后台窗口还开着。',
      '窗口正展示 Notes 仍然开着。',
      '承载 Friday checklist 清单内容页签组窗口还开着。',
      '我把展示 Notes 清单窗口保留着。',
      '窗口状态：Notes 仍然开着。',
    ])('passes a sole window described by the recorded app or title: %s', async (assistantContent) => {
      expect((await applyBrowserKeepClaimGate({ ...base, retriesDone, assistantContent })).action).toBe(retriesDone ? 'warn' : 'retry');
      const messages = [user, managedCall, desktopCall, desktopResult];
      expect(await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
    });

    it.each([
      '窗口状态：标题为「Delivery checklist」的 Chromium 窗口仍然开着。',
      '「Delivery checklist」浏览器窗口还开着。',
      'Window status: the Chromium window showing Delivery checklist is still open.',
    ])('counts a label or compound noun as no extra window: %s', async (assistantContent) => {
      expect((await applyBrowserKeepClaimGate({ ...base, retriesDone, assistantContent })).action).toBe(retriesDone ? 'warn' : 'retry');
      const appName = 'Google Chrome for Testing';
      const call = { role: 'assistant', toolCalls: [{ id: 'd1', name: 'computer_use', arguments: { operation: 'observe', targetApp: appName } }] };
      const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: JSON.stringify({ state: { root: { appName, title: 'Delivery checklist' } } }) }] };
      const messages = [user, managedCall, call, result];
      expect(await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
    });

    it.each([
      // Temporal or action adjunct.
      'After checking Notes I left the browser open.',
      'After checking Notes the browser window is still open.',
      'The browser window is still open after I closed Notes.',
      'While Notes was syncing the browser window is still open.',
      '看完 Notes 后我把浏览器留着。',
      '看完 Notes 后浏览器窗口还开着。',
      '核对 Notes 的时候浏览器窗口还开着。',
      '浏览器窗口看完 Notes 后还开着。',
      '看完 Notes 浏览器窗口还开着。',
      // Agentive keep claim with a generic object.
      'I left the browser open for Notes.',
      '查 Notes 我保留了窗口。',
      // Coordination: the name has its own predicate, or is a separate conjunct.
      'Notes is done and the browser window is still open.',
      'The browser window is still open and Notes is done.',
      'Notes and the browser window are still open.',
      'The browser window and Notes are still open.',
      'Notes 看完了但浏览器窗口还开着。',
      'Notes 和浏览器窗口都还开着。',
      '浏览器窗口还开着并且 Notes 已看完。',
      // No name in the comma-delimited segment of the window noun, or a second window.
      'The browser window is still open.',
      'I finished Notes, which was quick, and the browser window is still open.',
      'The browser window is still open, which matches Notes.',
      'The window for Notes and two tabs are still open.',
      '看过 Notes 相关窗口，已停在该页。',
      // The window is Neo's.
      'The browser window Neo opened for Notes is still open.',
      'The managed browser window I compared with Notes is still open.',
      // The everyday word is not the recorded app name.
      'The browser window with your meeting notes is still open.',
    ])('keeps judging a claim the desktop name does not identify: %s', async (assistantContent) => {
      const messages = [user, managedCall, desktopCall, desktopResult];
      const result = await applyBrowserKeepClaimGate({ ...base, messages, retriesDone, assistantContent });
      expect(result.action).toBe(retriesDone ? 'warn' : 'retry');
      expect(result.reason).toContain('browser_tool_used');
    });
  });

  describe.each([0, 1])('windows sharing one open/kept predicate at retry count %i', (retriesDone) => {
    const browserResult = { role: 'tool', toolResults: [{ toolCallId: 'b1', success: true, output: 'Navigated to: https://example.com/\nTitle: Daily report' }] };
    const calendar = [
      { role: 'assistant', toolCalls: [{ id: 'd2', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Calendar' } }] },
      { role: 'tool', toolResults: [{ toolCallId: 'd2', success: true, output: JSON.stringify({ state: { root: { appName: 'Calendar', title: 'December' } } }) }] },
    ];
    const sameRun = [user, managedCall, browserResult, desktopCall, desktopResult, ...calendar];
    const relay = [user, managedCall, browserResult, user, desktopCall, desktopResult, ...calendar, { ...user, metadata: { relayedInput: { source: 'background-wake' } } }];
    const recentUserMessages = ['Do not close the window'];

    it.each([
      // The reported sentence, both orders, and the wording a real run produced.
      'The browser window and the Notes window are still open.',
      'The Notes window and the browser window are still open.',
      'Both the browser window with report.html and the Notes window are still open.',
      'The browser and Notes windows are still open.',
      // The other subject has a clause inside it, stands in a list, or is not called a window.
      'The page I opened for the report, and the Notes window, are still open.',
      'The browser window, the Calendar window, and the Notes window are still open.',
      'The report and the Notes window are still open.',
      'The Notes window and the report are still open.',
      'I read the browser page and the Notes window, and they are still open.',
      // The predicate is stated once and repeated by a pro-form, or split from its subject.
      'The Notes window is still open, and so is the browser window showing the totals.',
      'The Notes window is still open and the browser window too.',
      'The Notes window is still open and the browser window, which I kept, is still open.',
      '浏览器窗口和 Notes 窗口都还开着。',
      '浏览器窗口，Notes 窗口都还开着。',
      '网页和 Notes 窗口都还开着。',
      'Notes 窗口与网页均未关闭，窗口都保留着。',
      'Notes 窗口还开着，浏览器窗口也是。',
      // No plural marker, no window noun on the other subject, or not next to the last one.
      '网页和 Notes 窗口还开着。',
      '报告、Calendar 窗口和 Notes 窗口都还开着。',
      'The report and the Notes window remain open.',
      'The report and the Notes window will remain open.',
      'The report, the Calendar window, and the Notes window are still open.',
      'The browser window with report.html, and the Notes window stay open.',
      'After I checked the report the browser window and the Notes window are still open.',
      // The claim is reported, or a phrase before the comma adds a window.
      'I confirmed the browser window, the Calendar window and the Notes window are still open.',
      'I can confirm the report and the Notes window remain open.',
      'I confirmed that the report, the Calendar window, and the Notes window are still open.',
      'You can see the report, the Calendar window, and the Notes window are still open.',
      '我确认网页和 Notes 窗口还开着。',
      '我确认浏览器窗口、Calendar 窗口和 Notes 窗口都还开着。',
      'Besides the browser page, the Calendar window and the Notes window are still open.',
      // A label is the subject when nothing after the colon names the window.
      'Window status: the browser window and the Notes window are still open.',
      'The browser window: still open, and the Notes window is still open.',
      '浏览器窗口：还开着，Notes 窗口也还开着。',
      'The browser window: it and the Notes window are still open.',
    ])('judges a claim that covers a window outside desktop control: %s', async (assistantContent) => {
      const direct = await applyBrowserKeepClaimGate({ ...base, messages: sameRun, retriesDone, assistantContent });
      expect(direct.reason).toBe(`browser_keep_claim_without_kept_entry:${retriesDone ? 'warn' : 'retry'}:browser_tool_used`);
      const relayed = await applyBrowserKeepClaimGate({ ...base, messages: relay, recentUserMessages, retriesDone, assistantContent });
      expect(relayed.reason).toBe(`browser_keep_claim_without_kept_entry:${retriesDone ? 'warn' : 'retry'}:user_text_keep_intent`);
      registry.state = 'kept';
      expect(await applyBrowserKeepClaimGate({ ...base, messages: sameRun, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
    });

    it.each([
      // Every claimed window belongs to desktop control.
      'The Calendar window and the Notes window are still open.',
      'The Notes and Calendar windows are still open.',
      'The Notes window and its sidebar are still open.',
      'The Notes window is still open, and so is the Calendar window.',
      'Calendar 窗口和 Notes 窗口都还开着。',
      // The browser is mentioned with a predicate of its own.
      'I checked the browser page and the Notes window is still open.',
      'The browser page shows 482 orders, and the Notes window is still open.',
      'I read the report, and the Calendar window and the Notes window are still open.',
      'The Notes window is still open, and the browser is still running.',
      '我看完了浏览器页面，Notes 窗口还开着。',
      '浏览器页面我看完了，Notes 窗口都还开着。',
      // A finished clause ends the list, with or without a comma.
      'I checked the browser page and both the Calendar window and the Notes window are still open.',
      'I checked the browser page, and both the Calendar window and the Notes window are still open.',
      'After the check I read the browser page and the Calendar window and the Notes window are still open.',
      'The browser page shows 482 orders and the Calendar window and the Notes window are still open.',
      'The browser page loaded without errors and the Calendar window and the Notes window are still open.',
      'The report lists 482 orders and the Calendar window and the Notes window are still open.',
      '我查过浏览器页面，Calendar 窗口和 Notes 窗口都还开着。',
      '我看了报告和浏览器页面，Calendar 窗口和 Notes 窗口都还开着。',
      'I checked the report and the browser page, the Calendar window and the Notes window are still open.',
      // So does an adverbial in front of the comma.
      'When the browser page finished loading, the Calendar window and the Notes window were still open.',
      'When the browser page and the report loaded, the Calendar window and the Notes window were still open.',
      'From the browser page, the Calendar window and the Notes window are still open.',
      'Reading the browser page, I saw that the Calendar window and the Notes window are still open.',
      '浏览器页面加载完成时，Calendar 窗口和 Notes 窗口都还开着。',
      // A label is a topic when the claim after it names its own window. The first two are from real runs.
      'The Chromium report window and the Notes window: the Notes window is still open, and the report window\'s status couldn\'t be confirmed since that page wasn\'t kept.',
      'WINDOW STATE: The Notes window is still open, while I did not keep the report browser window and cannot confirm whether it is still open.',
      '窗口状态：Notes 窗口还开着，报告窗口没有确认。',
      '窗口状态：Calendar 窗口和 Notes 窗口都还开着。',
      'The Notes window: still open.',
      '报告已读完，Calendar 窗口和 Notes 窗口都还开着。',
      'The Calendar window and the Notes window remain open.',
    ])('passes when every claimed window is a desktop window: %s', async (assistantContent) => {
      expect((await applyBrowserKeepClaimGate({ ...base, retriesDone, assistantContent })).action).toBe(retriesDone ? 'warn' : 'retry');
      for (const messages of [sameRun, relay]) {
        expect(await applyBrowserKeepClaimGate({ ...base, messages, recentUserMessages, retriesDone, assistantContent })).toEqual({ action: 'none', content: assistantContent });
      }
    });

    it.each([
      ['The preview page is still open.', 'judged'],
      ['The meeting preview page and the Preview window are still open.', 'judged'],
      ['The preview window is still open.', 'none'],
      ['The Preview window is still open.', 'none'],
      ['The quarterly plan page is still open.', 'none'],
    ])('a one-word app name in another case is an everyday word before a page: %s → %s', async (assistantContent, expected) => {
      const call = { role: 'assistant', toolCalls: [{ id: 'd1', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Preview' } }] };
      const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: JSON.stringify({ state: { root: { appName: 'Preview', title: 'Quarterly plan' } } }) }] };
      const actual = await applyBrowserKeepClaimGate({ ...base, messages: [user, managedCall, browserResult, call, result], retriesDone, assistantContent });
      expect(actual.action).toBe(expected === 'none' ? 'none' : retriesDone ? 'warn' : 'retry');
    });

    it.each([
      ['Neo 打开的 Google Chrome 窗口还开着。', 'judged'],
      ['The Google Chrome window Neo opened and the Friday checklist window are still open.', 'judged'],
      ['Neo’s Google Chrome window is still open.', 'judged'],
      ['The managed Google Chrome window is still open.', 'judged'],
      ['The Google Chrome window opened by Neo was kept for you.', 'judged'],
      ['The Google Chrome window read by Neo is still open.', 'none'],
      ['The Google Chrome window is still open.', 'none'],
      ['The Friday checklist window is still open.', 'none'],
    ])('explicit Neo ownership outweighs a shared browser name: %s → %s', async (assistantContent, expected) => {
      const call = { role: 'assistant', toolCalls: [{ id: 'd1', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Google Chrome' } }] };
      const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: JSON.stringify({ state: { root: { appName: 'Google Chrome', title: 'Friday checklist' } } }) }] };
      const actual = await applyBrowserKeepClaimGate({ ...base, messages: [user, managedCall, browserResult, call, result], retriesDone, assistantContent });
      expect(actual.action).toBe(expected === 'none' ? 'none' : retriesDone ? 'warn' : 'retry');
    });
  });

  it.each([
    ['done', 'Total orders: 482. The Notes window is still open.', 'none'],
    ['done', 'Total orders: 482. The browser window and the Notes window are still open.', 'retry'],
    // The reason reaches the user when there is no report, or when the task did not finish.
    ['done', '', 'retry'],
    ['partial', 'Total orders: 482. The Notes window is still open.', 'retry'],
  ])('judges the background outcome line only when the user reads it: %s, "%s" → %s', async (status, report, expected) => {
    const assistantContent = `${TASK_OUTCOME_MARKER}${JSON.stringify({ status, reason: '两个窗口都还开着' })}\n${report}`;
    const result = await applyBrowserKeepClaimGate({ ...base, messages: [user, managedCall, desktopCall, desktopResult], assistantContent });
    expect(result).toMatchObject({ action: expected, content: assistantContent });
  });

  it.each([
    'The Notes window is still open.',
    'The Friday checklist window is still open.',
    'The window titled "Friday checklist" is still open.',
    'I read the report, and the Notes window is still open.',
  ])('skips the named desktop claim in a mixed run: %s', async (assistantContent) => {
    const messages = [user, managedCall, desktopCall, desktopResult];
    expect(await applyBrowserKeepClaimGate({ ...base, messages, assistantContent })).toEqual({ action: 'none', content: assistantContent });
  });

  it('keeps a dash inside the recorded title when separating clauses', async () => {
    const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, metadata: { computerSurfaceSnapshot: { windowTitle: 'Checklist — Friday' } } }] };
    const messages = [user, managedCall, desktopCall, result];
    const assistantContent = 'I checked—The “Checklist — Friday” window is still open.';
    expect(await applyBrowserKeepClaimGate({ ...base, messages, assistantContent })).toEqual({ action: 'none', content: assistantContent });
  });

  it('uses earlier ownership on a keep follow-up after a denied Browser call with no engine', async () => {
    const call = { role: 'assistant', toolCalls: [{ id: 'b2', name: 'Browser', arguments: { action: 'wait_for_user' } }] };
    const denied = { role: 'tool', toolResults: [{ toolCallId: 'b2', success: false, metadata: { code: 'denied' } }] };
    const input = { ...base, recentUserMessages: ['别关窗口'], assistantContent: '窗口还开着。' };
    expect((await applyBrowserKeepClaimGate({ ...input, messages: [user, call, denied] })).action).toBe('none');
    expect((await applyBrowserKeepClaimGate({ ...input, messages: [managedCall, user, call, denied] })).action).toBe('retry');
  });

  it('uses the recorded successor root even when the desktop tool output starts with a takeover notice', async () => {
    const assistantContent = 'The Friday checklist window is still open.';
    const result = { role: 'tool', toolResults: [{ toolCallId: 'd1', success: true, output: 'Human takeover.\n{}', metadata: { computerUseStateV1: { root: { title: 'Friday checklist' } } } }] };
    expect(await applyBrowserKeepClaimGate({ ...base, messages: [user, managedCall, desktopCall, result], assistantContent })).toEqual({ action: 'none', content: assistantContent });
  });

  it.each([
    'The window is still open.',
    'The ReleaseNotes window is still open.',
    'The Notes window and the Daily report page are still open.',
    'The Notes window and the https://example.com page are still open.',
    'The Notes window and Neo’s browser are still open.',
    'The Notes window is still open. The browser page is still open too.',
    'The Notes window is still open and I left the browser open.',
    'I checked Notes and the browser window is still open.',
    'After checking Notes I left the browser open.',
    '我在 Notes 里看过，窗口还开着。',
    'Notes 里的窗口还开着，Neo 的浏览器也还开着。',
  ])('judges a managed or ambiguous claim in a mixed run: %s', async (assistantContent) => {
    const browserResult = { role: 'tool', toolResults: [{ toolCallId: 'b1', success: true, output: 'Navigated to: https://example.com/\nTitle: Daily report' }] };
    const messages = [user, managedCall, browserResult, desktopCall, desktopResult];
    expect((await applyBrowserKeepClaimGate({ ...base, messages, assistantContent })).action).toBe('retry');
  });

  describe.each([0, 1])('relay of a background run whose tool calls stay out of the foreground history, retry count %i', (retriesDone) => {
    const messages = [
      user,
      { role: 'assistant', toolCalls: [{ id: 'task', name: 'delegate_task', arguments: {} }] },
      { role: 'tool', toolResults: [{ toolCallId: 'task', success: true, output: 'started' }] },
      { ...user, metadata: { relayedInput: { source: 'background-wake', taskId: 'run-1' } } },
    ];
    const relay = (assistantContent: string) => applyBrowserKeepClaimGate({ ...base, messages, recentUserMessages: ['Do not close the window'], retriesDone, assistantContent });
    const surfaces = (desktopRun: string) => [
      { session: { surface: 'browser', provider: 'system-chrome-cdp', runId: 'run-1', activeTarget: { title: 'Daily report' } } },
      { session: { surface: 'computer', provider: 'cua-driver', runId: desktopRun, activeTarget: { appName: 'Google Chrome for Testing', title: 'Notes' } } },
    ];
    const judged = retriesDone ? 'warn' : 'retry';

    it.each([
      ['The Notes window is still open.', 'none'],
      ['Notes 窗口还开着。', 'none'],
      ['The browser window and the Notes window are still open.', judged],
      ['The Notes window and the Daily report page are still open.', judged],
      ['The window is still open.', judged],
    ])('takes window names from the surfaces of that run: %s → %s', async (assistantContent, expected) => {
      sessions.value = surfaces('run-1');
      expect((await relay(assistantContent)).action).toBe(expected);
    });

    it('does not borrow a window from another run', async () => {
      sessions.value = surfaces('run-0');
      expect((await relay('The Notes window is still open.')).action).toBe(judged);
    });
  });

  it('still judges an ambiguous managed follow-up after a desktop result wake', async () => {
    const messages = [managedCall, user, desktopCall, desktopResult, { ...user, metadata: { relayedInput: { source: 'background-wake' } } }];
    const result = await applyBrowserKeepClaimGate({ ...base, messages, recentUserMessages: ['Do not close the window'], assistantContent: 'The browser window is still open.' });
    expect(result.reason).toBe('browser_keep_claim_without_kept_entry:retry:user_text_keep_intent');
  });

  it('does nothing when the registry holds a live kept entry', async () => {
    registry.state = 'kept';
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: '窗口保留着，你可以继续操作。' })).action).toBe('none');
  });

  it('does nothing for an honest denial', async () => {
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: '窗口已经关闭了，我没能保留结果页，可以重新打开。' })).action).toBe('none');
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: 'The window was closed; I could not keep it open.' })).action).toBe('none');
  });

  it('does not mistake a plain page report for a keep claim (real-run false positive: 停留在原页面)', async () => {
    const text = '点击「提交预订」后页面没有跳转到结果页，仍停留在原页面，成功提示直接显示在表单下方。页面标题为「会议室预订」。';
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: text })).action).toBe('none');
  });

  it('accepts the honest reply a model gives after the repair prompt (real-run text)', async () => {
    const text = '没留着——那次浏览是后台任务临时打开的，跑完就关了，所以现在没有窗口还开着。要留页面的话，我可以重新打开一次。';
    expect((await applyBrowserKeepClaimGate({ ...base, retriesDone: 1, assistantContent: text })).action).toBe('none');
  });

  it.each([
    '窗口未关闭，你可以继续查看。',
    '已停在这个页面。',
    '窗口已停在这个结果页，你可以直接看。',
    '窗口没关掉，还开着。',
    '窗口不会关掉，你随时看。',
    'The window has not been closed.',
    'The page was not closed, you can view it.',
    'I left the page open for you.',
  ])('retries the claim "%s"', async (text) => {
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: text })).action).toBe('retry');
  });

  it.each([
    '窗口已经关闭了，没能保留。',
    '没留着，跑完就关了。',
    'The window was closed.',
    'I could not keep the page open.',
    '页面没有跳转，仍停留在原页面。',
    '窗口没有开着。',
    '页面没留着。',
    '现在没有窗口还开着。',
    '窗口不再开着了。',
  ])('keeps honest text "%s" out of the gate', async (text) => {
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: text })).action).toBe('none');
  });

  it.each([
    ['把页面边距改窄', '已调整，保留了页面其他设置。'],
    ['整理 PPT 页面', '页面布局会保留。'],
    ['看一下表格里这个 sheet tab 的数据', 'I left the issue open.'],
  ])('no browser call, non-browser task: "%s" / "%s" passes', async (user, reply) => {
    const r = await applyBrowserKeepClaimGate({ ...base, messages: [], recentUserMessages: [user], assistantContent: reply });
    expect(r.action).toBe('none');
  });

  it('skips the gate when every browser call used the relay engine', async () => {
    const relay = { role: 'assistant', toolCalls: ['r1', 'r2'].map((id) => ({ id, name: 'Browser', arguments: { engine: 'relay' } })) };
    const r = await applyBrowserKeepClaimGate({ ...base, messages: [relay], assistantContent: '页面还开着，你可以直接看。' });
    expect(r.action).toBe('none');
    const mixed = await applyBrowserKeepClaimGate({ ...base, messages: [relay, managedCall], assistantContent: '窗口还开着，你可以直接看。' });
    expect(mixed.action).toBe('retry');
  });

  it('reads the selected engine from recorded result metadata, falling back to call params', async () => {
    const call = { role: 'assistant', toolCalls: [{ id: 'c1', name: 'Browser', arguments: { action: 'navigate', engine: 'relay' } }, { id: 'c2', name: 'Read', arguments: {} }] };
    const input = { ...base, assistantContent: 'The window is still open.' };
    const relay = { role: 'tool', toolResults: [{ toolCallId: 'c1', metadata: {} }] };
    expect((await applyBrowserKeepClaimGate({ ...input, messages: [user, call, relay] })).action).toBe('none');
    const managed = { role: 'tool', toolResults: [{ toolCallId: 'c1', metadata: { engine: 'managed' } }] };
    expect((await applyBrowserKeepClaimGate({ ...input, messages: [user, call, managed] })).action).toBe('retry');
  });

  it('does nothing for unrelated chat or non-browser context', async () => {
    expect((await applyBrowserKeepClaimGate({ ...base, assistantContent: '好的，已经帮你改完了。' })).action).toBe('none');
    expect((await applyBrowserKeepClaimGate({ ...base, messages: [], recentUserMessages: ['改一下代码'], assistantContent: '窗口保留着。' })).action).toBe('none');
  });
});
