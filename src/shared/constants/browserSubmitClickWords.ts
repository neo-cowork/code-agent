import {
  browserSubmitButtonWordsZh,
  browserSubmitFallbackExtraWordsZh,
  browserSubmitNonActionPhrasesZh,
  browserSubmitNonActionPrefixesZh,
  browserSubmitNonActionWholeLabelsZh,
} from '../i18n/browserSubmitButtonWords';

/**
 * Shared word list for browser click confirmation on submit, publish, sign-up,
 * send, and payment controls. Latin words match on word boundaries; CJK words
 * match as substrings outside specific unambiguous noun/state forms.
 */
export const BROWSER_SUBMIT_CLICK_WORDS = {
  latin: [
    'submit',
    'publish',
    'post',
    'send',
    'sign up',
    'sign-up',
    'signup',
    'register',
    'enroll',
    'pay',
    'checkout',
    'check out',
    'place order',
  ],
  cjk: browserSubmitButtonWordsZh,
} as const;

/**
 * Extra fallback words kept when the live-page probe fails or times out so
 * existing fallback coverage is never narrowed.
 */
export const BROWSER_SUBMIT_FALLBACK_EXTRA_WORDS = {
  latin: ['order', 'confirm'],
  cjk: browserSubmitFallbackExtraWordsZh,
} as const;

/**
 * Narrow, word-scoped exclusions covering only labels that cannot be read as
 * performing a submit/publish/send/pay action. Ambiguous verb + object labels
 * (e.g. "Publish draft", "Send receipt", "Submit records") are never excluded.
 */
export const BROWSER_SUBMIT_NON_ACTION_MODIFIERS = {
  latinPrefixes: [
    'view',
    'read',
    'show',
    'preview',
    'search',
    'find',
    'filter',
    'sort',
    'browse',
    'already',
  ],
  latinWordPrefixes: {
    post: ['next', 'previous', 'prev', 'blog', 'forum', 'social'],
    pay: ['base', 'net', 'gross', 'hourly', 'annual', 'monthly', 'weekly'],
    register: ['cash'],
  } as Readonly<Record<string, readonly string[]>>,
  latinWordSuffixes: {
    pay: [
      'history', 'method', 'methods', 'status', 'state',
      'settings', 'setting', 'preferences', 'preference', 'policy', 'terms',
      'stub', 'stubs', 'slip', 'slips', 'rate', 'rates', 'period', 'periods', 'scale', 'scales',
    ],
    checkout: ['history', 'method', 'methods', 'status', 'state', 'settings', 'setting', 'policy', 'terms'],
    publish: ['history', 'status', 'state', 'settings', 'setting', 'policy'],
    post: ['history', 'status', 'state', 'settings', 'setting'],
    register: ['policy', 'terms'],
  } as Readonly<Record<string, readonly string[]>>,
  cjkPrefixes: browserSubmitNonActionPrefixesZh,
  cjkWholeLabels: browserSubmitNonActionWholeLabelsZh,
  cjkPhrases: browserSubmitNonActionPhrasesZh,
} as const;
