import type { DesktopWrite } from '../../task/desktopVerification';

const ROLE = /^AX(?:TextArea|TextField|StaticText)[ \t]+/;
const ANCHORS = /已经?|显示为|现在是|现为|\b(?:is|are|was|were|now)\b/giu;

// Second line of defence only: an anchored statement that still hedges, negates or defers.
const lexicon = {
  zh: [
    '不', '没', '未', '否', '无法', '无从', '难', '看不', '不清', '不明', '未知', '模糊', '失败', '误', '错',
    '疑', '存疑', '是否', '能否', '可能', '也许', '或许', '似', '似乎', '好像', '像', '貌似', '看起来', '仿佛', '大概',
    '估', '估计', '猜', '推测', '应该', '应当', '判断', '觉得', '认为', '以为', '感觉', '印象', '据说', '听说', '理论',
    '假', '如果', '若', '要是', '恐怕', '待', '待定', '仍', '尚', '还是', '依然', '依旧', '照旧', '复核', '核实', '核对',
    '验证', '基本', '大致', '大体', '差不多', '几乎', '部分', '有点', '有些', '略', '稍', '吗', '呢', '吧', '或', '？', '?',
    '理想', '预期', '预计', '上次', '之前', '以前', '此前', '先前', '原来', '原本', '本来', '曾', '通常', '一般', '有时', '预览',
  ],
  en: [
    'not', 'no', 'never', 'none', 'nothing', 'neither', 'nor', 'without', 'cannot', "can't", 'unable', 'fail', 'failed',
    'wrong', 'incorrect', 'unsure', 'uncertain', 'unclear', 'unknown', 'ambiguous', 'undetermined', 'inconclusive',
    'indeterminate', 'whether', 'if', 'unless', 'or', 'may', 'might', 'maybe', 'could', 'perhaps', 'possibly', 'probably',
    'likely', 'presumably', 'supposedly', 'reportedly', 'apparently', 'hopefully', 'seem', 'seems', 'seemingly', 'appear',
    'appears', 'look', 'looks', 'hard', 'difficult', 'tell', 'guess', 'assume', 'assumed', 'think', 'believe', 'suppose',
    'supposed', 'expected', 'theory', 'theoretically', 'pending', 'awaiting', 'yet', 'tbd', 'to be', 'should', 'verify',
    'confirm', 'review', 'recheck', 'unconfirmed', 'unverified', 'still', 'unchanged', 'before', 'previously', 'earlier',
    'almost', 'nearly', 'partly', 'partially', 'mostly', 'roughly', 'approximately', 'somewhat', 'but', 'though',
    'although', 'except', 'ideally', 'last', 'once', 'when', 'after', 'until', 'originally', 'initially', 'formerly', 'usually',
    'normally', 'sometimes', 'preview',
  ],
} as const;

// The state slot is closed: only these desktop states can follow an affirmative anchor.
const states = {
  zh: ['居中', '左对齐', '右对齐', '两端对齐', '对齐', '加粗', '粗体', '斜体', '下划线', '高亮', '选中', '勾选', '启用', '禁用', '显示',
    '隐藏', '打开', '关闭', '展开', '收起', '折叠', '聚焦', '激活', '最小化', '最大化', '保存', '删除', '移除', '重命名', '移动', '发送',
    '填写', '清空', '排序', '应用', '添加', '插入', '创建', '更新', '开启'],
  en: ['(?:left|right|center|centre) aligned', 'centered', 'centred', 'center-aligned', 'centre-aligned', 'left-aligned',
    'right-aligned', 'justified', 'aligned', 'bold', 'italic', 'italicized', 'underlined', 'highlighted', 'selected', 'checked',
    'unchecked', 'enabled', 'disabled', 'visible', 'hidden', 'shown', 'open', 'opened', 'closed', 'expanded', 'collapsed',
    'focused', 'active', 'minimized', 'maximized', 'saved', 'deleted', 'removed', 'renamed', 'moved', 'sent', 'filled',
    'cleared', 'sorted', 'applied', 'added', 'inserted', 'created', 'updated', 'on', 'off'],
} as const;
const ZH_STATE = `(?:${states.zh.join('|')})(?:显示|对齐|了|的|状态)?`;
const EN_STATE = `(?:${states.en.join('|')})`;

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');

function normalize(text: string): string {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().replace(/[。.!！]+$/u, '').trimEnd();
}

// The state left once anchors, spacing and punctuation are removed; equal to the prior state means nothing changed.
function core(text: string): string {
  return normalize(text.replace(ROLE, '')).toLowerCase().replace(ANCHORS, '').replace(/[^\p{L}\p{N}]/gu, '');
}

function matches(value: string, quote: string): boolean {
  return value === quote || (value.length === quote.length + 1 && value.startsWith(quote) && /[.。!！]$/u.test(value));
}

// Fail closed, regardless of UI locale. A receipt needs a statement that is one whole value of the same-window
// observation after the last write, the whole visible answer, different from the prior state, short, a single clause,
// free of hedges and inside a closed grammar: a bounded subject, an affirmative anchor and one listed state. Any other
// wording, including wording no list anticipates, is unverified. Normalization is for the rules only: it never
// manufactures a quote.
export const desktopReceiptPolicy = {
  lexicon,
  hedges: [
    new RegExp(lexicon.zh.map(escape).join('|') + '|(?<!已)确认', 'u'),
    new RegExp(`\\b(?:${lexicon.en.map(escape).join('|')})\\b|n['’]t\\b`, 'i'),
    /(?<!\b(?:is|was) )\bconfirmed\b|\bconfirmed (?:can|could|may|might|must|shall|should|will|would)\b/i,
  ],
  clause: /[，,；;、。.!！…:：]|或|\bor\b/iu,
  affirmative: [
    // At most twelve characters of subject, 已/已经/显示为/现在是/现为, then one listed state.
    new RegExp(`^.{1,12}?(?:已经?|显示为|现在是|现为)${ZH_STATE}$`, 'u'),
    // At most six words of subject, is/are/was/were (optionally now) or now, then one listed state, optionally now.
    new RegExp(`^(?:\\S+ ){1,6}(?:(?:is|are|was|were)(?: now)?|now) ${EN_STATE}(?: now)?$`, 'iu'),
    // At most six words of subject, one listed state, ending with now.
    new RegExp(`^(?:\\S+ ){1,6}${EN_STATE} now$`, 'iu'),
  ],

  review(write: DesktopWrite, receipt: { writeId: string; readId: string } | undefined, visible: string, declaration?: string) {
    const observation = write.observation;
    if (!write.window || !observation || receipt?.writeId !== write.id || receipt.readId !== observation.id) return 'source';
    // Persisted receipts retain only IDs: the visible answer then stands in for the declared statement. The statement
    // must be one whole observed value (an element value or label, or a plain-text state), never a fragment of one.
    const quote = (declaration === undefined ? [visible, visible.replace(/[.。!！]$/u, '')] : [declaration]).find(item =>
      item.trim().length >= 4 && item.length <= 160 && !/-->|[\r\n]/.test(item)
      && observation.values.some(value => matches(value, item)) && matches(visible, item));
    if (quote === undefined) return 'statement';
    const prior = write.priorState;
    if (prior !== undefined && (prior.includes(quote) || core(prior).includes(core(quote)))) return 'unchanged';
    const statement = normalize(quote);
    const han = statement.match(/\p{Script=Han}/gu)?.length ?? 0;
    const words = statement.split(' ').filter(word => /\p{Script=Latin}/u.test(word)).length;
    if (han > 40 || words > 12 || this.clause.test(statement)) return 'shape';
    if (this.hedges.some(hedge => hedge.test(statement))) return 'hedge';
    if (!this.affirmative.some(pattern => pattern.test(statement))) return 'affirmative';
    return 'confirmed';
  },
} as const;
