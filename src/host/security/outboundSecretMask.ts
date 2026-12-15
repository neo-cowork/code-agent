// ============================================================================
// Outbound Secret Mask — 可逆出云密钥掩码（N-PROMPT-SECRET-MASK）
// ============================================================================
// 出云方向：把消息文本里的密钥形态值换成占位符 {{SECRET_<KIND>_<8hex>}} 再发给模型
// 厂商；回包方向：把占位符换回原值。占位符 = HMAC(进程随机 key, 值) 前 8 位 hex，同一
// 值永远得到同一占位符（prompt cache 前缀不被扰动）。占位符→原值映射只存在内存，
// 不进日志不落盘。
//
// 规则复用 shared/security/secretPatternRegistry 的 high confidence 条目；值提取复用
// 条目自己的 redact(match, SENTINEL)——前缀/后缀（如 `API_KEY=`、`sk-`）留在明文，
// 只掩值本身。
//
// thinking 字符串字段两个方向都过掩码（N-FIX-OUTBOUND-MASK-THINKING-PLACEHOLDER-SHOWN）：
// 回包方向 ModelResponse.thinking 与流式 reasoning 分片里的占位符换回原值——用户在「思考」
// 折叠区看到的是自己的原值，不是 {{SECRET_…}}。
//
// 出云方向在规则之后多一步反查：回包还原过的文本会落库，并随历史、后续建议 / 归档判断这类
// 带着对话原文的提示词再次出云，而模型写下的占位符还原后未必还在规则形态里（`令牌 {{SECRET_…}}`
// 没有 `Bearer ` 前缀）。反查把本进程已知的原值换回各自的占位符，厂商拿到的仍是它当初收到
// 的那一串（见 maskOutboundText）。
// 回放的 thinking 只认「本进程还原过的」：还原后的原值落库，反查表只活在内存，重启后为空，
// 模型裸写的值（没有规则形态的上下文）谁也认不出；来历不明的 thinking（重启前落库的、开关中途
// 打开的）出云时置空——reasoning_content 字段仍在（协议要求在场，空串合法），内容不外发。
// thinking 类型的 content 部件 / responsesOutput / image 部件两个方向都不动（responsesOutput
// 原样回放给 /responses，里面本就是厂商自己给的形态）。
//
// 失败语义 fail-closed：掩码或还原抛错时以带稳定 code 的用户可读错误上抛，请求中
// 止，绝不静默明文外发。接线点同语义：ModelRouter._callProvider（legacy 引擎）、
// adapters/aiSdkAdapter.inferenceViaAiSdk（默认引擎的主 loop / provider fallback /
// 子代理公共入口）与 quickModel（后续建议 / 归档判断这类快模型旁路）。
// 文本已含占位符时，maskText 先在全文上跑值字符集含 `}` 的规则（URL 基本凭据、查询参数令牌、
// Cookie 头与会话赋值、完整与截断私钥——跨已有占位符整段命中并展开已知内层占位符，不产出嵌套
// 占位符），再按完整占位符切段、只在明文段上跑其余规则：env-secret 的值字符集含 `{` 不含 `}`，
// `KEY={{SECRET_…}}` 若不切段再扫一遍会套成嵌套占位符，并把半截占位符记成原值。maskOutboundText
// 里反查仍排在规则之后（见该函数注释）。

import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  secretPatternRegistry,
  type SecretPatternEntry,
} from '../../shared/security/secretPatterns';
import type { ToolCall } from '../../shared/contract';
import type {
  MessageContent,
  ModelMessage,
  ModelResponse,
  StreamCallback,
  StreamChunk,
} from '../model/types';
import { getConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';
import {
  recordOutboundMaskedRequest,
  type OutboundMaskReplacementRecord,
  type OutboundMaskRequestMeta,
} from './outboundSecretMaskRecorder';

const logger = createLogger('OutboundSecretMask');

/** redact 回调里标记「值在这里」的哨兵——真实文本里不会出现（NUL 包裹）。 */
const MASK_SENTINEL = '\u0000__NEO_OUTBOUND_SECRET__\u0000';

const HIGH_CONFIDENCE_ENTRIES: SecretPatternEntry[] = secretPatternRegistry.filter(
  (entry) => entry.confidence === 'high',
);

/** 完整占位符：{{SECRET_<TYPE 大写>_<8 位小写 hex>}}。 */
const PLACEHOLDER_PATTERN = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/g;
/** 整段值本身就是一个完整占位符（二次进掩码的 `?token={{SECRET_…}}`、`Cookie: {{SECRET_…}}` 等保持幂等）。 */
const SINGLE_PLACEHOLDER_PATTERN = new RegExp(`^${PLACEHOLDER_PATTERN.source}$`);
/**
 * 流式尾部驻留判据：文本结尾若是「可能成为占位符前缀」的最长后缀（`{`、`{{ABC`、
 * `{{SECRET_…}`、未知完整占位符），先扣住不发——占位符可能被 SSE 分片劈开，下一个
 * chunk 到齐才能还原。complete/error 时原样冲刷。
 */
const UNFINISHED_PLACEHOLDER_TAIL = /\{\{?[A-Z0-9a-f_]*\}?\}?$/;

/** 进程级随机 key：占位符可复现（同值同占位符）但跨进程不可预测。 */
const processMaskKey = randomBytes(32);
/** 占位符→原值映射。只在内存；进程重启即失效（重启后旧占位符本来就不再产生）。 */
const placeholderToValue = new Map<string, string>();

/**
 * 本进程还原过的 thinking（sha256，先进先出封顶）。回放的 thinking 只有在这里的才可信：它里面的
 * 占位符都是本进程还原的，原值都在 placeholderToValue 里，反查能整串换回。不在这里的（进程重启前
 * 落库的、掩码开关中途才打开的）没人能证明里面没有裸写的密钥，出云时置空。只存摘要，不存原文。
 */
const TRUSTED_THINKING_MAX = 4096;
const trustedThinking = new Set<string>();

function thinkingDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function trustThinking(text: string): void {
  if (text === '') return;
  const digest = thinkingDigest(text);
  if (trustedThinking.has(digest)) return;
  trustedThinking.add(digest);
  if (trustedThinking.size > TRUSTED_THINKING_MAX) {
    const oldest = trustedThinking.values().next().value;
    if (oldest !== undefined) trustedThinking.delete(oldest);
  }
}

/**
 * 本次 applyOutboundSecretMask 的替换回执收集槽（N-PROMPT-SECRET-MASK-FU2）：非 null
 * 期间 placeholderFor 每产出一个占位符就追加一条 {kind, placeholder}。窗口全程同步
 * （maskModelMessages 无 await），并发请求不会串账。只存占位符形态，绝不存原值。
 */
let replacementReceipt: OutboundMaskReplacementRecord[] | null = null;

function placeholderFor(entry: { type: string }, rawValue: string): string {
  // 后跑的规则（如 url-query-token）可能命中已含内层占位符的文本（sk-{{…}}）：
  // 入映射前先展开内层，保证映射值恒为原文，回包只需还原一层。
  const value = restoreText(rawValue);
  const digest = createHmac('sha256', processMaskKey).update(value, 'utf8').digest('hex').slice(0, 8);
  const placeholder = `{{SECRET_${entry.type.toUpperCase()}_${digest}}}`;
  // 8 hex 的键控摘要理论上可碰撞：先到先得，碰撞时后到的值仍被掩码（占位符不复用原值）。
  if (!placeholderToValue.has(placeholder)) placeholderToValue.set(placeholder, value);
  replacementReceipt?.push({ kind: entry.type.toUpperCase(), placeholder });
  return placeholder;
}

/**
 * 从一次命中里拆出「值」与前缀/后缀：调条目的 redact(match, SENTINEL)，再剥掉哨兵
 * 两侧留下的前缀/后缀。redact 不含哨兵（如私钥整块替换）或拆不回原匹配时，整个
 * 匹配就是值（token 形态密钥本来就该整块掩掉）。
 */
function maskMatch(entry: SecretPatternEntry, match: RegExpExecArray, skipSinglePlaceholder = false): string {
  const full = match[0];
  let prefix = '';
  let suffix = '';
  let value = full;
  if (entry.redact) {
    const redacted = entry.redact(match, MASK_SENTINEL);
    const at = redacted.indexOf(MASK_SENTINEL);
    if (at >= 0) {
      const candidatePrefix = redacted.slice(0, at);
      const candidateSuffix = redacted.slice(at + MASK_SENTINEL.length);
      if (
        full.startsWith(candidatePrefix)
        && full.endsWith(candidateSuffix)
        && full.length > candidatePrefix.length + candidateSuffix.length
      ) {
        prefix = candidatePrefix;
        suffix = candidateSuffix;
        value = full.slice(prefix.length, full.length - suffix.length);
      }
    }
  }
  if (!value) return full;
  if (skipSinglePlaceholder && SINGLE_PLACEHOLDER_PATTERN.test(value)) return full;
  return prefix + placeholderFor(entry, value) + suffix;
}

// ---- 本模块私有规则（不改共享 registry 的 confidence，免得连带收紧日志/遥测脱敏）----

/** Luhn 校验：只吃纯数字串。 */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** 已知发卡段 + 对应长度：Visa / MasterCard / Amex / Discover / UnionPay / JCB。 */
function hasKnownCardIssuer(digits: string): boolean {
  const n = digits.length;
  const p2 = Number(digits.slice(0, 2));
  const p4 = Number(digits.slice(0, 4));
  if (digits[0] === '4') return n === 13 || n === 16 || n === 19;
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return n === 16;
  if (p2 === 34 || p2 === 37) return n === 15;
  if (p4 === 6011 || p2 === 65) return n >= 16 && n <= 19;
  if (p2 === 62 || p2 === 35) return n >= 16 && n <= 19;
  return false;
}

/**
 * 登录令牌（Bearer）：区分大小写的 `Bearer `，令牌 >=20 字符且含数字，只掩令牌本身。
 * 「Bearer authentication scheme」这类散文没有数字、也不够长，不会命中。
 */
const BEARER_PATTERN = /\bBearer (?=[A-Za-z0-9._~+/=-]*\d)([A-Za-z0-9._~+/=-]{20,})/g;
/**
 * 银行卡号：13-19 位，数字间至多一个空格/短横；前后不得紧贴数字/字母（前面还不得是
 * 小数点或「字母数字+短横」，后面不得是 `.数字` 或 `-字母数字`——挡 UUID 尾段），再过 Luhn + 已知发卡段。
 */
const CARD_PATTERN = /(?<![\dA-Za-z.]|[\dA-Za-z]-)\d(?:[ -]?\d){12,18}(?![\dA-Za-z]|-[\dA-Za-z]|\.\d)/g;

/**
 * 邮箱：local@domain.tld，TLD >=2 个字母；前面不得紧贴 local 字符，后面不得紧贴域名字符
 * （句末句号放行）。`@scope/pkg`、`pkg@1.2.3`、`@decorator` 因缺 local 或 TLD 不会命中。
 */
const EMAIL_PATTERN = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9_%+-][A-Za-z0-9._%+-]*@((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,})(?![A-Za-z0-9_-])/g;
/** URL userinfo（`https://user:pw@host`）：前缀落在 scheme:// 之后、host 之前——交给凭据规则，不当邮箱。 */
const URL_USERINFO_PREFIX = /[a-z][a-z0-9+.-]*:\/\/[^\s/@]*$/i;
/** RFC 2606/6761 保留域名：文档示例，不是真实地址。 */
const RESERVED_EMAIL_DOMAIN = /(?:^|\.)example\.(?:com|org|net)$|\.(?:example|test|invalid|localhost)$/;
/** `name@2x.png` 类资源文件名：域名首段是 `<数字>x` 且尾段是常见图片/媒体扩展名。 */
const ASSET_FILE_DOMAIN = /^\d+x\.(?:png|jpe?g|gif|webp|svg|avif|heic|bmp|ico|mp4|mov)$/;
/** 代码属性 / 文件名尾巴（`x@pytest.fixture`、`docs@AGENTS.md`）：小清单，不是完整 TLD 库。 */
const CODE_TAIL_LABELS = new Set([
  'md', 'mdx', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'py', 'rs', 'go', 'yml', 'yaml', 'toml',
  'txt', 'sh', 'lock', 'log', 'cfg', 'ini', 'css', 'html',
  'fixture', 'cache', 'property', 'setter', 'getter', 'wraps', 'dataclass', 'staticmethod', 'classmethod',
  'abstractmethod', 'parametrize', 'skip', 'skipif', 'xfail', 'cached_property', 'lru_cache',
]);

function isEmailCandidate(text: string, offset: number, matched: string, domain: string): boolean {
  const local = matched.slice(0, matched.length - domain.length - 1);
  if (local.toLowerCase() === 'git') return false; // git@host SSH 远程
  const lower = domain.toLowerCase();
  if (RESERVED_EMAIL_DOMAIN.test(lower) || ASSET_FILE_DOMAIN.test(lower)) return false;
  if (CODE_TAIL_LABELS.has(lower.slice(lower.lastIndexOf('.') + 1))) return false;
  return !URL_USERINFO_PREFIX.test(text.slice(0, offset));
}

/**
 * 被截断的私钥块（N-PROMPT-SECRET-MASK-FU3）：会话原文先截断再进掩码（会话标题截 500 字、
 * 建议/归档判断截助手回复……）时，截断点可能落在 PEM 块中间、END 行没了，共享
 * pem-private-key 规则要求 BEGIN…END 成对，于是头部和半截正文原样外发。
 * maskSharedRules 先跑，成对的完整块已换成占位符，剩下的 BEGIN 头后面一定没有 END。
 * 头部后（隔空白或 JSON 转义换行）紧跟密钥正文——≥16 位 base64 或 RFC 1421 的
 * Proc-Type 头——或者头部之后到文本末尾只剩一小截 base64（截断点落在正文开头），就从
 * 头部一直掩到文本末尾；PEM 正文不含双引号，遇到双引号（含 JSON 的 `\"`）先收住，免得
 * 吞掉 toolCalls.arguments 这类 JSON 文本的收尾引号。只提到头部、后面不跟正文的散文和
 * 代码字面量不命中。
 */
function unterminatedPrivateKeyPattern(boundary: string): RegExp {
  return new RegExp(
    String.raw`-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----(?=(?:\s|\\[nrt])*(?:[A-Za-z0-9+/=]{16}|Proc-Type:|[A-Za-z0-9+/=]*(?:\.{3}|…)?${boundary}))(?:[^"\\]|\\[^"])*`,
    'g',
  );
}

const UNTERMINATED_PRIVATE_KEY_PATTERN = unterminatedPrivateKeyPattern('$');
// 全文扫描保留原分段末尾的短正文判据，命中后仍跨过占位符掩到块尾。
const PRIVATE_KEY_ACROSS_PLACEHOLDERS = unterminatedPrivateKeyPattern(`(?:$|${PLACEHOLDER_PATTERN.source})`);

/** Case-sensitive Bearer followed by 1–19 token characters at a cut boundary. Plain lowercase words are prose. */
const BEARER_REMNANT_PATTERN = /\bBearer ([A-Za-z0-9._~+/=-]{1,19}?)(?=\.{3}|…|\r?\n|$)/g;

/** 12–18 digits with single space/dash separators at a cut boundary, with a known issuer prefix and failing full-card validation. */
const CARD_REMNANT_PATTERN = /(?<![\dA-Za-z.]|[\dA-Za-z]-)(\d(?:[ -]?\d){11,17})([ -]?)(?=\.{3}|…|\r?\n|$)/g;

/** At least two local characters except git, then @ and an optional letter-led domain with no complete TLD at a cut boundary. */
const EMAIL_REMNANT_PATTERN = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9_%+-][A-Za-z0-9._%+-]+)@([A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.??)?(?=\.{3}|…|\r?\n|$)/g;

function hasKnownCardIssuerPrefix(digits: string): boolean {
  // These three lengths cover every issuer range in the full-card check.
  return [13, 15, 16].some((length) => hasKnownCardIssuer(digits.slice(0, length).padEnd(length, '0')));
}

/**
 * 值字符集含 `}`、文本已含 `{{SECRET_` 时须先在全文上跨占位符匹配的规则（唯一清单）：
 * 共享 registry 的 5 条 id + 本模块私有的截断私钥规则。
 */
const BRACE_CAPABLE_RULES = {
  sharedIds: new Set([
    'url-basic-auth',
    'url-query-token',
    'cookie-header',
    'session-cookie-assignment',
    'pem-private-key',
  ]),
  privatePatterns: [
    { type: 'private_key', pattern: UNTERMINATED_PRIVATE_KEY_PATTERN, acrossPlaceholders: PRIVATE_KEY_ACROSS_PLACEHOLDERS },
  ],
} as const;

const WHOLE_TEXT_SHARED_ENTRIES: SecretPatternEntry[] = HIGH_CONFIDENCE_ENTRIES.filter(
  (entry) => BRACE_CAPABLE_RULES.sharedIds.has(entry.id),
);
const SEGMENT_SHARED_ENTRIES: SecretPatternEntry[] = HIGH_CONFIDENCE_ENTRIES.filter(
  (entry) => !BRACE_CAPABLE_RULES.sharedIds.has(entry.id),
);

function maskBraceCapablePrivateRules(text: string, acrossPlaceholders = false): string {
  let output = text;
  for (const rule of BRACE_CAPABLE_RULES.privatePatterns) {
    const pattern = acrossPlaceholders ? rule.acrossPlaceholders : rule.pattern;
    pattern.lastIndex = 0;
    output = output.replace(pattern, (matched) =>
      placeholderFor({ type: rule.type }, matched));
  }
  return output;
}

function maskSegmentPrivateRules(text: string): string {
  let output = text.replace(BEARER_PATTERN, (_matched, token: string) =>
    `Bearer ${placeholderFor({ type: 'bearer_token' }, token)}`);
  output = output.replace(CARD_PATTERN, (matched) => {
    const digits = matched.replace(/[ -]/g, '');
    if (!passesLuhn(digits) || !hasKnownCardIssuer(digits)) return matched;
    return placeholderFor({ type: 'card_number' }, matched);
  });
  output = output.replace(EMAIL_PATTERN, (matched: string, domain: string, offset: number, whole: string) => {
    // JSON 文本里 `\n`/`\t` 转义的字母会被吞进 local 部分：把它留在占位符之外，免得产出非法的 `\{` 转义。
    const lead = offset > 0 && whole[offset - 1] === '\\' && /[ntrbf]/.test(matched[0]) ? 1 : 0;
    const email = matched.slice(lead);
    if (email.startsWith('@') || !isEmailCandidate(whole, offset + lead, email, domain)) return matched;
    return matched.slice(0, lead) + placeholderFor({ type: 'email' }, email);
  });
  output = output.replace(BEARER_REMNANT_PATTERN, (matched, token: string) =>
    /^[a-z]+$/.test(token) ? matched : 'Bearer ' + placeholderFor({ type: 'bearer_token' }, token));
  output = output.replace(CARD_REMNANT_PATTERN, (matched, value: string, separator: string) => {
    const digits = value.replace(/[ -]/g, '');
    if (!hasKnownCardIssuerPrefix(digits) || (passesLuhn(digits) && hasKnownCardIssuer(digits))) return matched;
    return placeholderFor({ type: 'card_number' }, value) + separator;
  });
  output = output.replace(EMAIL_REMNANT_PATTERN, (matched, local: string, domain: string | undefined, offset: number, whole: string) => {
    const lead = offset > 0 && whole[offset - 1] === '\\' && /[ntrbf]/.test(local[0]) ? 1 : 0;
    const addressLocal = local.slice(lead);
    if (addressLocal.length < 2 || addressLocal.toLowerCase() === 'git'
      || /\.[A-Za-z]{2,}\.?$/.test(domain ?? '') || URL_USERINFO_PREFIX.test(whole.slice(0, offset + lead))) return matched;
    return matched.slice(0, lead) + placeholderFor({ type: 'email' }, matched.slice(lead));
  });
  return output;
}

function maskPrivateRules(text: string): string {
  return maskSegmentPrivateRules(maskBraceCapablePrivateRules(text));
}

function maskText(text: string): string {
  // 文本已含占位符（如先掩后截再进 applyOutboundSecretMask）时：先在全文上跑值字符集含 `}`
  // 的规则（跨占位符命中，placeholderFor 展开已知内层占位符，不产出嵌套占位符），再按完整
  // 占位符切开，其余规则只扫明文段（挡住 env-secret 把 `KEY={{SECRET_…}}` 套成嵌套占位符）。
  if (!text.includes('{{SECRET_')) return maskPrivateRules(maskSharedRules(text));
  const afterWholeText = maskBraceCapablePrivateRules(
    maskSharedEntries(text, WHOLE_TEXT_SHARED_ENTRIES, true),
    true,
  );
  const pattern = new RegExp(`(${PLACEHOLDER_PATTERN.source})`, 'g');
  return afterWholeText
    .split(pattern)
    .map((part, index) => (
      index % 2 === 1
        ? part
        : maskSegmentPrivateRules(maskSharedEntries(part, SEGMENT_SHARED_ENTRIES))
    ))
    .join('');
}

function maskSharedRules(text: string): string {
  return maskSharedEntries(text, HIGH_CONFIDENCE_ENTRIES);
}

function maskSharedEntries(
  text: string,
  entries: readonly SecretPatternEntry[],
  skipSinglePlaceholder = false,
): string {
  let output = text;
  for (const entry of entries) {
    entry.pattern.lastIndex = 0;
    output = output.replace(entry.pattern, (...args: unknown[]) => {
      const matched = args[0] as string;
      const offset = args[args.length - 2] as number;
      const groups = args.slice(1, -2) as string[];
      const execMatch = [matched, ...groups] as unknown as RegExpExecArray;
      execMatch.index = offset;
      execMatch.input = output;
      if (entry.validate && !entry.validate(output, execMatch)) return matched;
      return maskMatch(entry, execMatch, skipSinglePlaceholder);
    });
  }
  return output;
}

function restoreText(text: string): string {
  if (!text.includes('{{SECRET_')) return text;
  return text.replace(PLACEHOLDER_PATTERN, (placeholder) => placeholderToValue.get(placeholder) ?? placeholder);
}

/** JSON 字符串文本里的还原：插入前先 JSON 转义，保证 arguments 仍是合法 JSON。 */
function restoreJsonText(text: string): string {
  if (!text.includes('{{SECRET_')) return text;
  return text.replace(PLACEHOLDER_PATTERN, (placeholder) => {
    const value = placeholderToValue.get(placeholder);
    return value === undefined ? placeholder : JSON.stringify(value).slice(1, -1);
  });
}

/** 占位符 → 原值映射里可反查的条目，按值长降序。 */
type KnownValues = Array<[placeholder: string, value: string]>;

function maskContent(content: string | MessageContent[], knownValues: KnownValues): string | MessageContent[] {
  if (typeof content === 'string') return maskOutboundText(content, knownValues);
  let changed = false;
  const parts = content.map((part) => {
    // 只掩 text 部件；thinking / compaction / image 部件一律不动。
    if (part.type === 'text' && typeof part.text === 'string') {
      const masked = maskOutboundText(part.text, knownValues);
      if (masked !== part.text) {
        changed = true;
        return { ...part, text: masked };
      }
    }
    return part;
  });
  return changed ? parts : content;
}

/**
 * 反查的原值门槛：本进程被规则认出过一次的原值，至少 8 位、且形如令牌——含字母，并含数字或
 * 标识符字符（字母 / 数字 / 下划线）之外的符号。纯单词 / 纯标识符 / 纯数字不反查：
 * `MY_PASSWORD=password` 这类弱值若按子串替换，之后每一轮出云文本里的「password」都会变成
 * 占位符；url-query-token / session-cookie-assignment 的值还可以只有一两个字符（`?token=1`）。
 * 8 与 registry 里 env-secret-assignment / openai-key 的值下限一致。
 */
const REVERSE_LOOKUP_MIN_VALUE_LENGTH = 8;

function isReverseLookupValue(value: string): boolean {
  return value.length >= REVERSE_LOOKUP_MIN_VALUE_LENGTH
    && /[A-Za-z]/.test(value)
    && (/\d/.test(value) || /[^A-Za-z0-9_]/.test(value));
}

/** 占位符里嵌的种类：`{{SECRET_<KIND>_<8hex>}}` → `<KIND>`（回执用）。 */
function placeholderKind(placeholder: string): string {
  return placeholder.slice('{{SECRET_'.length, placeholder.length - '_'.length - 8 - '}}'.length);
}

/**
 * 出云文本掩码：先规则，后反查。
 * 反查 = 把本进程已知的原值换回各自的占位符。回包还原过的文本会落库，并随历史、后续建议 /
 * 归档判断这类带着对话原文的提示词再次出云；模型把占位符写在规则形态之外（`令牌 {{SECRET_…}}`），
 * 还原后规则认不出裸值，下一轮就原样出云了。反查补上这一段：占位符与厂商当初收到的是同一串
 * （同值同占位符），模型看到的是它自己写过的那串。knownValues 按值长降序：短值是长值的一部分时，
 * 长的先替，免得短值把长值截胡成半截。进程重启后映射为空，反查与规则都管不到模型裸写的值——所以 thinking 只回放本进程还原过的（见 trustedThinking），正文 / 工具参数不在此列。
 *
 * 规则在反查之前跑（免得反查先把已知短值塞成占位符、切碎外层 env-secret 等规则形态）；文本里已含
 * `{{SECRET_` 时，maskText 先在全文上跑值字符集含 `}` 的规则（跨占位符整段命中并展开已知内层
 * 占位符），再按完整占位符切段、只在明文段上跑其余规则——env-secret 的值字符集含 `{` 不含 `}`，
 * `KEY={{SECRET_…}}` 若不按完整占位符切开再扫，会被掩成嵌套占位符（`KEY={{SECRET_ENV_SECRET_…}}}}`）
 * 并把半截占位符记成原值。
 * json：文本是 JSON 串（toolCalls.arguments）时原值以 JSON 转义形态出现，按转义形态找。
 */
function maskOutboundText(text: string, knownValues: KnownValues, json = false): string {
  let output = maskText(text);
  for (const [placeholder, value] of knownValues) {
    const escaped = json ? JSON.stringify(value).slice(1, -1) : value;
    const forms = escaped === value ? [value] : [escaped, value];
    for (const form of forms) {
      if (!output.includes(form)) continue;
      output = output.replaceAll(form, placeholder);
      replacementReceipt?.push({ kind: placeholderKind(placeholder), placeholder });
    }
  }
  return output;
}

/**
 * 出云掩码：任何角色（含 system）的 content / toolCalls[].arguments / toolCallText /
 * thinking（字符串字段；来历不明的置空）。不改动入参。
 */
function maskModelMessages(messages: ModelMessage[]): ModelMessage[] {
  let changed = false;
  // 反查表：映射一变就重排——本请求里排在前面的消息刚掩出来的原值，排在后面的消息就要用得上
  // （重启后的首个请求、中途打开开关时，密钥的原话和模型对它的裸写都在这一份历史里）。
  let knownValues: KnownValues = [];
  let knownSize = -1;
  let untrustedThinking = 0;
  const masked = messages.map((message) => {
    if (knownSize !== placeholderToValue.size) {
      knownSize = placeholderToValue.size;
      knownValues = [...placeholderToValue]
        .filter(([, value]) => isReverseLookupValue(value))
        .sort(([, a], [, b]) => b.length - a.length);
    }
    let next = message;
    const content = maskContent(message.content, knownValues);
    if (content !== message.content) {
      next = { ...next, content };
      changed = true;
    }
    if (message.toolCalls) {
      const sourceToolCalls = message.toolCalls;
      const toolCalls = sourceToolCalls.map((toolCall) => {
        const args = maskOutboundText(toolCall.arguments, knownValues, true);
        return args === toolCall.arguments ? toolCall : { ...toolCall, arguments: args };
      });
      if (toolCalls.some((toolCall, index) => toolCall !== sourceToolCalls[index])) {
        next = { ...next, toolCalls };
        changed = true;
      }
    }
    if (typeof message.toolCallText === 'string') {
      const toolCallText = maskOutboundText(message.toolCallText, knownValues);
      if (toolCallText !== message.toolCallText) {
        next = { ...next, toolCallText };
        changed = true;
      }
    }
    if (typeof message.thinking === 'string' && message.thinking !== '') {
      // 来历不明的 thinking 置空而不是尽力掩：见 trustedThinking 注释（fail-closed）。
      const trusted = trustedThinking.has(thinkingDigest(message.thinking));
      if (!trusted) untrustedThinking += 1;
      const thinking = trusted ? maskOutboundText(message.thinking, knownValues) : '';
      if (thinking !== message.thinking) {
        next = { ...next, thinking };
        changed = true;
      }
    }
    return next;
  });
  if (untrustedThinking > 0) {
    logger.warn('Outbound mask: replayed thinking not restored by this process was blanked', { count: untrustedThinking });
  }
  return changed ? masked : messages;
}

/** 对象树里的字符串叶子做原样还原（ModelResponse.toolCalls[].arguments 是对象形态）。
 * 映射里存的是掩码现场的原文切片（JSON 文本现场即含转义形态），这里原样给回；
 * JSON 文本形态的还原（argumentsDelta / 字符串形态参数）走 restoreJsonText 再转义。 */
function restoreStringLeaves(value: unknown): unknown {
  if (typeof value === 'string') return restoreText(value);
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const restored = restoreStringLeaves(item);
      if (restored !== item) changed = true;
      return restored;
    });
    return changed ? out : value;
  }
  if (value !== null && typeof value === 'object') {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const restored = restoreStringLeaves(child);
      if (restored !== child) changed = true;
      out[key] = restored;
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * 回包还原：content / contentParts 文本件 / toolCalls 参数 / thinking（落库与展示用的原值）。
 * responsesOutput 不动：它原样回放给 /responses，保持厂商给的形态。
 */
function restoreModelResponse(response: ModelResponse): ModelResponse {
  let next = response;
  if (typeof response.content === 'string') {
    const restored = restoreText(response.content);
    if (restored !== response.content) next = { ...next, content: restored };
  }
  if (typeof response.thinking === 'string') {
    const restored = restoreText(response.thinking);
    if (restored !== response.thinking) next = { ...next, thinking: restored };
    // 落库的就是这一串（response.thinking 原样入库），回放时凭它认出「本进程还原过」。
    trustThinking(restored);
  }
  if (response.contentParts) {
    let changed = false;
    const contentParts = response.contentParts.map((part) => {
      if (part.type === 'text' && typeof part.text === 'string' && part.text.includes('{{SECRET_')) {
        const restored = restoreText(part.text);
        if (restored !== part.text) {
          changed = true;
          return { ...part, text: restored };
        }
      }
      return part;
    });
    if (changed) next = { ...next, contentParts };
  }
  if (response.toolCalls) {
    let changed = false;
    const toolCalls = response.toolCalls.map((toolCall: ToolCall) => {
      // 契约形态是对象；个别 provider 运行时给 JSON 字符串时按 JSON 文本还原（防御）。
      const args = typeof toolCall.arguments === 'string'
        ? restoreJsonText(toolCall.arguments)
        : restoreStringLeaves(toolCall.arguments);
      if (args === toolCall.arguments) return toolCall;
      changed = true;
      return { ...toolCall, arguments: args as ToolCall['arguments'] };
    });
    if (changed) next = { ...next, toolCalls };
  }
  return next;
}

interface SplitTail {
  emit: string;
  hold: string;
}

/** 把「已还原完占位符」的文本切成可发部分 + 需驻留的疑似未完占位符尾巴。 */
function splitUnfinishedTail(text: string): SplitTail {
  const match = UNFINISHED_PLACEHOLDER_TAIL.exec(text);
  if (!match) return { emit: text, hold: '' };
  return { emit: text.slice(0, match.index), hold: match[0] };
}

/**
 * 流回调包装：text / reasoning / tool_call_delta.argumentsDelta 里的占位符还原后下发；疑似被
 * 分片劈开的占位符尾巴扣到下一个同类 chunk 或 complete/error/stream_break 再冲刷。reasoning
 * 与 text 各有各的缓冲（两条通道不会互相续完占位符）：reasoning 尾巴只等下一条 reasoning，
 * 其余携带可还原文本的 chunk（text / tool_call_*）到来前先冲刷，保持「思考在前」的顺序。
 */
function createStreamRestorer(onStream: StreamCallback): StreamCallback {
  let pendingText = '';
  let pendingArguments = '';
  let pendingArgumentsIndex: number | undefined;
  let pendingReasoning = '';

  const emit = (chunk: string | StreamChunk): void | Promise<void> => onStream(chunk);

  const flushText = async (): Promise<void> => {
    if (pendingText === '') return;
    const tail = pendingText;
    pendingText = '';
    // 走 text 通道形状（与正常下发一致），别发裸字符串让只认 typed chunk 的消费方丢字。
    await emit({ type: 'text', content: tail });
  };

  const flushReasoning = async (): Promise<void> => {
    if (pendingReasoning === '') return;
    const tail = pendingReasoning;
    pendingReasoning = '';
    await emit({ type: 'reasoning', content: tail });
  };

  const flushArguments = async (): Promise<void> => {
    if (pendingArguments === '') return;
    const tail = pendingArguments;
    const index = pendingArgumentsIndex ?? 0;
    pendingArguments = '';
    await emit({ type: 'tool_call_delta', toolCall: { index, argumentsDelta: tail } });
  };

  return async (chunk: string | StreamChunk): Promise<void> => {
    if (typeof chunk === 'string') {
      await flushReasoning();
      const { emit: toEmit, hold } = splitUnfinishedTail(restoreText(pendingText + chunk));
      pendingText = hold;
      if (toEmit !== '') await emit(toEmit);
      return;
    }
    switch (chunk.type) {
      case 'reasoning': {
        const { emit: toEmit, hold } = splitUnfinishedTail(
          restoreText(pendingReasoning + (chunk.content ?? '')),
        );
        pendingReasoning = hold;
        if (toEmit !== '') await emit({ ...chunk, content: toEmit });
        return;
      }
      case 'text': {
        await flushReasoning();
        const { emit: toEmit, hold } = splitUnfinishedTail(restoreText(pendingText + (chunk.content ?? '')));
        pendingText = hold;
        if (toEmit !== '') await emit({ ...chunk, content: toEmit });
        return;
      }
      case 'tool_call_start': {
        // 工具参数不可能续完文本占位符，先冲文本尾巴。
        await flushReasoning();
        await flushText();
        await emit(chunk);
        return;
      }
      case 'tool_call_delta': {
        await flushReasoning();
        await flushText();
        const toolCall = chunk.toolCall ?? { index: 0 };
        if (pendingArgumentsIndex !== undefined && toolCall.index !== pendingArgumentsIndex) {
          await flushArguments();
        }
        pendingArgumentsIndex = toolCall.index;
        const { emit: toEmit, hold } = splitUnfinishedTail(
          restoreJsonText(pendingArguments + (toolCall.argumentsDelta ?? '')),
        );
        pendingArguments = hold;
        if (toEmit !== '') {
          await emit({ ...chunk, toolCall: { ...toolCall, argumentsDelta: toEmit } });
        }
        return;
      }
      case 'complete':
      case 'error':
      case 'stream_break': {
        await flushReasoning();
        await flushText();
        await flushArguments();
        await emit(chunk);
        return;
      }
      default:
        // usage / token_estimate / reconnecting：不携带可还原文本，直通（也不冲刷尾巴——
        // 断流续接后同一条通道还会接着来）。
        await emit(chunk);
        return;
    }
  };
}

/** 掩码会话：出云消息 + 包装后的流回调 + 回包还原。 */
interface OutboundSecretMaskSession {
  readonly messages: ModelMessage[];
  readonly onStream?: StreamCallback;
  restore(response: ModelResponse): ModelResponse;
}

const MASK_FAILED_MESSAGE = 'Outbound secret masking failed; the request was not sent. You can turn off "Mask secrets before sending to the model vendor" in Settings > Privacy to send without masking. (code: OUTBOUND_SECRET_MASK_FAILED)';
const RESTORE_FAILED_MESSAGE = 'Outbound secret masking could not restore the model reply, so the reply was dropped. You can turn masking off in Settings > Privacy. (code: OUTBOUND_SECRET_MASK_RESTORE_FAILED)';

/**
 * 开关关（或缺省/settings 不可读）→ undefined，调用方走原样路径（请求字节不变）。
 * 开关开 → 立即掩码出云消息（失败抛带 code 的错误，请求中止，绝不明文外发）。
 * meta（可选 provider/model）只进替换回执（N-PROMPT-SECRET-MASK-FU2），不影响掩码本身。
 */
export function applyOutboundSecretMask(
  messages: ModelMessage[],
  onStream?: StreamCallback,
  meta?: OutboundMaskRequestMeta,
): OutboundSecretMaskSession | undefined {
  let enabled: boolean;
  try {
    enabled = getConfigService().getSettings().privacy?.outboundSecretMask === true;
  } catch {
    // settings 不可读按「关」处理——与 getProviderSettings 等既有读取点的容错口径一致。
    return undefined;
  }
  if (!enabled) return undefined;

  let masked: ModelMessage[];
  const replacements: OutboundMaskReplacementRecord[] = [];
  replacementReceipt = replacements;
  try {
    masked = maskModelMessages(messages);
  } catch (error) {
    throw new Error(MASK_FAILED_MESSAGE, { cause: error });
  } finally {
    replacementReceipt = null;
  }
  // 回执只记真发生替换的请求（空清单在 recorder 里是 no-op），且只含占位符形态。
  recordOutboundMaskedRequest(replacements, meta);

  return {
    messages: masked,
    onStream: onStream ? createStreamRestorer(onStream) : undefined,
    restore(response: ModelResponse): ModelResponse {
      try {
        return restoreModelResponse(response);
      } catch (error) {
        throw new Error(RESTORE_FAILED_MESSAGE, { cause: error });
      }
    },
  };
}

/**
 * 先掩后截。调用方若先 slice 再把残段放进引号，remnant 规则只认 `...` / 换行 / 文末，
 * 引号会把被切开的令牌、卡号、邮箱尾段挡住，明文出云。全文先走 maskText，占位符进
 * 同一张 placeholderToValue，回包还原仍然认得；截断点落在占位符内部时退到占位符之前。
 * 调用方随后还会进 applyOutboundSecretMask。maskText 跳过这里已经写好的完整占位符，
 * 第二次不会把 `KEY={{SECRET_…}}` 套成嵌套占位符，也不会把半截占位符写进反查表。
 * 开关关或 settings 不可读时与 `text.slice(0, maxChars)` 字节相同。替换回执的收集窗口
 * 与 applyOutboundSecretMask 相同：同步、结束即清空，真发生替换才记入回执。
 */
export function truncateForOutbound(text: string, maxChars: number): string {
  let enabled: boolean;
  try {
    enabled = getConfigService().getSettings().privacy?.outboundSecretMask === true;
  } catch {
    return text.slice(0, maxChars);
  }
  if (!enabled) return text.slice(0, maxChars);

  const replacements: OutboundMaskReplacementRecord[] = [];
  replacementReceipt = replacements;
  let masked: string;
  try {
    masked = maskText(text);
  } catch (error) {
    throw new Error(MASK_FAILED_MESSAGE, { cause: error });
  } finally {
    replacementReceipt = null;
  }
  recordOutboundMaskedRequest(replacements);
  return sliceBeforeSplitPlaceholder(masked, maxChars);
}

function sliceBeforeSplitPlaceholder(masked: string, maxChars: number): string {
  const sliced = masked.slice(0, maxChars);
  if (sliced.length === masked.length) return masked;
  const pattern = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    const start = match.index;
    const finish = start + match[0].length;
    if (start >= sliced.length) break;
    if (finish > sliced.length) return masked.slice(0, start);
  }
  return sliced;
}
