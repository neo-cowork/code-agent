// ============================================================================
// 无文件夹会话的按会话产出目录（N-DELIVERABLE-WORKDIR-DEFAULT / N-DELIVERABLE-WORKDIR-LAZY）
// ============================================================================
// 没绑定项目文件夹的会话（快速对话等）此前所有产物共用同一个扁平默认目录
// （getDefaultWorkDirectory()，通常 ~/Neo），全堆在一层。本模块在新会话首轮为它
// 在该目录下规划一个自己的可见子目录：任务_MMDD_<标题>（英文 UI Task_MMDD_<标题>）。
// 命名规则：前缀跟随界面语言，规则标题保留用户自己的用词和语言。词间保留单个空格，
// 首尾无空格。标题用完整短语，不留移除 URL 或路径造成的空洞，末尾不带文件扩展名。
//
// 懒开（N-DELIVERABLE-WORKDIR-LAZY）：首轮只规划不落盘（planSessionWorkDirectory），
// 纯问答会话不产生任何目录；首个非只读工具派发前才补 mkdir
// （materializeSessionWorkDirectory，幂等）。目录只创建、永不删除/改名；标题洗掉
// 文件系统非法字符，撞名追加 -2/-3 后缀。首轮智能标题还没算完，目录名回退到
// 通过质量检查的干净短首句；其余请求允许时限时取小模型摘要，失败用规则名。标题就位后可重规划
// （maybeReplanSessionWorkDirectory），盘上零改动。标题本身也先按分句切再截 40 字
// （截断停在分句/词边界）；降级标题（消息前缀 / 以 `...` 结尾）不重规划。
//
// 撞名占用（rework r2）：懒开后路径先记进会话行、盘上迟迟不出现，纯磁盘判定看不见
// 这些占用——两个同日同题会话会拿到同一路径，后写的一家把文件混进先写的一家的目录。
// 候选名判定改为「磁盘已有条目 ∪ 其它会话行已记下的 workingDirectory」（reservedPaths
// 由调用方从会话库取，见 sessionWorkDirectoryReservations）。运行开始前（agent preflight）
// 发现行内路径也被其它会话占用且盘上尚无内容时，maybeDivertCollidingSessionWorkDirectory
// 趁零数据损失改道到同基础名的下一个空闲后缀；盘上已有内容的路径不动（可能是本会话
// 早前轮次的产出，改道会把文件丢在旧目录）。
//
// 进程内占名（rework r3）：agent 回写会话行之前 reservedPaths 仍是空的，两个同时进来的
// 规划都会看见空盘、拿到同一条未落盘路径，后写的一家把文件混进先写的目录。findFree
// 在磁盘检查返回之后、再次 await 或 return 之前，同步把选中的绝对路径记进本进程占用集；
// 之后的 plan / replan / divert 把它当磁盘条目，哪怕占用列表过期、目录从未创建。
// 名字占到进程退出为止——调用方可能还没把路径写进会话行，这里不释放；烧掉一个没人
// 再用的名字可以接受。不在默认工作根下 mkdir、建锁文件。重规划只豁免本会话自己的
// 当前路径，且仅当本次搜索开始前本进程已经占住它（标题洗出来仍是这条路径时返回
// undefined，而不是 -2）；改道不豁免。
// ============================================================================

import * as fs from 'fs/promises';
import * as path from 'path';
import type { Message, MessageAttachment } from '../../shared/contract/message';
import { needsArtifactTaskBrief } from '../prompts/artifactGeneration';
import { detectTaskFeatures } from '../prompts/systemReminders';
import { getConfigService } from '../services/core/configService';
import {
  deriveRuleSummaryTitle, isPlaceholderSessionTitle, isProvisionalAutoTitle, stripTitleRequestBoilerplate,
} from '../../shared/sessionTitlePlaceholder';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../shared/telemetryRecovery';
import { localizeBuiltinRole } from '../../shared/localizeBuiltinRole';
import { SESSION_WORK_DIRECTORY_TIMEOUTS } from '../../shared/constants/timeouts';
import { buildHostSessionTitlePrompt } from '../session/sessionTitleHostPrompt';
import { getDefaultWorkDirectory, getDefaultWorkDirectoryPaths } from './configPaths';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('SessionWorkDirectory');

export interface SessionWorkDirectoryOptions {
  /** 会话标题；占位标题（「新对话」等）视为没有标题 */
  sessionTitle?: string;
  /** 首条用户消息；没有可用标题时，短分句直用，长/脏请求限时摘要后规则兜底。 */
  userMessage?: string;
  /** 仅首轮规划调用；undefined 表示小模型不可用。配置层不依赖模型层。 */
  askTitle?: (prompt: string, signal: AbortSignal) => Promise<{ success: boolean; content?: string } | undefined>;
  /** Use the rule title immediately for a native turn without a recognized deliverable workflow. */
  deferModelTitle?: boolean;
  /** 空消息首轮以首个非空附件名兜底；文件去扩展名，文件夹保留名称。 */
  attachments?: readonly Pick<MessageAttachment, 'name' | 'category'>[];
  /** 目录名里的 MMDD 取这个时间戳（缺省 Date.now()），本地时区 */
  now?: number;
  /** 语言档：zh → 任务_ 前缀，en → Task_ 前缀；缺省读 ui.language，读失败按 zh */
  language?: 'zh' | 'en';
  env?: NodeJS.ProcessEnv;
  /**
   * 已被占用的路径（其它会话行已记下、可能尚未落盘的规划路径）：与磁盘条目一样
   * 参与撞名判定。懒开后纯问答会话的路径永不落盘，只看磁盘会让两个会话共享目录。
   */
  reservedPaths?: readonly string[];
  /** 数字后缀用尽后改用的唯一后缀；缺省抛错，由调用方兜底。 */
  exhaustedSuffix?: string;
}

export interface ReplanSessionWorkDirectoryOptions {
  /** 会话行里持久化的工作目录（候选的懒规划路径） */
  workingDirectory: string;
  /** 会话当前标题；占位/缺失视为不可用，不重规划 */
  sessionTitle?: string;
  /** 首条用户消息；标题若只是它的降级截断（前缀 / 派生 / 以 `...` 结尾）则不重规划 */
  userMessage?: string;
  /** 仅在目录可重规划时读取首条消息；失败保留当前目录，不阻断会话。 */
  loadFirstUserMessage?: () => Promise<Pick<Message, 'content' | 'attachments'> | undefined>;
  env?: NodeJS.ProcessEnv;
  /** 其它会话行已记下的占用路径；本会话自己的当前路径会自动从占用集中剔除 */
  reservedPaths?: readonly string[];
}

export interface DivertSessionWorkDirectoryOptions {
  /** 会话行里持久化的工作目录（疑似与其它会话撞名的规划路径） */
  workingDirectory: string;
  /** 其它会话行已记下的占用路径（不含本会话自己的） */
  reservedPaths: readonly string[];
  env?: NodeJS.ProcessEnv;
}

const TITLE_MAX_CHARS = 40;
/** 撞名后缀封顶：-2 … -100 全撞说明目录名生成已病态，抛错走调用方兜底 */
const COLLISION_SUFFIX_LIMIT = 100;

/** 点号后接空白或句末才分句，保留域名和文件名中的点号。 */
const CLAUSE_DELIMITERS = /[。！？!?；;，,\n]|\.(?=\s|$)/;
const CLAUSE_BOUNDARIES = new RegExp(CLAUSE_DELIMITERS, 'g');
const RULE_SEGMENT_DELIMITERS = new RegExp(String.raw`[（）()［］[\]【】{}｛｝：:、]|${CLAUSE_DELIMITERS.source}`);
const CJK_TITLE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const TRAILING_FILE_EXTENSIONS = /(?:\.(?:md|txt|html?|csv|json|xml|pdf|docx?|xlsx?|pptx?|key|pages|numbers|rtfd?|png|jpe?g|gif|svg|mp3|mp4|mov|zip|app)[\s.]*)+$/i;

/** 本模块规划出的目录名形状（任务_MMDD_ / Task_MMDD_）。重规划只认这个形状。 */
const PLANNED_FOLDER_NAME_PATTERN = /^(任务|Task)_\d{4}_/;

/** Windows/macOS 文件名非法字符 + 控制字符（任务书口径：/ \ : * ? " < > | 与控制符） */
// eslint-disable-next-line no-control-regex -- 控制字符正是要剥离的目标，不是误写
const ILLEGAL_FOLDER_CHARS = /[/\\:*?"<>|\u0000-\u001f\u007f]/g;

/** UI 语言跟随用户设置（ui.language）；读取失败按中文兜底，目录创建不许被设置读取炸掉。 */
function readUiLanguage(): 'zh' | 'en' {
  try {
    return getConfigService().getSettings().ui.language === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

function usableSessionTitle(sessionTitle: string | undefined): string | undefined {
  const trimmed = sessionTitle?.trim();
  if (!trimmed || isPlaceholderSessionTitle(trimmed)) return undefined;
  return trimmed;
}

/** 第一个分句：到第一个句读/换行即止（整句没有分句符则取整句）。 */
function firstClause(text: string): string {
  return text.split(CLAUSE_DELIMITERS)[0] ?? '';
}

/**
 * 40 字上限优先停在分句符或拉丁文功能词前，再退到最后一个空格（完整词）；
 * 都没有才硬切。截断可能留下尾空白/尾点（Windows 目录名不允许），一并收掉。
 */
function capFolderTitle(text: string): string {
  const chars = Array.from(text);
  const window = chars.length <= TITLE_MAX_CHARS
    ? text
    : chars.slice(0, TITLE_MAX_CHARS).join('');
  if (chars.length > TITLE_MAX_CHARS) {
    const lookahead = window + chars[TITLE_MAX_CHARS];
    const lastClause = Array.from(lookahead.matchAll(CLAUSE_BOUNDARIES))
      .findLast(({ index }) => index < window.length);
    if (lastClause?.index) {
      const cut = window.slice(0, lastClause.index).replace(/[\s.]+$/, '');
      if (cut) return cut;
    }
    const lastSpace = window.lastIndexOf(' ');
    if (lastSpace > 0) {
      if (!CJK_TITLE.test(text)) {
        // 只有整个词都落在窗口内才纳入判断；连续虚词（如 of the / in the）一并回退到整段之前。
        const wholeWords = chars[TITLE_MAX_CHARS] === ' ' ? window : window.slice(0, lastSpace);
        const words = wholeWords.split(' ');
        let cutIndex = words.length - 1;
        while (cutIndex > 0 && !EN_FUNCTION_WORDS.has(words[cutIndex].toLowerCase())) {
          cutIndex -= 1;
        }
        if (cutIndex > 0) {
          while (cutIndex > 0 && EN_FUNCTION_WORDS.has(words[cutIndex - 1].toLowerCase())) {
            cutIndex -= 1;
          }
          const phrase = words.slice(0, cutIndex).join(' ');
          if (countContentWords(phrase) >= 2) return phrase.replace(/[\s.]+$/, '');
        }
      }
      const cut = window.slice(0, lastSpace).replace(/[\s.]+$/, '');
      if (cut) return cut;
    }
  }
  return window.replace(/[\s.]+$/, '');
}

/** 洗目录名：去前导点后再取第一个分句，再去非法字符与控制符、折叠空白、按边界截 40 字符。洗完为空返回 undefined。 */
function sanitizeFolderTitle(raw: string): string | undefined {
  // 先剥前导点，避免生成隐藏目录。
  const prepared = raw.trim().replace(/^\.+/, '');
  const clause = firstClause(prepared);
  const stripped = clause.replace(ILLEGAL_FOLDER_CHARS, '');
  const collapsed = stripped.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  const capped = capFolderTitle(collapsed).replace(TRAILING_FILE_EXTENSIONS, '').replace(/[\s.]+$/, '');
  return capped || undefined;
}

/** 先判原始分句，避免清掉括号/URL 后把脏请求误当短标题。 */
function needsShortTaskTitle(clause: string): boolean {
  return Array.from(clause).length > 16
    || /[（）()［］[\]【】{}｛｝：:、`/\\]/.test(clause)
    || deriveRuleSummaryTitle(clause) !== clause;
}

/** 被整段删掉的路径/URL/代码记号留下的洞：私有区字符而不是空格，洞两侧是否悬空才看得出来。 */
const REMOVED_TOKEN = '\uE000';
const REMOVED_TOKEN_RUN = /\s*\uE000(?:\s*\uE000)*\s*/g;
/** 中文悬空虚词：名字落在这些字上（或洞贴着它们）读起来是半句。 */
const ZH_DANGLING_CHARS = new Set(Array.from('的了着过吗呢吧和与及或跟同在把被对给向为从到'));
/** 开头只拦助词与连词：中文祈使句以介词开头（给客户写方案、从表格提取数据）本身是完整短语。 */
const ZH_LEADING_DANGLING_CHARS = new Set(Array.from('的了着过吗呢吧及或'));
/** 以上字收尾/起头却是实词的常见双字词，不当悬空。 */
const ZH_CONTENT_WORDS = new Set(('目的 的确 合同 共同 相同 不同 协同 如同 认同 赞同 陪同 通过 经过 超过 不过 错过 过滤 过期 过程 过去 过往 过渡 '
  + '存在 现在 实在 正在 所在 潜在 核对 校对 比对 派对 面对 针对 应对 相对 绝对 反对 配对 供给 补给 方向 导向 转向 面向 走向 意向 '
  + '行为 作为 认为 成为 称为 视为 参与 普及 涉及 及时 及格 或许 或者 总和 温和 平和 缓和 服从 签到 收到 得到 达到 做到 找到 提到 报到 '
  + '为了 除了 了解 着手 着重 着陆 过年 酒吧 网吧 贴吧 氧吧 不对').split(' '));
/** 与 sessionTitlePlaceholder 的 FUNCTION_WORDS 同表：英文名停在/起在这些词上是半截。 */
const EN_FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'at',
  'with', 'by', 'from', 'into', 'about', 'as', 'is', 'are', 'be',
]);
/** 冠词、to 和 about 可引出完整标题（to build a site / About us page）。 */
const EN_LEADING_DANGLING_WORDS = new Set(Array.from(EN_FUNCTION_WORDS).filter((word) => !['the', 'a', 'an', 'to', 'about'].includes(word)));

function endsDangling(text: string, truncated = true): boolean {
  const last = text.split(' ').filter(Boolean).pop() ?? '';
  if (EN_FUNCTION_WORDS.has(last.toLowerCase())) return true;
  const chars = Array.from(last);
  const lastChar = chars[chars.length - 1] ?? '';
  // 未被截断的完整分句只拒句末状态助词「了」（如「拖进来了」）；其余收尾多为完整实词（求和/横向/迟到/跳过/接着/重复的）。
  if (!truncated) return lastChar === '了';
  return ZH_DANGLING_CHARS.has(lastChar) && !ZH_CONTENT_WORDS.has(chars.slice(-2).join(''));
}

function startsDangling(text: string, zhChars: ReadonlySet<string>, enWords: ReadonlySet<string>): boolean {
  const first = text.split(' ').find(Boolean) ?? '';
  if (enWords.has(first.toLowerCase())) return true;
  const chars = Array.from(first);
  return zhChars.has(chars[0] ?? '') && !ZH_CONTENT_WORDS.has(chars.slice(0, 2).join(''));
}

/** 洞贴着虚词（`整理 和 的会议记录`）= 删掉的记号原本是句子成分；洞夹在两个实词之间只折叠（`整理 合同`）。 */
function hasDanglingHole(text: string): boolean {
  const parts = text.split(REMOVED_TOKEN).map((part) => part.trim());
  return parts.some((part, index) => Boolean(part) && (
    (index < parts.length - 1 && endsDangling(part))
    || (index > 0 && startsDangling(part, ZH_DANGLING_CHARS, EN_FUNCTION_WORDS))
  ));
}

/** 有空格却不足两个实词（`the contracts`）仍是碎片。 */
function isFolderTitleFragment(name: string): boolean {
  return name.includes(' ') && countContentWords(name) < 2;
}

function countContentWords(text: string): number {
  return text.replace(REMOVED_TOKEN_RUN, ' ').split(' ')
    .filter((word) => word && !EN_FUNCTION_WORDS.has(word.toLowerCase())).length;
}

/** 规则候选取用户的任务短语，再做质量检查；不合格返回 undefined。 */
function acceptableRuleFolderTitle(segment: string, language?: 'zh' | 'en'): string | undefined {
  const isCjk = CJK_TITLE.test(segment);
  const clause = isCjk
    ? deriveRuleSummaryTitle(segment, language, { avoidFragment: true })
    : stripTitleRequestBoilerplate(segment) || segment;
  const coordinated = isCjk ? null : / (?:and|then) /i.exec(clause);
  const derived = coordinated && countContentWords(clause.slice(0, coordinated.index)) >= 2
    ? clause.slice(0, coordinated.index)
    : clause;
  if (hasDanglingHole(derived)) return undefined;
  const truncated = !segment.endsWith(derived);
  // 完整问句（结论合理吗）只收掉句末语气词，不当半句；了仍按悬空拒，未截断的完整实词收尾不误杀。
  let phrase = derived.replace(REMOVED_TOKEN_RUN, ' ');
  // 逐字收尾，避免「酒吧吗」去掉语气词后继续吃掉名词里的「吧」。
  while (/\S{2}[吗呢吧]$/u.test(phrase) && !ZH_CONTENT_WORDS.has(phrase.slice(-2))) {
    phrase = phrase.slice(0, -1);
  }
  const name = sanitizeFolderTitle(phrase);
  if (!name || endsDangling(name, truncated) || isFolderTitleFragment(name)
    || startsDangling(name, ZH_LEADING_DANGLING_CHARS, EN_LEADING_DANGLING_WORDS)) return undefined;
  return name;
}

/**
 * 路径/URL 是输入材料，不是任务名；先整段移除（留洞标记）再分句，绝不拼接斜杠两侧。
 * 候选：首个分句，再加后面以请求套话开头的分句（`请逐份摘要并写入 notes.md`）；
 * 第一个合格的胜出，全不合格返回 undefined，由调用方落到 untitled。
 */
function cleanRuleFolderTitle(message: string, language?: 'zh' | 'en'): string | undefined {
  const hole = ` ${REMOVED_TOKEN} `;
  const prose = message
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/g, hole)
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s（）()【】[\]，。；：、]+/gi, hole)
    .replace(/(?:[a-z]:\\|~?\/|\.{1,2}\/|\b[\w.-]+[/\\])[^\s（）()【】[\]，。；：、\uE000]*/gi, hole)
    .trim();
  // 开头的【紧急】/（续）是标签不是任务：先剥掉再分句；整条只剩标签时取第一个非空段，不让首段空串吞掉全部兜底。
  const untagged = prose.replace(/^[（(［[【{｛][^）)］\]】}｝]*[）)］\]】}｝]\s*/, '');
  const segments = (untagged || prose).split(RULE_SEGMENT_DELIMITERS)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter((segment) => segment.replace(REMOVED_TOKEN_RUN, '').trim());
  // 以请求套话开头的后续分句也可能是用户真正下的指令。
  const requests = segments.slice(1).filter((segment) => {
    const instruction = stripTitleRequestBoilerplate(segment);
    return instruction && instruction !== segment;
  });
  for (const candidate of [...segments.slice(0, 1), ...requests]) {
    const title = acceptableRuleFolderTitle(candidate, language);
    if (title) return title;
  }
  return undefined;
}

async function chooseFirstTurnFolderTitle(options: SessionWorkDirectoryOptions): Promise<string | undefined> {
  // 文件夹命名与标题共用恢复提示清洗入口：只剩提示的消息按空消息处理，沿用附件名兜底。
  const message = stripTelemetryRecoveryNoticeOrResidue(options.userMessage ?? '').trim();
  if (!message) return undefined; // 附件名沿用既有路径。
  const started = Date.now();
  const logDecision = (source: 'model' | 'rule' | 'short-clean', reason: string) => {
    logger.info(`Task folder title source=${source} elapsedMs=${Date.now() - started} reason=${reason}`);
  };
  const clause = firstClause(message);
  if (!needsShortTaskTitle(clause)) {
    const title = acceptableRuleFolderTitle(clause, options.language);
    if (title) {
      logDecision('short-clean', 'clean-first-clause');
      return title;
    }
  }
  let reason = options.deferModelTitle ? 'deferred-native-turn' : 'unavailable';
  const askTitle = options.deferModelTitle ? undefined : options.askTitle;
  if (askTitle) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        Promise.resolve().then(() => askTitle(
          buildHostSessionTitlePrompt(message.slice(0, 500)), controller.signal,
        )),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => { resolve('timeout'); controller.abort(); }, SESSION_WORK_DIRECTORY_TIMEOUTS.TITLE_WAIT_MS);
        }),
      ]);
      if (answer === 'timeout') reason = 'timeout';
      else if (answer) {
        const title = answer.success ? answer.content?.trim().replace(/^["'「『]|["'」』]$/g, '').replace(/[。！？.!?]$/g, '') : undefined;
        const flatMessage = message.replace(/\s+/g, ' ');
        const flatTitle = title?.replace(/(?:\.\.\.|…)+$/, '').replace(/\s+/g, ' ');
        // 与会话标题相同的前缀/反向前缀回声检查；目录不豁免短回声。
        const echo = flatTitle && (flatMessage.startsWith(flatTitle) || flatTitle.startsWith(flatMessage));
        const cleaned = title && !/[（）()［］[\]【】{}｛｝：:、`/\\]/.test(title)
          && deriveRuleSummaryTitle(title.slice(0, 16)) === title.slice(0, 16)
          ? sanitizeFolderTitle(title) : undefined;
        if (title && !echo && cleaned === title && Array.from(title).length <= TITLE_MAX_CHARS) {
          logDecision('model', 'short-title');
          return title;
        }
        reason = echo ? 'echo' : title ? 'invalid-answer' : 'no-answer';
      }
    } catch {
      reason = 'error';
    } finally {
      clearTimeout(timer);
    }
  }
  logDecision('rule', reason);
  // 没有合格候选时宁可 untitled（由 buildSessionFolderBaseName 兜底），也不把半句或原始路径当名字。
  return cleanRuleFolderTitle(message, options.language);
}

/**
 * 降级标题（小模型不可用时 deriveFallbackSessionTitle 的产物）不是人话摘要：
 * 以 `...` 结尾，或只是首条消息的前缀/派生。此时首轮分句名已经更好，不重规划。
 */
function isDegradedFallbackTitle(
  title: string,
  options: { userMessage?: string; currentFolderName: string },
): boolean {
  const trimmed = title.trim();
  if (trimmed.endsWith('...')) return true;

  const message = options.userMessage?.trim();
  if (message) {
    const firstLine = message.split('\n')[0] ?? '';
    if (message.startsWith(trimmed) || firstLine.startsWith(trimmed)) return true;
    const firstLinePrefix = Array.from(firstLine).slice(0, 50).join('');
    if (trimmed === firstLinePrefix || trimmed === `${firstLinePrefix}...`) return true;
  }

  const currentTitlePart = options.currentFolderName
    .replace(PLANNED_FOLDER_NAME_PATTERN, '')
    .replace(/-\d+$/, '');
  return Boolean(
    currentTitlePart
    && trimmed.startsWith(currentTitlePart)
    && trimmed.length > currentTitlePart.length,
  );
}

function buildSessionFolderBaseName(options: SessionWorkDirectoryOptions): string {
  const date = new Date(options.now ?? Date.now());
  const mmdd = `${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const effectiveLanguage = options.language ?? readUiLanguage();
  const prefix = effectiveLanguage === 'en' ? 'Task' : '任务';
  // 与 chooseFirstTurnFolderTitle 同一道恢复提示清洗：只剩提示的消息等同空消息，走附件名/untitled。
  const userMessage = stripTelemetryRecoveryNoticeOrResidue(options.userMessage ?? '');
  const rawTitle = usableSessionTitle(options.sessionTitle);
  const localizedTitle = rawTitle && effectiveLanguage === 'en'
    ? localizeBuiltinRole(rawTitle, { name: rawTitle }, effectiveLanguage).name
    : rawTitle;
  const title = sanitizeFolderTitle(localizedTitle ?? '')
    ?? sanitizeFolderTitle(userMessage)
    ?? (!userMessage.trim() ? attachmentFolderTitle(options.attachments) : undefined)
    ?? 'untitled';
  return `${prefix}_${mmdd}_${title}`;
}

function attachmentFolderTitle(attachments: SessionWorkDirectoryOptions['attachments']): string | undefined {
  const first = attachments?.find((attachment) => attachment.name.trim());
  if (!first) return undefined;
  const basename = first.name.trim().split('/').pop() ?? '';
  const stem = first.category === 'folder' ? basename : path.parse(basename).name;
  // 纯附件目录名沿用原先的首个点号截断边界。
  return sanitizeFolderTitle(stem.trimStart().replace(/^\.+/, '').split('.')[0] ?? '');
}

async function existsOnDisk(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

/** 目录里已经有文件（或任何条目）＝有内容；不存在/为空/读不了都算没内容。 */
async function directoryHasContent(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).length > 0;
  } catch {
    return false;
  }
}

/** 占用集：解析到绝对路径后只留默认工作根之内的（之外的永远撞不到候选名）。 */
function resolveReservationSet(root: string, reservedPaths: readonly string[] | undefined): Set<string> {
  const reserved = new Set<string>();
  for (const raw of reservedPaths ?? []) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (isPathWithinRoot(resolved, root)) reserved.add(resolved);
  }
  return reserved;
}

/**
 * 本进程已经交给调用方、但会话行可能还没写下、目录也可能永远不建的路径。
 * 只在内存里占名，不创建目录或锁文件。已提交的占名保留至进程退出；只有调用方
 * 能确认本次规划未提交，才可在放弃规划时释放。
 */
const claimedSessionWorkDirectories = new Set<string>();

/** 仅撤销本次规划新取得、尚未提交给会话的占名。 */
export function releaseSessionWorkDirectoryClaim(directory: string): void {
  claimedSessionWorkDirectories.delete(path.resolve(directory));
}

interface SessionWorkDirectoryClaimExemption {
  /** 重规划可以保住的那条当前路径（绝对路径） */
  path: string;
  /** 本次搜索开始前，本进程的占用集里已经有它（本会话早前的规划） */
  heldAtStart: boolean;
}

function candidateIsTaken(
  resolved: string,
  reserved: Set<string>,
  exemption: SessionWorkDirectoryClaimExemption | undefined,
): boolean {
  const heldByThisReplan = exemption?.heldAtStart === true && exemption.path === resolved;
  const claimedByOthers = claimedSessionWorkDirectories.has(resolved) && !heldByThisReplan;
  return reserved.has(resolved) || claimedByOthers;
}

async function findFreeSessionWorkDirectory(
  root: string,
  baseName: string,
  reserved: Set<string>,
  exemptPath?: string,
  exhaustedSuffix?: string,
): Promise<string> {
  // 豁免快照必须在第一次 await 之前取：搜索进行中被别的规划器占走的路径不算「自己的」。
  const exemptResolved = exemptPath === undefined ? undefined : path.resolve(exemptPath);
  const exemption: SessionWorkDirectoryClaimExemption | undefined = exemptResolved === undefined
    ? undefined
    : { path: exemptResolved, heldAtStart: claimedSessionWorkDirectories.has(exemptResolved) };
  const names = Array.from({ length: COLLISION_SUFFIX_LIMIT }, (_, index) => (index === 0 ? baseName : `${baseName}-${index + 1}`));
  if (exhaustedSuffix) names.push(`${baseName}-${exhaustedSuffix}`);
  for (const name of names) {
    const candidate = path.join(root, name);
    const resolved = path.resolve(candidate);
    if (candidateIsTaken(resolved, reserved, exemption)) continue;
    if (await existsOnDisk(resolved)) continue;
    // stat 回来之后到占名之间没有 await。两个规划器可以同时看见空盘，
    // 但先恢复的那个同步占名，后恢复的复检会把它当成已占用。
    if (candidateIsTaken(resolved, reserved, exemption)) continue;
    claimedSessionWorkDirectories.add(resolved);
    return candidate;
  }
  throw new Error(`session work directory name exhausted after ${COLLISION_SUFFIX_LIMIT} collisions: ${baseName}`);
}

const WORKSPACE_TITLE_WINDOW_THRESHOLD = 192;
const WORKSPACE_TITLE_HEAD_LENGTH = 64;
const WORKSPACE_TITLE_TAIL_LENGTH = 64;

/**
 * The run binds its working directory before checking tool write authority.
 * Preserve smart naming for recognized deliverable and spreadsheet workflows
 * that may materialize this turn. Other native turns can use the rule title.
 */
export function needsWorkspaceModelTitleForDeliverable(prompt: string): boolean {
  // Keep the edges separate so a pattern cannot match across omitted source text.
  const instructionWindow = prompt.length > WORKSPACE_TITLE_WINDOW_THRESHOLD
    ? [prompt.slice(0, WORKSPACE_TITLE_HEAD_LENGTH), prompt.slice(-WORKSPACE_TITLE_TAIL_LENGTH)]
    : [prompt];
  return instructionWindow.some((instruction) => {
    const { isOfficeFileDeliverable, isExcelTask } = detectTaskFeatures(instruction);
    const savesToFile = /\b(?:save|export)\s+(?:it\s+)?(?:to|as)\b|保存(?:到|至|为)|另存为|导出到/i.test(instruction);
    return isOfficeFileDeliverable || isExcelTask || savesToFile || needsArtifactTaskBrief(instruction);
  });
}

/**
 * 规划（不落盘）无文件夹新会话的按会话产出目录路径
 * `<getDefaultWorkDirectory()>/任务_MMDD_<标题>`（英文 UI `Task_MMDD_<标题>`）。
 *
 * 撞名后缀按「磁盘已有条目 ∪ 其它会话行已记下的路径（reservedPaths）∪ 本进程
 * 已经发出去、尚未落盘的路径」判定。懒开后路径先记进会话行、纯问答会话的目录
 * 永不落盘；回写会话行之前占用列表也还是空的，只看磁盘会让同时进来的两个会话
 * 拿到同一路径（rework r2 / r3）。连根目录都还没建时第一个候选即中。本函数不做
 * 任何写盘动作——纯问答会话因此一个目录都不会建出来（N-DELIVERABLE-WORKDIR-LAZY），
 * 落盘交给 materializeSessionWorkDirectory。
 */
export async function planSessionWorkDirectory(
  options: SessionWorkDirectoryOptions = {},
): Promise<string> {
  const root = getDefaultWorkDirectory(options.env);
  const title = usableSessionTitle(options.sessionTitle);
  const useExistingTitle = title && (!options.userMessage || !isProvisionalAutoTitle(title, options.userMessage));
  const firstTurnTitle = useExistingTitle ? title : await chooseFirstTurnFolderTitle(options);
  const baseName = buildSessionFolderBaseName({
    ...options, sessionTitle: firstTurnTitle, userMessage: undefined,
    // 附件名兜底的门槛按清洗后的正文判：只剩恢复提示的消息等同空消息。
    attachments: stripTelemetryRecoveryNoticeOrResidue(options.userMessage ?? '').trim() ? undefined : options.attachments,
  });
  return findFreeSessionWorkDirectory(
    root, baseName, resolveReservationSet(root, options.reservedPaths), undefined, options.exhaustedSuffix,
  );
}

/**
 * 把规划出的目录真正建出来：recursive mkdir，幂等（已存在不报错、不动内容）。
 * 只创建、绝不删除或改名既有内容。
 */
export async function materializeSessionWorkDirectory(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/**
 * 智能标题就位后的改名收口（N-DELIVERABLE-WORKDIR-LAZY）：首轮规划名用的是首条
 * 消息的第一个分句（智能标题要几十秒后才落库）。目录仍未落盘且标题可用时，按标题
 * 重新规划，由调用方回写会话——盘上零改动。以下任一情况直接返回 undefined（什么都不用做）：
 * 标题不可用；标题只是首条消息的降级截断（前缀/派生/以 `...` 结尾）；路径不是本模块
 * 规划的形状；不在默认工作根之内（含根本身）；目录已落盘；按标题重规划出来的路径没有变化。
 * 重规划同样避开 reservedPaths 和本进程占用集（自己的当前路径除外：只豁免
 * 搜索开始前已经占住的那条，改道路径不走这个豁免）。
 */
export async function maybeReplanSessionWorkDirectory(
  options: ReplanSessionWorkDirectoryOptions,
): Promise<string | undefined> {
  const title = usableSessionTitle(options.sessionTitle);
  const current = options.workingDirectory.trim();
  if (!title || !current) return undefined;
  const currentFolderName = path.basename(current);
  if (!PLANNED_FOLDER_NAME_PATTERN.test(currentFolderName)) return undefined;
  if (isDegradedFallbackTitle(title, {
    userMessage: options.userMessage,
    currentFolderName,
  })) return undefined;
  const root = getDefaultWorkDirectory(options.env);
  if (!isPathWithinRoot(current, root) || path.resolve(current) === path.resolve(root)) return undefined;
  if (await existsOnDisk(current)) return undefined;
  let firstUserMessage: Pick<Message, 'content' | 'attachments'> | undefined;
  try {
    firstUserMessage = await options.loadFirstUserMessage?.();
  } catch (error) {
    logger.warn('Failed to read first message for work directory replan; keeping current directory:', error);
    return undefined;
  }
  const attachmentTitle = !firstUserMessage?.content.trim()
    ? attachmentFolderTitle(firstUserMessage?.attachments)
    : undefined;
  const currentTitle = currentFolderName.replace(PLANNED_FOLDER_NAME_PATTERN, '');
  if (attachmentTitle && (currentTitle === attachmentTitle
    || currentTitle.replace(/-\d+$/, '') === attachmentTitle)) return undefined;
  const currentResolved = path.resolve(current);
  const reservedForReplan = (options.reservedPaths ?? []).filter(
    (candidate) => candidate.trim() && path.resolve(candidate) !== currentResolved,
  );
  const replanned = await findFreeSessionWorkDirectory(
    root,
    buildSessionFolderBaseName({ sessionTitle: title, env: options.env }),
    resolveReservationSet(root, reservedForReplan),
    currentResolved,
  );
  return path.resolve(replanned) === currentResolved ? undefined : replanned;
}

/** 路径是否本模块规划出的按会话产出目录（默认工作根之内、严格小于根、任务_/Task_ 形状）。 */
export function isPlannedSessionWorkDirectory(dir: string, env?: NodeJS.ProcessEnv): boolean {
  const trimmed = dir.trim();
  if (!trimmed) return false;
  const root = getDefaultWorkDirectory(env);
  const resolved = path.resolve(trimmed);
  if (resolved === path.resolve(root) || !isPathWithinRoot(resolved, root)) return false;
  return PLANNED_FOLDER_NAME_PATTERN.test(path.basename(resolved));
}

/**
 * 路径是否就是默认工作根本身（N-FIX-LAZY-WORKDIR-READONLY-SEARCH-ENOENT-FU1）。
 * 默认工作根懒创建，新数据目录首轮落盘前它并不存在；只读搜索工具（Glob/Grep/
 * ListDirectory）把缺失的根与缺失的计划任务目录一样按空目录处理（planned-empty），
 * 不为探查建目录。只认精确的根：缺失的兄弟目录、根下非计划形状的子目录、用户自选
 * 的项目路径都不算，仍报结构化 ENOENT。
 */
export function isDefaultWorkDirectory(dir: string, env?: NodeJS.ProcessEnv): boolean {
  const trimmed = dir.trim();
  if (!trimmed) return false;
  return getDefaultWorkDirectoryPaths(env).includes(path.resolve(trimmed));
}

/**
 * 撞名改道（rework r2）：会话行记下的规划路径同时被其它会话行记下（规划期竞态的
 * 残留——旧判定只看磁盘，纯问答会话的路径永不落盘），且盘上还没有任何内容
 * （目录不存在或为空）时，趁零数据损失改道到同基础名的下一个空闲后缀，由调用方
 * 回写会话。以下任一情况直接返回 undefined：路径不是本模块规划的形状；不在默认
 * 工作根之内；没有其它会话占用；盘上已有内容（可能是本会话早前轮次的产出，改道
 * 会把文件丢在旧目录）；没有可用的空闲名。改道不豁免当前路径：本进程占用集和
 * reservedPaths 里的同名都算占用，空闲名从下一个后缀起。
 */
export async function maybeDivertCollidingSessionWorkDirectory(
  options: DivertSessionWorkDirectoryOptions,
): Promise<string | undefined> {
  const current = options.workingDirectory.trim();
  if (!current || !isPlannedSessionWorkDirectory(current, options.env)) return undefined;
  const root = getDefaultWorkDirectory(options.env);
  const currentFolderName = path.basename(current);
  const reserved = resolveReservationSet(root, options.reservedPaths);
  if (!reserved.has(path.resolve(current))) return undefined;
  if (await directoryHasContent(current)) return undefined;
  const baseName = currentFolderName.replace(/-\d+$/, '');
  const diverted = await findFreeSessionWorkDirectory(root, baseName, reserved);
  return path.resolve(diverted) === path.resolve(current) ? undefined : diverted;
}
