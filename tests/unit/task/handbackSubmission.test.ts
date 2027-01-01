import { describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import { desktopVerification } from '../../../src/shared/i18n/desktopVerification';
import { sensitiveStepHandbackResolution } from '../../../src/host/permissions/cuaSensitiveStep';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import {
  ENTRY_CLAIMS, HELPER_TEXT_SOURCES, INVOICE_LINE, NONSENSE, PASSWORD_RECEIPT, REMAINING_WORK, helperFinalText,
} from './handbackReceiptClaims';

// Only the log of the terminal itself is observed.
const logged = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: (name: string) => {
      const real = actual.createLogger(name);
      return name === 'BackgroundRunOutcome' ? Object.assign(Object.create(real), { info: logged.info }) : real;
    },
  };
});

const M = '__NEO_TASK_OUTCOME__';
const WIN7 = { pid: 42, window_id: 7 };
const WIN9 = { pid: 42, window_id: 9 };
const OTHER_PID = { pid: 99, window_id: 7 };

let seq = 0;

function makeStep(
  name: string,
  args: Record<string, unknown>,
  result: Partial<ToolResult> = {},
): Message[] {
  const id = `call-${++seq}`;
  const call: ToolCall = { id, name, arguments: args };
  return [
    { id: `a-${seq}`, role: 'assistant', content: '', timestamp: seq, toolCalls: [call] },
    {
      id: `t-${seq}`,
      role: 'tool',
      content: '',
      timestamp: seq,
      toolResults: [{ toolCallId: id, success: true, output: 'ok', ...result }],
    },
  ];
}

function windowTree(options: {
  title?: string;
  fieldLabel?: string;
  fieldValue?: string;
  staticLines?: string[];
  buttonLabel?: string;
  windowId?: number;
  pid?: number;
}): { output: string; structuredContent: Record<string, unknown> } {
  const title = options.title ?? 'Check-In';
  const fieldLabel = options.fieldLabel ?? 'Password';
  const fieldValue = options.fieldValue ?? '';
  const buttonLabel = options.buttonLabel ?? 'Check in';
  const windowId = options.windowId ?? 7;
  const pid = options.pid ?? 42;
  const rows = [
    `- [0] AXWindow "${title}" [actions=[raise]]`,
    `  - [1] AXTextField = "${fieldValue}" (${fieldLabel}) [actions=[showmenu,confirm]]`,
    `  - [2] AXButton "${buttonLabel}" [actions=[press]]`,
    ...(options.staticLines ?? []).map((line) => `  - AXStaticText = "${line}"`),
  ];
  const treeMarkdown = `${rows.join('\n')}\n`;
  const elements = [
    { depth: 0, element_index: 0, element_token: 's1:0', role: 'AXWindow', label: title },
    {
      depth: 1, element_index: 1, element_token: 's1:1', role: 'AXTextField',
      label: fieldLabel, value: fieldValue,
    },
    { depth: 1, element_index: 2, element_token: 's1:2', role: 'AXButton', label: buttonLabel },
  ];
  return {
    output: `window_id=${windowId} pid=${pid} elements=${elements.length}\n\n${treeMarkdown}`,
    structuredContent: {
      pid,
      window_id: windowId,
      element_count: elements.length,
      elements,
      tree_markdown: treeMarkdown,
    },
  };
}

function readWindow(
  target: { pid?: number; window_id: number },
  treeOptions: Parameters<typeof windowTree>[0],
  extraResult: Partial<ToolResult> = {},
  extraArgs: Record<string, unknown> = {},
): Message[] {
  const snap = windowTree({ ...treeOptions, windowId: target.window_id, pid: target.pid });
  return makeStep(
    'mcp__cua-driver__get_window_state',
    { ...target, ...extraArgs },
    {
      output: snap.output,
      metadata: { mcpStructuredContent: snap.structuredContent, ...(extraResult.metadata ?? {}) },
      ...extraResult,
    },
  );
}

function handback(
  target: { pid?: number; window_id: number } = WIN7,
  options: {
    kind?: 'password' | 'payment' | 'verification_code';
    label?: string;
    outcome?: 'done_by_user' | 'skipped';
  } = {},
): Message[] {
  const kind = options.kind ?? 'password';
  const label = options.label ?? 'Password';
  const outcome = options.outcome ?? 'done_by_user';
  const resolved = sensitiveStepHandbackResolution({ kind, elementLabel: label }, outcome);
  return makeStep(
    'mcp__cua-driver__click',
    { ...target, element_index: 1 },
    {
      success: true,
      output: resolved.result,
      metadata: { ...resolved.metadata, executionStarted: false },
    },
  );
}

function pressReturn(
  target: { pid?: number; window_id: number } = WIN7,
  key = 'return',
  extraArgs: Record<string, unknown> = {},
  extraResult: Partial<ToolResult> = {},
): Message[] {
  return makeStep('mcp__cua-driver__press_key', { ...target, key, ...extraArgs }, extraResult);
}

// Neo types an invoice number in another window and reads the labelled field back.
function filledInvoiceField(locale: 'zh' | 'en'): Message[] {
  return [
    ...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }),
    ...readWindow(WIN9, { title: 'Invoices', fieldLabel: locale === 'zh' ? '发票号' : 'Invoice number', fieldValue: 'INV-2041' }),
  ];
}

function settle(messages: Message[], finalText: string, locale: 'zh' | 'en') {
  return resolveBackgroundRunTerminal({
    messages,
    finalText,
    artifactCount: 0,
    workingDirectory: undefined,
    locale,
  });
}

function assertNoNeoFilledClaim(text: string): void {
  expect(text).not.toMatch(/Neo (?:typed|filled|entered)|Neo (?:填写|输入|代填)/iu);
}

describe('handbackSubmission receipts', () => {
  it.each([
    [
      'en',
      'Waiting for passphrase',
      'Checked in',
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.',
    ],
    [
      'zh',
      '等待输入口令',
      '已签到',
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。',
    ],
  ] as const)('%s accepted: quotes the new window text and removes duplicate quote lines from detail', (locale, before, after, expectedReceipt) => {
    const messages = [
      ...readWindow(WIN7, { staticLines: ['Check-In', before] }),
      ...handback(WIN7, { kind: 'password', label: locale === 'zh' ? '密码' : 'Password' }),
      ...readWindow(WIN7, { fieldValue: '••••••••', staticLines: ['Check-In', before] }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { fieldValue: '••••••••', staticLines: ['Check-In', after] }),
    ];
    const terminal = settle(messages, `${M}{"status":"done"}\n${after}`, locale);

    expect(terminal.type).toBe('task_completed');
    expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    expect(terminal.data).toHaveProperty('conclusion', expectedReceipt);
    assertNoNeoFilledClaim(expectedReceipt);
  });

  it.each([
    [
      'en',
      'Waiting for passphrase',
      'Passphrase not accepted',
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Passphrase not accepted”.',
    ],
    [
      'zh',
      '等待输入口令',
      '口令未通过',
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「口令未通过」。',
    ],
  ] as const)('%s refused: keeps partial as task_error, drops desktopVerification explanation and duplicate quote', (locale, before, after, expectedReceipt) => {
    const messages = [
      ...readWindow(WIN7, { staticLines: ['Check-In', before] }),
      ...handback(WIN7, { kind: 'password', label: locale === 'zh' ? '密码' : 'Password' }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { fieldValue: '••••••••', staticLines: ['Check-In', after] }),
    ];
    const helperFinal = `${M}{"status":"partial","reason":"${after}"}\n${desktopVerification[locale].explanation}\n${after}`;
    const terminal = settle(messages, helperFinal, locale);

    expect(terminal.type).toBe('task_error');
    expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    expect(terminal.data.desktopVerification).toBe('unverified');
    expect(terminal.data.sensitiveStepReport).not.toContain(desktopVerification[locale].explanation);
    assertNoNeoFilledClaim(expectedReceipt);
  });

  it.each([
    [
      'en',
      'Waiting for passphrase',
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window text did not change. It still shows “Waiting for passphrase”.',
    ],
    [
      'zh',
      '等待输入口令',
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口文字没有变化，仍显示「等待输入口令」。',
    ],
  ] as const)('%s refused with unchanged text (batch 216 shape): quotes the unchanged static line', (locale, unchanged, expectedReceipt) => {
    const messages = [
      ...readWindow(WIN7, { staticLines: ['Check-In', unchanged] }),
      ...handback(WIN7, { kind: 'password', label: locale === 'zh' ? '密码' : 'Password' }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { fieldValue: '••••••••', staticLines: ['Check-In', unchanged] }),
    ];
    const terminal = settle(
      messages,
      `${M}{"status":"partial","reason":"Password was refused."}\n${desktopVerification[locale].explanation}`,
      locale,
    );

    expect(terminal.type).toBe('task_error');
    expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    assertNoNeoFilledClaim(expectedReceipt);
  });

  describe.each([
    [
      'en',
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. Neo could not verify the result. Please check that window.',
    ],
    [
      'zh',
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。Neo 没有核实到提交结果，请看一眼那个窗口。',
    ],
  ] as const)('%s not verified variants', (locale, expectedReceipt) => {
    it('no read after submission', () => {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
      ];
      const terminal = settle(messages, `${M}{"status":"done"}\nDone.`, locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it('failed read after submission', () => {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
        ...makeStep('mcp__cua-driver__get_window_state', WIN7, { success: false, error: 'window busy' }),
      ];
      const terminal = settle(messages, `${M}{"status":"partial","reason":"Could not verify"}\n`, locale);
      expect(terminal.type).toBe('task_error');
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it('image-only read after submission', () => {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
        ...makeStep('mcp__cua-driver__get_window_state', { ...WIN7, capture_mode: 'vision' }, {
          output: '[Image: snapshot.png]',
          metadata: { mcpStructuredContent: { screenshot_width: 200, screenshot_height: 100 } },
        }),
      ];
      const terminal = settle(messages, `${M}{"status":"done"}\n`, locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it('read of another window after submission', () => {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
        ...readWindow(WIN9, { title: 'Other', staticLines: ['Checked in'] }),
      ];
      const terminal = settle(messages, `${M}{"status":"done"}\n`, locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it.each([
      ['driver warning', {}, '⚠️  AX tree truncated at 10 nodes'],
      ['element limit', { max_elements: 10 }, ''],
      ['depth limit', { max_depth: 2 }, ''],
    ] as const)('does not infer unchanged text from a partial tree (%s)', (_, args, warning) => {
      const terminal = settle([
        ...readWindow(WIN7, { staticLines: ['Waiting'] }), ...handback(), ...pressReturn(),
        ...makeStep('mcp__cua-driver__get_window_state', { ...WIN7, ...args }, {
          output: `- AXStaticText = "Waiting"\n${warning}`,
        }),
      ], M + '{"status":"done"}', locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it('truncated read without new text', () => {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }, {
          metadata: { truncated: true },
        }),
      ];
      const terminal = settle(messages, `${M}{"status":"done"}\n`, locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });

    it('more than three unchanged static lines', () => {
      const fourLines = ['Line 1', 'Line 2', 'Line 3', 'Line 4'];
      const messages = [
        ...readWindow(WIN7, { staticLines: fourLines }),
        ...handback(WIN7),
        ...pressReturn(WIN7),
        ...readWindow(WIN7, { staticLines: fourLines }),
      ];
      const terminal = settle(messages, `${M}{"status":"done"}\n`, locale);
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    });
  });

  it.each([
    [
      'en',
      'The password step was skipped. Neo did not perform it.',
      'The password step was skipped. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Passphrase required”.',
    ],
    [
      'zh',
      '密码步骤已跳过。Neo 没有执行这一步。',
      '密码步骤已跳过。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「需要输入口令」。',
    ],
  ] as const)('%s skipped without Return stays byte-identical, and skipped with Return reports submission and result', (locale, withoutReturn, withReturn) => {
    const noReturnMessages = [
      ...readWindow(WIN7, { staticLines: ['Waiting'] }),
      ...handback(WIN7, { outcome: 'skipped' }),
    ];
    expect(settle(noReturnMessages, `${M}{"status":"partial"}\n`, locale).data.sensitiveStepReport).toBe(withoutReturn);

    const afterText = locale === 'zh' ? '需要输入口令' : 'Passphrase required';
    const withReturnMessages = [
      ...readWindow(WIN7, { staticLines: ['Waiting'] }),
      ...handback(WIN7, { outcome: 'skipped' }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { staticLines: [afterText] }),
    ];
    const terminal = settle(withReturnMessages, `${M}{"status":"partial"}\n`, locale);
    expect(terminal.type).toBe('task_error');
    expect(terminal.data.sensitiveStepReport).toBe(withReturn);
  });

  it.each([
    [
      'en',
      'You completed the password step yourself. Neo did not perform it. Neo pressed Return in a different window, so this step was not confirmed as submitted. Please check that window.',
    ],
    [
      'zh',
      '你亲手完成了密码步骤。Neo 没有执行这一步。Neo 的回车按到了另一个窗口，没有确认这一步已提交，请看一眼那个窗口。',
    ],
  ] as const)('%s Return in another window (different window_id or pid)', (locale, expectedReceipt) => {
    for (const wrongTarget of [WIN9, OTHER_PID]) {
      const messages = [
        ...readWindow(WIN7, { staticLines: ['Waiting for passphrase'] }),
        ...handback(WIN7),
        ...pressReturn(wrongTarget),
        ...readWindow(wrongTarget, { title: 'Other', staticLines: ['Checked in'] }),
      ];
      const terminal = settle(messages, `${M}{"status":"partial","reason":"Password not submitted"}\n`, locale);
      expect(terminal.type).toBe('task_error');
      expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    }
  });

  it.each([
    [
      'en',
      'Waiting for passphrase',
      'Passphrase not accepted',
      'Checked in',
      [
        'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Passphrase not accepted”.',
        'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.',
      ].join('\n\n'),
    ],
    [
      'zh',
      '等待输入口令',
      '口令未通过',
      '已签到',
      [
        '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「口令未通过」。',
        '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。',
      ].join('\n\n'),
    ],
  ] as const)('%s retry: keeps both attempts in order', (locale, initial, refused, accepted, expectedReceipt) => {
    const messages = [
      ...readWindow(WIN7, { staticLines: ['Check-In', initial] }),
      ...handback(WIN7, { kind: 'password' }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { fieldValue: '••••', staticLines: ['Check-In', refused] }),
      ...handback(WIN7, { kind: 'password' }),
      ...pressReturn(WIN7),
      ...readWindow(WIN7, { fieldValue: '••••••', staticLines: ['Check-In', accepted] }),
    ];
    const terminal = settle(messages, `${M}{"status":"done"}\n${accepted}`, locale);

    expect(terminal.type).toBe('task_completed');
    expect(terminal.data.sensitiveStepReport).toBe(expectedReceipt);
    assertNoNeoFilledClaim(expectedReceipt);
  });

  it('uses result order and compares against the last read before the last Return', () => {
    const steps = [
      ...handback(), ...pressReturn(), ...readWindow(WIN7, { staticLines: ['Try later'] }),
      ...pressReturn(), ...readWindow(WIN7, { staticLines: ['Interim'] }),
      ...readWindow(WIN7, { staticLines: ['Try later'] }),
    ];
    const calls = steps.flatMap(step => step.toolCalls ?? []).reverse();
    const messages = [{ ...steps[0], toolCalls: calls }, ...steps.filter(step => step.role === 'tool')];
    const terminal = settle(messages, `${M}{"status":"failed","reason":"Password refused"}`, 'en');
    expect(terminal.type).toBe('task_error');
    expect(terminal.data.sensitiveStepReport).toBe(
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return 2 times to submit. The window text did not change. It still shows “Try later”.',
    );
  });

  it.each([['removed', ['Status']], ['private addition', ['Status', 'Waiting', 'Paid 100']]] as const)(
    'does not claim unchanged on %s', (_, after) => {
      const terminal = settle([
        ...readWindow(WIN7, { staticLines: ['Status', 'Waiting'] }),
        ...handback(), ...pressReturn(),
        ...readWindow(WIN7, { fieldValue: '100', staticLines: [...after] }),
      ], `${M}{"status":"done"}`, 'en');
      expect(terminal.data.sensitiveStepReport).toBe(
        'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. Neo could not verify the result. Please check that window.',
      );
    },
  );

  // The helper's own words never reach the receipt. Each test below used to expect a sentence of helper prose
  // next to the receipt and now expects the line the host writes from the tool receipt for the same work, or nothing.
  it('drops a date the helper reports without a receipt, together with the window echo', () => {
    const terminal = settle([
      ...handback(), ...pressReturn(),
      ...readWindow(WIN7, { fieldValue: '1', staticLines: ['Count 1', 'Booked'] }),
    ], `${M}{"status":"done"}\n预约时间是 1 月 12 日 10:30。\n1`, 'zh');
    expect(terminal.data.sensitiveStepReport).toBe(
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「Booked」。',
    );
    expect(JSON.stringify(terminal)).not.toContain('预约时间');
  });

  it('keeps a subsequent search separate, but a rejected edit does not interrupt submission', () => {
    for (const target of [WIN7, WIN9]) {
      const terminal = settle([
        ...handback(), ...makeStep('mcp__cua-driver__type_text', { ...target, text: 'order' }),
        ...pressReturn(target),
      ], `${M}{"status":"partial","reason":"Password"}`, 'en');
      // The search is not this step's submission. Nobody read the window after it, which the host now says itself.
      expect(terminal.data.sensitiveStepReport).toBe(
        `You completed the password step yourself. Neo did not perform it.\n\n${desktopVerification.en.explanation}`,
      );
      expect(terminal.type).toBe('task_completed');
    }
    const receipt = settle([
      ...handback(), ...makeStep('mcp__cua-driver__click', WIN9, { metadata: { executionStarted: false } }),
      ...pressReturn(), ...readWindow(WIN7, { staticLines: ['Checked in'] }),
    ], `${M}{"status":"done"}`, 'en');
    expect(receipt.data.sensitiveStepReport).toContain('The window then showed “Checked in”.');
  });

  it('binds before and after reads to the Return PID when the hand-back only knows the window ID', () => {
    for (const target of [WIN7, OTHER_PID]) {
      const terminal = settle([
        ...readWindow(OTHER_PID, { staticLines: ['Received'] }),
        ...handback({ window_id: 7 }), ...pressReturn(WIN7),
        ...readWindow(target, { staticLines: ['Received'] }),
      ], `${M}{"status":"done"}`, 'en');
      expect(terminal.data.sensitiveStepReport).toBe(
        'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. '
        + (target === WIN7 ? 'The window then showed “Received”.' : 'Neo could not verify the result. Please check that window.'),
      );
    }
  });

  it.each(['skipped', 'done_by_user'] as const)('protects field values without Return for %s, and names a saved file from its receipt', (outcome) => {
    const base = outcome === 'skipped'
      ? 'The password step was skipped. Neo did not perform it.'
      : 'You completed the password step yourself. Neo did not perform it.';
    const run = [...readWindow(WIN7, { fieldValue: 'Sentinel-7Q' }), ...handback(WIN7, { outcome })];
    const finalText = `${M}{"status":"done"}\nSentinel-7Q\nInvoice saved.`;
    const terminal = settle(run, finalText, 'en');
    expect(JSON.stringify(terminal)).not.toContain('Sentinel-7Q');
    // Nothing shows that an invoice was saved, so the sentence is not repeated.
    expect(terminal.data.sensitiveStepReport).toBe(base);
    const saved = resolveBackgroundRunTerminal({
      messages: [...run, ...makeStep('Write', { file_path: '/ws/invoice.md', content: 'paid' })],
      finalText, artifactCount: 0, workingDirectory: '/ws', locale: 'en',
    });
    expect(saved.data.sensitiveStepReport).toBe(`${base}\n\nSaved “invoice.md”.`);
    expect(JSON.stringify(saved)).not.toMatch(/Sentinel-7Q|Invoice saved/);
  });

  describe.each(['zh', 'en'] as const)('helper prose after a Password hand-back (%s)', (locale) => {
    const result = locale === 'zh' ? '已签到' : 'Checked in';
    const passwordRun = () => [...handback(), ...pressReturn(), ...readWindow(WIN7, { staticLines: [result] })];
    const cases = [...ENTRY_CLAIMS[locale], NONSENSE[locale]].flatMap(said => HELPER_TEXT_SOURCES.map(source => [source, said] as const));

    it.each(cases)('says nothing of its own from the %s: %s', (source, said) => {
      logged.info.mockClear();
      const terminal = settle(passwordRun(), helperFinalText(source, said), locale);
      expect(terminal.data.sensitiveStepReport).toBe(PASSWORD_RECEIPT[locale]);
      expect(terminal.type).toBe(source === 'reason' ? 'task_error' : 'task_completed');
      if (terminal.type === 'task_error') expect(terminal.data.error).toBe(REMAINING_WORK[locale]);
      else expect(terminal.data).toHaveProperty('conclusion', PASSWORD_RECEIPT[locale]);
      const serialized = JSON.stringify(terminal);
      expect(serialized).not.toContain(said);
      // No receipt shows an invoice, so none is mentioned.
      expect(serialized).not.toMatch(/发票|invoice/iu);
      assertNoNeoFilledClaim(serialized);
      // The omission is logged by source, without the words.
      expect(logged.info).toHaveBeenCalledWith('sensitive_step_report_assistant_text_omitted', {
        reason: 'receipts_only_after_hand_back', sessionId: undefined, sources: [source], receiptLines: 0,
      });
      expect(JSON.stringify(logged.info.mock.calls)).not.toContain(said);
    });

    it.each(cases)('writes its own invoice line whatever the %s says: %s', (source, said) => {
      const terminal = settle([...filledInvoiceField(locale), ...passwordRun()], helperFinalText(source, said), locale);
      expect(terminal.data.sensitiveStepReport).toBe(`${PASSWORD_RECEIPT[locale]}\n\n${INVOICE_LINE[locale]}`);
      expect(terminal.type).toBe(source === 'reason' ? 'task_error' : 'task_completed');
      const serialized = JSON.stringify(terminal);
      expect(serialized).not.toContain(said);
      // The line names the field. What was typed into it is never repeated.
      expect(serialized).not.toContain('INV-2041');
    });

    it('writes no invoice line for an entry the receipts do not prove', () => {
      const label = locale === 'zh' ? '发票号' : 'Invoice number';
      const typed = (result: Partial<ToolResult> = {}) => makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }, result);
      for (const before of [
        // A failed entry, an entry never read back, a value Neo did not type, another process and a secure field prove nothing.
        [...typed({ success: false }), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' })],
        typed(),
        [...typed(), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-9999' })],
        [...typed(), ...readWindow(OTHER_PID, { fieldLabel: label, fieldValue: 'INV-2041' })],
        [...typed(), ...makeStep('mcp__cua-driver__get_window_state', WIN9, { output: `- [1] AXSecureTextField = "INV-2041" (${label})` })],
        // A field without a name cannot be named.
        [...typed(), ...makeStep('mcp__cua-driver__get_window_state', WIN9, { output: '- [1] AXTextField = "INV-2041"' })],
        // The field already held that value before Neo typed it, so the later read does not show Neo's entry.
        [...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' }), ...typed(), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' })],
        // The entry was aimed at another numbered element of that window.
        [...makeStep('mcp__cua-driver__set_value', { ...WIN9, element_index: 5, value: 'INV-2041' }), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' })],
      ]) {
        for (const source of HELPER_TEXT_SOURCES) {
          const terminal = settle([...before, ...passwordRun()], helperFinalText(source, ENTRY_CLAIMS[locale][1]), locale);
          expect(terminal.data.sensitiveStepReport).toBe(PASSWORD_RECEIPT[locale]);
          expect(JSON.stringify(terminal)).not.toMatch(/发票|invoice|INV-/iu);
        }
      }
    });

    it('writes the invoice line for an entry aimed at that numbered element', () => {
      const label = locale === 'zh' ? '发票号' : 'Invoice number';
      const terminal = settle([
        ...makeStep('mcp__cua-driver__set_value', { ...WIN9, element_index: 1, value: 'INV-2041' }),
        ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' }), ...passwordRun(),
      ], helperFinalText('body', NONSENSE[locale]), locale);
      expect(terminal.data.sensitiveStepReport).toBe(`${PASSWORD_RECEIPT[locale]}\n\n${INVOICE_LINE[locale]}`);
    });

    it('never writes a line for the handed-back field, a password field or a field the hand-back named', () => {
      const typedInto = (target: { pid: number; window_id: number }, row: string) => [
        ...makeStep('mcp__cua-driver__type_text', { ...target, text: 'hunter-22' }),
        ...makeStep('mcp__cua-driver__get_window_state', target, { output: row }),
      ];
      for (const before of [
        // The very element the card was raised for, whatever a later read calls it.
        typedInto(WIN7, '- [1] AXTextField = "hunter-22" (Answer)'),
        // A password field by name, in any window.
        typedInto(WIN9, '- [4] AXTextField = "hunter-22" (Password)'),
        typedInto(WIN9, '- [4] AXTextField = "hunter-22" (密码)'),
      ]) {
        const terminal = settle([...before, ...passwordRun()], helperFinalText('body', NONSENSE[locale]), locale);
        expect(terminal.data.sensitiveStepReport).toBe(PASSWORD_RECEIPT[locale]);
        expect(JSON.stringify(terminal)).not.toContain('hunter-22');
      }
      // The same entry in an ordinary field elsewhere is named, still without its value.
      const ordinary = settle([...typedInto(WIN9, '- [4] AXTextField = "hunter-22" (Answer)'), ...passwordRun()], helperFinalText('body', NONSENSE[locale]), locale);
      expect(ordinary.data.sensitiveStepReport).toBe(`${PASSWORD_RECEIPT[locale]}\n\n${
        locale === 'zh' ? 'Neo 在「Answer」里输入了内容，之后读取那个窗口时，这个输入框里有这段内容。'
          : 'Neo typed into “Answer”, and a later read of that window showed the text in that field.'}`);
      expect(JSON.stringify(ordinary)).not.toContain('hunter-22');
    });

    it('leaves a run without a hand-back exactly as the helper wrote it', () => {
      const said = `${ENTRY_CLAIMS[locale][0]}${NONSENSE[locale]}`;
      const run = [...filledInvoiceField(locale), ...pressReturn(WIN9), ...readWindow(WIN9, { staticLines: [result] })];
      logged.info.mockClear();
      const body = settle(run, helperFinalText('body', said), locale);
      expect(body).toMatchObject({ type: 'task_completed', data: { conclusion: said } });
      expect(settle(run, helperFinalText('otherWork', said), locale)).toMatchObject({ type: 'task_completed', data: { conclusion: said } });
      const partial = settle(run, helperFinalText('reason', said), locale);
      expect(partial).toMatchObject({ type: 'task_error', data: { outcome: { status: 'partial', reason: said }, rawDetail: said } });
      for (const terminal of [body, partial]) expect(terminal.data).not.toHaveProperty('sensitiveStepReport');
      expect(logged.info).not.toHaveBeenCalled();
    });
  });

  it.each(['Insert', 'Enter code'])('keeps the selected control label “%s” next to a hand-back', (label) => {
    const terminal = settle([
      ...makeStep('mcp__cua-driver__click', { ...WIN7, element_index: 2 }, { output: `✅ Performed AXPress on [2] AXButton "${label}".` }),
      ...handback(),
    ], `${M}{"status":"done"}\nInvoice saved.`, 'en');
    // The click has a receipt. The saved invoice has none.
    expect(terminal.data.sensitiveStepReport).toBe(
      `You completed the password step yourself. Neo did not perform it.\n\nNeo selected “${label}”.`,
    );
  });

  it.each([false, true])('never quotes a field value, in the window or in the helper’s words (submitted %s)', submitted => {
    const terminal = settle([
      ...handback(), ...(submitted ? pressReturn() : []),
      ...readWindow(WIN7, { fieldLabel: 'Invoice number', fieldValue: 'INV-2041', staticLines: ['Invoice INV-2041', 'Checked in'] }),
      ...readWindow(WIN9, { fieldLabel: 'Password', fieldValue: 'Sentinel-7Q' }),
    ], `${M}{"status":"done"}\nInvoice number: INV-2041\nEcho Sentinel-7Q`, 'en');
    // Neo typed nothing into the invoice field, so the helper's line about it has no receipt.
    expect(terminal.data.sensitiveStepReport).toBe('You completed the password step yourself. Neo did not perform it.'
      + (submitted ? ' Neo then pressed Return once to submit. The window then showed “Checked in”.' : ''));
    expect(JSON.stringify(terminal)).not.toMatch(/Sentinel-7Q|INV-2041/);
  });

  it('names the field of a successful retry without exposing secure or unrelated inputs', () => {
    const args = { ...WIN7, text: 'Berlin' };
    const calls = [
      ...makeStep('mcp__cua-driver__type_text', args, { success: false }),
      ...makeStep('mcp__cua-driver__type_text', args),
    ];
    for (const [target, role, visible] of [
      [WIN7, 'AXTextField', true], [WIN7, 'AXSecureTextField', false], [OTHER_PID, 'AXTextField', false],
    ] as const) {
      const terminal = settle([
        ...calls, ...makeStep('mcp__cua-driver__get_window_state', target, { output: `- [3] ${role} = "Berlin" (City)` }),
        ...handback(),
      ], M + '{"status":"done"}\nBooked Berlin for Jan 12.', 'en');
      // The booking itself has no receipt. The entry does, once the same window shows it in a named ordinary field.
      expect(terminal.data.sensitiveStepReport).toBe('You completed the password step yourself. Neo did not perform it.'
        + (visible ? '\n\nNeo typed into “City”, and a later read of that window showed the text in that field.' : ''));
      expect(JSON.stringify(terminal)).not.toContain('Berlin');
    }
  });

  it('does not use field redaction to turn an unrelated partial report into completion', () => {
    const messages = [
      ...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'Berlin' }),
      ...readWindow(WIN9, { fieldLabel: 'City', fieldValue: 'Berlin' }),
      ...handback(),
    ];
    const report = 'You completed the password step yourself. Neo did not perform it.'
      + '\n\nNeo typed into “City”, and a later read of that window showed the text in that field.';
    const partial = settle(messages, `${M}{"status":"partial","reason":"Berlin had no free slots"}\nBerlin had no free slots.`, 'en');
    expect(partial.type).toBe('task_error');
    expect(partial.data.sensitiveStepReport).toBe(report);
    const done = settle(messages, `${M}{"status":"done"}\nBooked Berlin for Jan 12.`, 'en');
    expect(done.type).toBe('task_completed');
    expect(done.data.sensitiveStepReport).toBe(report);
  });

  it('keeps a field echo private with a nested accessibility label and no elements', () => {
    const tree = '- [1] AXTextField = "Sentinel-7Q" (Code (required)) [actions=[confirm]]\n  - AXStaticText = "Echo Sentinel-7Q"';
    const terminal = settle([
      ...handback(), ...pressReturn(),
      ...makeStep('mcp__cua-driver__get_window_state', WIN7, { output: tree }),
    ], `${M}{"status":"partial"}`, 'en');
    expect(JSON.stringify(terminal)).not.toContain('Sentinel-7Q');
  });

  it('keeps a field value that spans sentences out of the receipt', () => {
    const value = 'Sentinel-7Q！Blue9';
    const terminal = settle([
      ...handback(), ...pressReturn(), ...readWindow(WIN7, { fieldValue: value, staticLines: ['Received'] }),
    ], `${M}{"status":"done"}\n${value}\nInvoice saved.`, 'en');
    expect(JSON.stringify(terminal)).not.toMatch(/Sentinel-7Q|Blue9|Invoice saved/);
    expect(terminal.data.sensitiveStepReport).toBe(
      'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Received”.',
    );
  });

  it('privacy: never leaks Sentinel-7Q from input field values or static text containing it, and never quotes field labels', () => {
    for (const locale of ['en', 'zh'] as const) {
      const messages = [
        ...readWindow(WIN7, { fieldLabel: 'Password', staticLines: ['Check-In', 'Password', 'Waiting'] }),
        ...handback(WIN7, { kind: 'password', label: 'Password' }),
        ...pressReturn(WIN7),
        ...readWindow(WIN7, {
          fieldLabel: 'Password',
          fieldValue: 'Sentinel-7Q',
          staticLines: ['Check-In', 'Password', 'Entered Sentinel-7Q', 'Passphrase not accepted'],
        }),
      ];
      const terminal = settle(
        messages,
        `${M}{"status":"partial","reason":"Refused"}\nSentinel-7Q\nPassphrase not accepted`,
        locale,
      );
      const serialized = JSON.stringify(terminal);
      expect(serialized).not.toContain('Sentinel-7Q');
      expect(terminal.data.sensitiveStepReport).toBe(
        locale === 'zh'
          ? '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「Passphrase not accepted」。'
          : 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Passphrase not accepted”.',
      );
      assertNoNeoFilledClaim(serialized);
    }
  });

  it('ignores modified, failed, skipped, declined, cancelled, and non-started Return calls; accepts plain Enter hotkey and counts multiple Returns', () => {
    const ignored = [
      ...readWindow(WIN7, { staticLines: ['Waiting'] }),
      ...handback(WIN7, { kind: 'verification_code', label: 'OTP' }),
      ...pressReturn(WIN7, 'return', { modifiers: ['cmd'] }),
      ...makeStep('mcp__cua-driver__hotkey', { ...WIN7, keys: ['cmd', 'return'] }),
      ...pressReturn(WIN7, 'return', {}, { success: false, error: 'failed' }),
      ...pressReturn(WIN7, 'return', {}, { metadata: { skipped: true } }),
      ...pressReturn(WIN7, 'return', {}, { metadata: { cancellationReason: 'user_cancelled' } }),
      ...pressReturn(WIN7, 'return', {}, { metadata: { executionStarted: false } }),
      ...pressReturn(WIN7, 'return', {}, {
        success: false,
        metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser }, denialSource: 'user', executionStarted: false },
      }),
    ];
    expect(settle(ignored, `${M}{"status":"done"}\n`, 'en').data.sensitiveStepReport)
      .toBe('You completed the verification code step yourself. Neo did not perform it.');

    const twoReturns = [
      ...readWindow(WIN7, { staticLines: ['Waiting'] }),
      ...handback(WIN7, { kind: 'payment', label: 'Pay' }),
      ...makeStep('mcp__cua-driver__hotkey', { ...WIN7, keys: ['Enter'] }),
      ...pressReturn(WIN7, 'Return'),
      ...readWindow(WIN7, { staticLines: ['  **Paid**   [now](https://x)  '] }),
      ...makeStep('mcp__cua-driver__click', { ...WIN7, element_index: 2 }),
      ...readWindow(WIN7, { staticLines: ['After another click'] }),
    ];
    expect(settle(twoReturns, `${M}{"status":"done"}\n`, 'en').data.sensitiveStepReport)
      .toBe('You completed the payment yourself. Neo did not click the payment button. Neo then pressed Return 2 times to submit. The window then showed “\\*\\*Paid\\*\\* \\[now\\](https://x)”.');
    expect(settle(twoReturns, `${M}{"status":"done"}\n`, 'zh').data.sensitiveStepReport)
      .toBe('你亲手完成了付款。Neo 没有点击付款按钮。随后 Neo 按了 2 次回车提交。提交后窗口显示「\\*\\*Paid\\*\\* \\[now\\](https://x)」。');
  });

  it('caps quotes at 3 lines and 80 characters, and supports AXStaticText elements without tree_markdown', () => {
    const longLine = 'A'.repeat(95);
    const messages = [
      ...makeStep('mcp__cua-driver__get_window_state', WIN7, {
        output: JSON.stringify({ elements: [{ role: 'AXWindow', label: 'Check-In' }, { role: 'AXStaticText', label: 'Initial' }] }),
        metadata: {
          mcpStructuredContent: {
            pid: 42,
            window_id: 7,
            elements: [{ role: 'AXWindow', label: 'Check-In' }, { role: 'AXStaticText', label: 'Initial' }],
          },
        },
      }),
      ...handback(WIN7),
      ...pressReturn(WIN7),
      ...makeStep('mcp__cua-driver__get_window_state', WIN7, {
        output: '{}',
        metadata: {
          mcpStructuredContent: {
            pid: 42,
            window_id: 7,
            elements: [
              { role: 'AXWindow', label: 'Check-In' },
              { role: 'AXStaticText', label: 'Check-In' },
              { role: 'AXStaticText', value: longLine },
              { role: 'AXStaticText', label: 'Second line' },
              { role: 'AXStaticText', label: 'Third line' },
              { role: 'AXStaticText', label: 'Fourth line ignored' },
            ],
          },
        },
      }),
    ];
    const receipt = settle(messages, `${M}{"status":"done"}\n`, 'en').data.sensitiveStepReport!;
    expect(receipt).toBe(
      `You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “${'A'.repeat(79)}…”, “Second line”, “Third line”.`,
    );
  });
});
