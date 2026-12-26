import {
  browserSubmitButtonWordsZh,
  browserSubmitFallbackExtraWordsZh,
  browserSubmitNonActionPrefixesZh,
  browserSubmitNonActionPrefixExceptionsZh,
  browserSubmitNounLabelsZh,
  browserSubmitNounLabelTailsZh,
  browserSubmitProgressLabelsZh,
  browserSubmitWholeLabelLeadsZh,
  browserSubmitWholeLabelsZh,
} from '../i18n/browserSubmitButtonWords';

/**
 * Shared word list for browser click confirmation on submit, publish, sign-up,
 * send, and payment controls. Latin words match on word boundaries; CJK words
 * match anywhere in a label that is not itself a noun or a state.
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
    'purchase',
    'buy',
    'confirm order',
    'confirm-order',
    'confirm receipt',
    'confirm delivery',
    'resend',
    're-send',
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
 * Labels that contain an action word but only name something or report a state.
 * They describe the label as a whole: a noun phrase inside a longer label
 * ("提交状态" in "提交状态报告", "pay period" in "Pay period invoice") never
 * hides the action. Ambiguous labels ("Publish draft") are not listed.
 */
export const BROWSER_SUBMIT_NON_ACTION_LABELS = {
  /** Reading verbs that open the label and take what follows as their object ("View post"). */
  latinReadVerbs: ['view', 'read', 'show', 'preview', 'search', 'find', 'filter', 'sort', 'browse'],
  /** Action words that are also nouns; any other one ending the label is a second verb ("Preview Publish"). */
  latinNounWords: ['post', 'pay', 'checkout', 'register', 'signup', 'sign-up', 'purchase'],
  latinNounLabels: [
    'next post',
    'previous post',
    'prev post',
    'blog post',
    'forum post',
    'social post',
    'base pay',
    'net pay',
    'gross pay',
    'hourly pay',
    'annual pay',
    'monthly pay',
    'weekly pay',
    'cash register',
    'pay history',
    'pay method',
    'pay methods',
    'pay stub',
    'pay stubs',
    'pay slip',
    'pay slips',
    'pay period',
    'pay periods',
    'pay scale',
    'pay scales',
    'checkout history',
    'purchase history',
    'purchase histories',
    'purchase details',
    'purchase summary',
    'purchase receipt',
    'purchase receipts',
    'purchase record',
    'purchase records',
    'purchase list',
    'purchase status',
    'purchase info',
    'purchase method',
    'purchase methods',
    'buy history',
  ],
  latinNounLabelLeads: ['my', 'your', 'all', 'the', 'this', 'recent', 'download', 'export'],
  cjkPrefixes: browserSubmitNonActionPrefixesZh,
  cjkPrefixExceptions: browserSubmitNonActionPrefixExceptionsZh,
  cjkNounLabels: browserSubmitNounLabelsZh,
  cjkNounLabelTails: browserSubmitNounLabelTailsZh,
  cjkProgressLabels: browserSubmitProgressLabelsZh,
  cjkWholeLabels: browserSubmitWholeLabelsZh,
  cjkWholeLabelLeads: browserSubmitWholeLabelLeadsZh,
} as const;
