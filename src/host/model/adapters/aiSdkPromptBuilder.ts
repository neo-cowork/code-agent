import type {
  ModelMessage as AiModelMessage,
  SystemModelMessage as AiSystemModelMessage,
} from 'ai';
import { containsThinkTag } from '../../../shared/modelMarkupStrip';
import { ORPHANED_TOOL_CALL_PLACEHOLDER, wrapTransientSystemReminder } from '../providers/shared';
import type { MessageContent, ModelMessage } from '../types';
import { logger } from './aiSdkFetch';
import { safeParse } from './aiSdkStreamAccumulator';

const DESCRIBE_THINK_TAGS = [
  'When discussing model reasoning delimiters, call them the opening thinking tag and closing thinking tag (开放思考标签 and 闭合思考标签).',
  'Use these names in both reasoning and visible prose. Never spell the protocol markup in reasoning or prose.',
  'Answer explanatory questions directly in the user\'s language.',
  'Keep literal bytes in files and tool arguments when the task requires them.',
].join(' ');

export interface AiSdkPromptShape {
  // v7 把顶层 `system` 改名为 `instructions`（`system` 仍在但已 deprecated）。
  // 数组形态受支持 ⇒ 挂在 system 消息上的 providerOptions.anthropic.cacheControl
  // 原样保留，不退化成拼接字符串。
  instructions?: AiSystemModelMessage[];
  messages: AiModelMessage[];
}

export function buildAiSdkPrompt(aiMessages: AiModelMessage[], describeThinkTags = false): AiSdkPromptShape {
  const system: AiSystemModelMessage[] = [];
  const nonSystem: AiModelMessage[] = [];

  for (const message of aiMessages) {
    if (message.role === 'system') {
      system.push(message as AiSystemModelMessage);
    } else {
      nonSystem.push(message);
    }
  }

  if (describeThinkTags && nonSystem.some((message) => {
    if (message.role !== 'user') return false;
    return typeof message.content === 'string'
      ? containsThinkTag(message.content)
      : message.content.some((part) => part.type === 'text' && containsThinkTag(part.text));
  })) {
    system.push({ role: 'system', content: DESCRIBE_THINK_TAGS });
  }

  return {
    ...(system.length > 0 ? { instructions: system } : {}),
    messages: nonSystem,
  };
}

// content 运行时形状不保证（buildInferenceMessages 后可能是 string / 数组 / 对象），
// 全部容错取文本，绝不对非数组调 .filter（曾导致 "r.filter is not a function" 崩子代理）。
function textOf(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  // 递归处理数组（MessageContent[] / OpenAI content parts）
  if (Array.isArray(content)) return content.map(textOf).join('');
  // 对象：用属性访问而非 'in' 操作符（'in' 对意外的字符串原语会抛
  // "Cannot use 'in' operator"，曾崩子代理）。兼容 {text} / {type,text} / {content}。
  if (typeof content === 'object') {
    const o = content as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text;
    if (o.content != null) return textOf(o.content);
    return '';
  }
  return '';
}

// 用户消息：保留文本 + base64 图片（多模态）。content 形状容错。
function userContent(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return textOf(content);
  const parts: unknown[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as MessageContent;
    if (c.type === 'text' && c.text) parts.push({ type: 'text', text: c.text });
    else if (c.type === 'image' && c.source?.data) {
      parts.push({ type: 'image', image: `data:${c.source.media_type};base64,${c.source.data}` });
    }
  }
  return parts.length ? parts : textOf(content);
}

// tool 结果消息的 toolCallId：顶层 m.toolCallId 或结构化 m.toolResults[0].toolCallId
function toolMsgCallId(m: ModelMessage): string {
  if (m.toolCallId) return m.toolCallId;
  const tr = (m as { toolResults?: Array<{ toolCallId?: string }> }).toolResults;
  return tr?.[0]?.toolCallId ?? '';
}

// tool-call 参数运行时可能是 JSON 字符串或对象，统一成对象
function asInput(args: unknown): Record<string, unknown> {
  if (args && typeof args === 'object') return args as Record<string, unknown>;
  if (typeof args === 'string') return safeParse(args);
  return {};
}

// AI SDK 严格要求 assistant(tool-call) 后【紧跟】其 tool-result。主 loop 可能在两者之间
// 注入 system/user/assistant，因此要按 toolCallId 跨历史归位。对于真正缺失结果的 call，保留调用事实并
// 合成明确表达“无可用结果”的占位结果；对缺失 call 的 result 则丢弃。两个方向都逐 ID 留下结构化
// warn，避免适配层自愈掩盖上游历史损坏。
function repairToolMessagePairing(messages: ModelMessage[]): ModelMessage[] {
  const resultIndexesByCallId = new Map<string, number[]>();
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.role !== 'tool') continue;
    const callId = toolMsgCallId(message);
    if (!callId) continue;
    const indexes = resultIndexesByCallId.get(callId) ?? [];
    indexes.push(index);
    resultIndexesByCallId.set(callId, indexes);
  }

  const consumedResultIndexes = new Set<number>();
  const out: ModelMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (consumedResultIndexes.has(i)) continue;
    const msg = messages[i];
    const calls = msg.role === 'assistant' ? (msg.toolCalls ?? []) : [];
    if (calls.length > 0) {
      out.push(msg);
      calls.forEach((call, toolCallIndex) => {
        const resultIndex = resultIndexesByCallId.get(call.id)?.find((index) => (
          index > i && !consumedResultIndexes.has(index)
        ));
        if (resultIndex !== undefined) {
          out.push(messages[resultIndex]);
          consumedResultIndexes.add(resultIndex);
          return;
        }
        logger.warn('[AiSdkAdapter] Synthesizing placeholder result for orphaned tool call', {
          callId: call.id,
          missingSide: 'tool_result',
          messageIndex: i,
          toolCallIndex,
        });
        out.push({
          role: 'tool',
          toolCallId: call.id,
          content: ORPHANED_TOOL_CALL_PLACEHOLDER,
        });
      });
      continue;
    }

    if (msg.role === 'tool') {
      const callId = toolMsgCallId(msg);
      logger.warn('[AiSdkAdapter] Dropping orphaned tool result without matching tool call', {
        callId,
        missingSide: 'tool_call',
        messageIndex: i,
      });
      continue;
    }

    out.push(msg);
  }
  return out;
}

// ── Neo ModelMessage[]（结构化 inferenceMessages）→ AI SDK ModelMessage[] ──
// AI SDK 严格要求 assistant 的每个 tool-call 都配一个 tool-result，否则抛
// "Tool result is missing"。先修复并归位配对，再转换为 SDK 消息。
export function toAiMessages(messages: ModelMessage[]): AiModelMessage[] {
  // 先重排：把夹在 assistant tool-call 与 tool-result 之间的 system/user 移到 tool-result 之后，
  // 否则 AI SDK 的配对校验会在遇到夹层 system 时报 MissingToolResultsError。
  const ordered = repairToolMessagePairing(messages);

  const idToName = new Map<string, string>();
  for (const m of ordered) {
    for (const tc of m.toolCalls ?? []) idToName.set(tc.id, tc.name);
  }

  const out: AiModelMessage[] = [];
  for (const m of ordered) {
    if (m.role === 'system' && m.transient) {
      // 动态尾巴（transient）：不能进 instructions 参数——buildAiSdkPrompt 会把全部 system
      // 消息提升到最前，尾巴每请求变化会把整个历史的 prompt cache 前缀打掉。
      // 转成位于原位（历史末尾）的 user 消息 + <system-reminder> 包裹（Claude Code 模式）。
      out.push({ role: 'user', content: wrapTransientSystemReminder(textOf(m.content)) });
    } else if (m.role === 'system') {
      out.push({ role: 'system', content: textOf(m.content) });
    } else if (m.role === 'tool') {
      const id = toolMsgCallId(m);
      if (!id || !idToName.has(id)) continue;
      out.push({
        role: 'tool',
        content: [{
          type: 'tool-result',
          toolCallId: id,
          toolName: idToName.get(id) ?? 'tool',
          output: { type: 'text', value: textOf(m.content) },
        }],
      } as AiModelMessage);
    } else if (m.role === 'assistant') {
      const txt = textOf(m.content);
      const calls = m.toolCalls ?? [];
      if (calls.length === 0) {
        out.push({ role: 'assistant', content: txt || '' });
      } else {
        const parts: unknown[] = [];
        if (txt) parts.push({ type: 'text', text: txt });
        for (const tc of calls) {
          parts.push({ type: 'tool-call', toolCallId: tc.id, toolName: tc.name, input: asInput(tc.arguments) });
        }
        out.push({ role: 'assistant', content: parts } as AiModelMessage);
      }
    } else {
      out.push({ role: 'user', content: userContent(m.content) } as AiModelMessage);
    }
  }
  return out;
}

// ── GAP-003: Anthropic prompt caching 断点注入 ──
// 旧 claudeProvider 路径默认开启 caching（system + tools 断点），AI SDK 迁移时丢了。
// 这里补回并增强：
//   断点 1：最后一条 system 消息 → 缓存 tools + system 前缀（Anthropic 缓存覆盖断点之前的全部内容）
//   断点 2：倒数第二条非 system 消息 → 对话历史增量缓存（长会话省钱的大头，旧路径也没有）
// 仅 anthropic/claude 需要显式断点（DeepSeek/Kimi 等服务端自动缓存）。
// cache hit 价格是 0.1x，miss 写入是 1.25x——长会话/多轮 agent loop 场景净收益显著为正。
const ANTHROPIC_CACHE_PROVIDERS = new Set(['anthropic', 'claude']);

function withCacheControl(message: AiModelMessage): AiModelMessage {
  return {
    ...message,
    providerOptions: {
      ...(message as { providerOptions?: Record<string, Record<string, unknown>> }).providerOptions,
      anthropic: {
        ...(message as { providerOptions?: Record<string, Record<string, unknown>> }).providerOptions?.anthropic,
        cacheControl: { type: 'ephemeral' },
      },
    },
  } as AiModelMessage;
}

export function applyAnthropicCacheBreakpoints(
  aiMessages: AiModelMessage[],
  provider: string,
): AiModelMessage[] {
  if (!ANTHROPIC_CACHE_PROVIDERS.has(provider) || aiMessages.length === 0) {
    return aiMessages;
  }

  const out = [...aiMessages];

  // 断点 1：最后一条 system 消息（覆盖 tools + system 前缀）
  let lastSystemIdx = -1;
  for (let i = 0; i < out.length; i++) {
    if (out[i].role === 'system') lastSystemIdx = i;
  }
  if (lastSystemIdx >= 0) {
    out[lastSystemIdx] = withCacheControl(out[lastSystemIdx]);
  }

  // 断点 2：倒数第二条非 system 消息（最后一条是本轮新输入，缓存它没有意义）
  const nonSystemIndices: number[] = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i].role !== 'system') nonSystemIndices.push(i);
  }
  if (nonSystemIndices.length >= 2) {
    const idx = nonSystemIndices[nonSystemIndices.length - 2];
    out[idx] = withCacheControl(out[idx]);
  }

  return out;
}
