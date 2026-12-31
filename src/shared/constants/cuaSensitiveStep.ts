import { irreversibleButtonWordsZh, loginIdentifierWordsZh } from '../i18n/cuaButtonWords';

// ============================================================================
// cua-driver 敏感按钮词表（ADR-088 二期 · FU3）
// 规格：docs/architecture/sensitive-step-handback.md §2「二期」。刻意从窄开始：
// 实测宽词表（CU_RISK_KEYWORD）把「upload」按钮误拦，窄词表在 15 条真实夹具标签上 0 误拦；
// 漏报（Submit / PIN / 确认订单 / 纯图标按钮）写进规格 §8，不靠加词掩盖。
// ============================================================================

/** 词表命中后交回卡的 kind；表序即多词同时命中时的优先序。 */
export type CuaSensitiveButtonKind = 'payment' | 'verification_code' | 'password';

// Button classification consumes these word lists verbatim.
const sensitiveButtonCopy = {
  zh: {
    payment: ['支付', '付款', '结算', '提交订单'],
    verification_code: ['验证码'],
    password: ['密码'],
  },
} as const;

/**
 * 词 → kind 的唯一映射表。cjk 词按子串匹配；latin 词按单词边界匹配（大小写不敏感），
 * 所以 repay / payload 不命中。接受的误拦：PayPal 式的 "Pay with …" 等含独立 pay 词的按钮。
 */
export const CUA_SENSITIVE_BUTTON_WORDS: ReadonlyArray<{
  kind: CuaSensitiveButtonKind | 'irreversible';
  cjk: readonly string[];
  latin: readonly string[];
}> = [
  { kind: 'payment', cjk: sensitiveButtonCopy.zh.payment, latin: ['pay', 'checkout'] },
  { kind: 'verification_code', cjk: sensitiveButtonCopy.zh.verification_code, latin: ['verification', '2FA', 'OTP'] },
  { kind: 'password', cjk: sensitiveButtonCopy.zh.password, latin: ['password'] },
  { kind: 'irreversible', cjk: irreversibleButtonWordsZh, latin: ['send', 'delete', 'submit'] },
];

// type_text_chars is the driver's invoke-time alias, absent from tools/list.
export const CUA_TEXT_INPUT_TOOLS: ReadonlySet<string> = new Set(['type_text', 'set_value', 'type_text_chars']);

export const CUA_LOGIN_IDENTIFIER_WORDS = {
  latin: ['email', 'e-mail', 'username', 'user name', 'account', 'login', 'phone'],
  cjk: loginIdentifierWordsZh,
} as const;

export const CUA_IRREVERSIBLE_GRACE_MS = 3000;

/** How long a teaching mark stays up before it clears itself. */
export const SCREEN_ANNOTATION_DURATION_MS = 5000;
/** Both desktop observation paths expire the evidence used to place a mark. */
export const CUA_OBSERVATION_TTL_MS = 120_000;
/** How long the host waits for the desktop shell to confirm the mark was drawn. */
export const SCREEN_ANNOTATION_ACK_MS = 3000;
/** One short instruction, counted in Unicode scalars. */
export const SCREEN_ANNOTATION_CAPTION_MAX_CHARS = 80;
/** How long native menu-bar annotation waits for the user to bring the target app to the front. */
export const SCREEN_ANNOTATION_FRONT_WAIT_MS = 20_000;
/** Poll interval while waiting for the target app to become frontmost. */
export const SCREEN_ANNOTATION_FRONT_POLL_MS = 1000;

const SENSITIVE_STEP_REPORTS = {
  en: {
    payment: ['You completed the payment yourself. Neo did not click the payment button.', 'The payment step was skipped. Neo did not click the payment button.'],
    password: ['You completed the password step yourself. Neo did not perform it.', 'The password step was skipped. Neo did not perform it.'],
    verification_code: ['You completed the verification code step yourself. Neo did not perform it.', 'The verification code step was skipped. Neo did not perform it.'],
    generic: ['You completed this step yourself. Neo did not perform it.', 'This step was skipped. Neo did not perform it.'],
  },
  zh: {
    payment: ['你亲手完成了付款。Neo 没有点击付款按钮。', '付款步骤已跳过。Neo 没有点击付款按钮。'],
    password: ['你亲手完成了密码步骤。Neo 没有执行这一步。', '密码步骤已跳过。Neo 没有执行这一步。'],
    verification_code: ['你亲手完成了验证码步骤。Neo 没有执行这一步。', '验证码步骤已跳过。Neo 没有执行这一步。'],
    generic: ['你亲手完成了这一步。Neo 没有执行它。', '这一步已跳过。Neo 没有执行它。'],
  },
} as const;

export function formatCuaSensitiveStepReport(
  locale: 'zh' | 'en',
  kind: unknown,
  outcome: 'done_by_user' | 'skipped',
): string {
  const step = kind === 'payment' || kind === 'password' || kind === 'verification_code' ? kind : 'generic';
  return SENSITIVE_STEP_REPORTS[locale][step][outcome === 'done_by_user' ? 0 : 1];
}

export type CuaHandbackSubmissionOutcome =
  | { kind: 'new_text'; quotes: readonly string[] }
  | { kind: 'unchanged'; quotes: readonly string[] }
  | { kind: 'unverified' }
  | { kind: 'wrong_window' };

function joinHandbackQuotes(locale: 'zh' | 'en', quotes: readonly string[]): string {
  return locale === 'zh'
    ? quotes.map((quote) => `「${quote}」`).join('、')
    : quotes.map((quote) => `“${quote}”`).join(', ');
}

export function formatCuaHandbackSubmissionSuffix(
  locale: 'zh' | 'en',
  submissionCount: number,
  outcome: CuaHandbackSubmissionOutcome,
): string {
  if (outcome.kind === 'wrong_window') {
    return locale === 'zh'
      ? 'Neo 的回车按到了另一个窗口，没有确认这一步已提交，请看一眼那个窗口。'
      : 'Neo pressed Return in a different window, so this step was not confirmed as submitted. Please check that window.';
  }
  const submitted = locale === 'zh'
    ? (submissionCount === 1 ? '随后 Neo 按了一次回车提交。' : `随后 Neo 按了 ${submissionCount} 次回车提交。`)
    : (submissionCount === 1 ? 'Neo then pressed Return once to submit.' : `Neo then pressed Return ${submissionCount} times to submit.`);
  let resultSentence: string;
  if (outcome.kind === 'new_text') {
    const quoted = joinHandbackQuotes(locale, outcome.quotes);
    resultSentence = locale === 'zh' ? `提交后窗口显示${quoted}。` : `The window then showed ${quoted}.`;
  } else if (outcome.kind === 'unchanged') {
    const quoted = joinHandbackQuotes(locale, outcome.quotes);
    resultSentence = locale === 'zh'
      ? `提交后窗口文字没有变化，仍显示${quoted}。`
      : `The window text did not change. It still shows ${quoted}.`;
  } else {
    resultSentence = locale === 'zh'
      ? 'Neo 没有核实到提交结果，请看一眼那个窗口。'
      : 'Neo could not verify the result. Please check that window.';
  }
  return locale === 'zh' ? `${submitted}${resultSentence}` : `${submitted} ${resultSentence}`;
}

/** Host-written hand-back reply of a background task: open windows add it as its own row, never as a model turn's reply. */
export const CUA_HAND_BACK_REPLY_ID_PREFIX = 'session-task-sensitive-step-';

export const CUA_HAND_BACK_REMAINING_WORK = {
  en: 'The full request is still unfinished.',
  zh: '这项请求尚未全部完成。',
} as const;

/** Emergency stop while Neo operates the computer. The native listener uses the same double-press window. */
export const CUA_TAKEOVER_STOP = {
  DOUBLE_ESCAPE_MS: 500,
  /** Lets the "pointer released" signal catch up with a mouse move that came right after it. */
  POINTER_CONFIRM_MS: 120,
  NOTICE_MS: 8000,
} as const;
