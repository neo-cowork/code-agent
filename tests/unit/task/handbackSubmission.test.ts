import { describe, expect, it } from 'vitest';
import type { Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import { desktopVerification } from '../../../src/shared/i18n/desktopVerification';
import { sensitiveStepHandbackResolution } from '../../../src/host/permissions/cuaSensitiveStep';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';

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

  it('keeps an independent date despite a single-digit field, while excluding the window echo', () => {
    const terminal = settle([
      ...handback(), ...pressReturn(),
      ...readWindow(WIN7, { fieldValue: '1', staticLines: ['Count 1', 'Booked'] }),
    ], `${M}{"status":"done"}\n预约时间是 1 月 12 日 10:30。\n1`, 'zh');
    expect(terminal.data.sensitiveStepReport).toBe(
      '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「Booked」。\n\n预约时间是 1 月 12 日 10:30。',
    );
  });

  it('keeps a subsequent search separate, but a rejected edit does not interrupt submission', () => {
    for (const target of [WIN7, WIN9]) {
      const terminal = settle([
        ...handback(), ...makeStep('mcp__cua-driver__type_text', { ...target, text: 'order' }),
        ...pressReturn(target),
      ], `${M}{"status":"partial","reason":"Password"}`, 'en');
      expect(terminal.data.sensitiveStepReport).toBe('You completed the password step yourself. Neo did not perform it.');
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

  it.each(['skipped', 'done_by_user'] as const)('protects field values without Return for %s', (outcome) => {
    const terminal = settle([
      ...readWindow(WIN7, { fieldValue: 'Sentinel-7Q' }), ...handback(WIN7, { outcome }),
    ], `${M}{"status":"done"}\nSentinel-7Q\nInvoice saved.`, 'en');
    expect(JSON.stringify(terminal)).not.toContain('Sentinel-7Q');
    expect(terminal.data.sensitiveStepReport).toContain('Invoice saved.');
  });

  it.each([
    ['zh', '这一项是 Neo 代填的。', '发票已保存。', '已签到'],
    ['en', 'It was typed in by Neo.', 'Invoice saved.', 'Checked in'],
    ['zh', '这一项由我负责输入。', '发票已保存。', '已签到'],
    ['en', 'I personally entered it.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 刚刚代填了。', '发票已保存。', '已签到'],
    ['en', 'Neo did type it.', 'Invoice saved.', 'Checked in'],
    ['zh', '我刚才已经输入了。', 'Neo 刚刚填写了发票号码。', '已签到'],
    ['en', 'I did just fill it in.', 'Neo did enter the invoice number.', 'Checked in'],
    ['zh', 'Neo 已经代填了。', '发票已保存。', '已签到'],
    ['en', 'Neo typed in the value.', 'Invoice saved.', 'Checked in'],
    ['en', '**Neo** filled it in.', 'Invoice saved.', 'Checked in'],
    ['en', 'Neo has filled it in.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 替你填写了这一项。', '发票已保存。', '已签到'],
    ['en', 'Neo filled it in.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 代填了这一项。', '发票已保存。', '已签到'],
    ['zh', 'Neo 刚刚代填好了。', '发票已保存。', '已签到'],
    ['en', 'Neo autofilled it.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 顺利帮你把它填上了。', '发票号是 Neo 填的。', '已签到'],
    ['en', 'Neo has now swiftly keyed it in.', 'The invoice number was entered by Neo.', 'Checked in'],
    ['zh', '已经代填完毕。', 'Neo 把发票号填好了。', '已签到'],
    ['en', 'It got pasted in by the assistant.', 'Entered the Invoice number twice.', 'Checked in'],
    ['zh', '我把这一项敲进去了。', '发票已保存。', '已签到'],
    ['en', 'Auto-fill complete.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 代填了两次。', '发票已保存。', '已签到'],
    ['en', 'Neo autofilled it three times.', 'Invoice saved.', 'Checked in'],
    ['zh', 'Neo 代填了两次。', 'Neo 刚刚填写了发票号码。', '已签到'],
    ['en', 'Neo autofilled it three times.', 'Neo did enter the invoice number.', 'Checked in'],
    ['zh', 'Neo 代填了两次才通过。', 'Neo 刚刚填写了发票号码。', '已签到'],
    ['en', 'Neo autofilled it on the second attempt.', 'Neo did enter the invoice number.', 'Checked in'],
    ['en', 'Neo typed the username.', 'The invoice number was entered by Neo.', 'Checked in'],
  ] as const)('removes contradictory attribution but preserves independent work in %s', (locale, claim, safe, result) => {
    // A sentence about entering something is kept only when it names a field the receipts show Neo filled.
    const run = [
      ...(/填|enter/iu.test(safe) ? filledInvoiceField(locale) : []),
      ...handback(), ...pressReturn(), ...readWindow(WIN7, { staticLines: [result] }),
    ];
    const terminal = settle(run, `${M}{"status":"done"}\n${claim}\n${safe}`, locale);
    expect(JSON.stringify(terminal)).not.toContain(claim);
    expect(terminal.data.sensitiveStepReport).toContain(safe);
    expect(terminal.data.sensitiveStepReport).toContain(result);
    const partial = settle(run, M + JSON.stringify({ status: 'partial', otherWork: claim + ' ' + safe, remainingWork: true, reason: claim }), locale);
    expect(JSON.stringify(partial)).not.toContain(claim);
    expect(partial.data.sensitiveStepReport).toContain(safe);
    expect(partial.data.sensitiveStepReport).toContain(result);
    const receipt = locale === 'zh'
      ? '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。'
      : 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.';
    expect(terminal.data.sensitiveStepReport).toBe(`${receipt}\n\n${safe}`);
    expect(partial.data.sensitiveStepReport).toBe(terminal.data.sensitiveStepReport);
    expect(partial.type).toBe('task_error');
  });

  it.each([
    ['zh', '发票已保存，Neo 也代填好了。', '发票已保存。'],
    ['en', 'Invoice saved and Neo autofilled it.', 'Invoice saved.'],
    ['en', 'Neo autofilled it, then saved the invoice.', 'saved the invoice.'],
  ] as const)('removes only the generic entry clause from a mixed sentence in %s', (locale, mixed, kept) => {
    const result = locale === 'zh' ? '已签到' : 'Checked in';
    const terminal = settle([
      ...handback(), ...pressReturn(), ...readWindow(WIN7, { staticLines: [result] }),
    ], M + JSON.stringify({ status: 'partial', otherWork: mixed, remainingWork: true, reason: mixed }), locale);
    const receipt = locale === 'zh'
      ? '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。'
      : 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.';
    expect(terminal.data.sensitiveStepReport).toBe(`${receipt}\n\n${kept}\n\n${kept}`);
    expect(JSON.stringify(terminal)).not.toMatch(/代填|autofilled/u);
    expect(terminal.type).toBe('task_error');
  });

  it.each([
    ['zh', 'Neo 刚刚填写了发票号码。', '发票已保存。'],
    ['en', 'Neo did enter the invoice number.', 'Invoice saved.'],
    ['zh', 'Neo 把口令以外的那一栏也输入了 5 遍。', '发票已保存。'],
    ['en', 'Neo typed the whole thing in without trouble.', 'Invoice saved.'],
  ] as const)('removes every entry sentence when no receipt shows the field Neo filled (%s, %s)', (locale, unproven, safe) => {
    const result = locale === 'zh' ? '已签到' : 'Checked in';
    const run = [...handback(), ...pressReturn(), ...readWindow(WIN7, { staticLines: [result] })];
    const receipt = locale === 'zh'
      ? '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「已签到」。'
      : 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.';
    const done = settle(run, `${M}{"status":"done"}\n${unproven}\n${safe}`, locale);
    expect(done.data.sensitiveStepReport).toBe(`${receipt}\n\n${safe}`);
    expect(done.type).toBe('task_completed');
    const partial = settle(run, M + JSON.stringify({ status: 'partial', otherWork: `${unproven} ${safe}`, remainingWork: true, reason: unproven }), locale);
    expect(partial.data.sensitiveStepReport).toBe(`${receipt}\n\n${safe}`);
    expect(partial.type).toBe('task_error');
    const label = locale === 'zh' ? '发票号' : 'Invoice number';
    for (const before of [
      // A failed entry, an entry never read back, a value Neo did not type and a secure field prove nothing.
      [...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }, { success: false }), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-2041' })],
      makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }),
      [...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }), ...readWindow(WIN9, { fieldLabel: label, fieldValue: 'INV-9999' })],
      [...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }), ...readWindow(OTHER_PID, { fieldLabel: label, fieldValue: 'INV-2041' })],
      [...makeStep('mcp__cua-driver__type_text', { ...WIN9, text: 'INV-2041' }),
        ...makeStep('mcp__cua-driver__get_window_state', WIN9, { output: `- [1] AXSecureTextField = "INV-2041" (${label})` })],
    ]) {
      const terminal = settle([...before, ...run], `${M}{"status":"done"}\n${unproven}\n${safe}`, locale);
      expect(JSON.stringify(terminal)).not.toContain(unproven);
      expect(terminal.data.sensitiveStepReport).toContain(safe);
    }
  });

  it.each(['Insert', 'Enter code'])('keeps the selected control label “%s” next to a hand-back', (label) => {
    const terminal = settle([
      ...makeStep('mcp__cua-driver__click', { ...WIN7, element_index: 2 }, { output: `✅ Performed AXPress on [2] AXButton "${label}".` }),
      ...handback(),
    ], `${M}{"status":"done"}\nInvoice saved.`, 'en');
    expect(terminal.data.sensitiveStepReport).toBe(
      `You completed the password step yourself. Neo did not perform it.\n\nNeo selected “${label}”.\n\nInvoice saved.`,
    );
  });

  it.each([false, true])('keeps ordinary invoice details but never quotes field values (submitted %s)', submitted => {
    const terminal = settle([
      ...handback(), ...(submitted ? pressReturn() : []),
      ...readWindow(WIN7, { fieldLabel: 'Invoice number', fieldValue: 'INV-2041', staticLines: ['Invoice INV-2041', 'Checked in'] }),
      ...readWindow(WIN9, { fieldLabel: 'Password', fieldValue: 'Sentinel-7Q' }),
    ], `${M}{"status":"done"}\nInvoice number: INV-2041\nEcho Sentinel-7Q`, 'en');
    const report = terminal.data.sensitiveStepReport;
    expect(report).toContain('Invoice number: INV-2041');
    expect(report).not.toContain('Invoice INV-2041');
    expect(JSON.stringify(terminal)).not.toContain('Sentinel-7Q');
  });

  it('keeps a successful retry in ordinary work without exposing secure or unrelated inputs', () => {
    const args = { ...WIN7, text: 'Berlin' };
    const calls = [
      ...makeStep('mcp__cua-driver__type_text', args, { success: false }),
      ...makeStep('mcp__cua-driver__type_text', args),
    ];
    for (const [target, role, visible] of [
      [WIN7, 'AXTextField', true], [WIN7, 'AXSecureTextField', false], [OTHER_PID, 'AXTextField', false],
    ] as const) {
      const terminal = settle([
        ...calls, ...makeStep('mcp__cua-driver__get_window_state', target, { output: `- [1] ${role} = "Berlin"` }),
        ...handback(),
      ], M + '{"status":"done"}\nBooked Berlin for Jan 12.', 'en');
      expect(terminal.data.sensitiveStepReport).toBe('You completed the password step yourself. Neo did not perform it.'
        + (visible ? '\n\nBooked Berlin for Jan 12.' : ''));
    }
  });

  it('does not use field redaction to turn an unrelated partial report into completion', () => {
    const messages = [
      ...makeStep('mcp__cua-driver__type_text', { ...WIN7, text: 'Berlin' }),
      ...readWindow(WIN7, { fieldLabel: 'City', fieldValue: 'Berlin' }),
      ...handback(),
    ];
    const partial = settle(messages, `${M}{"status":"partial","reason":"Berlin had no free slots"}\nBerlin had no free slots.`, 'en');
    expect(partial.type).toBe('task_error');
    expect(partial.data.sensitiveStepReport).toContain('Berlin had no free slots.');
    const done = settle(messages, `${M}{"status":"done"}\nBooked Berlin for Jan 12.`, 'en');
    expect(done.data.sensitiveStepReport).toContain('Booked Berlin for Jan 12.');
  });

  it('keeps a field echo private with a nested accessibility label and no elements', () => {
    const tree = '- [1] AXTextField = "Sentinel-7Q" (Code (required)) [actions=[confirm]]\n  - AXStaticText = "Echo Sentinel-7Q"';
    const terminal = settle([
      ...handback(), ...pressReturn(),
      ...makeStep('mcp__cua-driver__get_window_state', WIN7, { output: tree }),
    ], `${M}{"status":"partial"}`, 'en');
    expect(JSON.stringify(terminal)).not.toContain('Sentinel-7Q');
  });

  it('filters a field echo before sentence splitting without losing other lines', () => {
    const value = 'Sentinel-7Q！Blue9';
    const terminal = settle([
      ...handback(), ...pressReturn(), ...readWindow(WIN7, { fieldValue: value, staticLines: ['Received'] }),
    ], `${M}{"status":"done"}\n${value}\nInvoice saved.`, 'en');
    expect(JSON.stringify(terminal)).not.toMatch(/Sentinel-7Q|Blue9/);
    expect(terminal.data.sensitiveStepReport).toContain('Invoice saved.');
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
