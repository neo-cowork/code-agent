// ============================================================================
// McpAppFrame — 连接器自带界面（MCP Apps）
// ============================================================================
// 工具结果 metadata.mcpApp 指向服务器的 ui:// 资源时，在工具步骤下渲染一块界面卡：
// 外层 iframe 指向独立源沙箱页（127.0.0.1 随机端口，规范 apps.mdx:474 不同源），
// 沙箱页再建内层 iframe 装连接器 HTML。宿主这一侧先握手：
//   sandbox-proxy-ready → 发 HTML；ui/initialize → 应答；initialized 之后才发 tool-input、tool-result；
//   size-changed → 调高度（有上限）；握手后接收界面请求。
// initialized 之前文字结果照常显示；超时、读不到、任何错误都留在文字结果，不出坏框、不转圈。
// ============================================================================

import React, { useEffect, useRef, useState } from 'react';
import type { ToolCall } from '@shared/contract';
import type { TraceNode } from '@shared/contract/trace';
import type { McpAppResourceView, McpAppToolResultLink } from '@shared/contract/mcpApp';
import {
  MCP_APP_FRAME_INITIAL_HEIGHT_PX,
  MCP_APP_FRAME_MAX_HEIGHT_PX,
  MCP_APPS_PROTOCOL_VERSION,
  MCP_TIMEOUTS,
} from '@shared/constants';
import { IPC_DOMAINS } from '@shared/ipc';
import { ipcService } from '../../../../../services/ipcService';
import { useI18n } from '../../../../../hooks/useI18n';
import { createLogger } from '../../../../../utils/logger';
import { useMcpAppConversation } from '../../McpAppConversation';
import { isRecord, replyToMcpAppRequest } from './mcpAppRequests';
import { traceTerminalToolCall } from '../../../../../utils/toolCallTerminalState';

const logger = createLogger('McpAppFrame');

const HOST_INFO = { name: 'agent-neo', version: (import.meta.env.VITE_APP_VERSION as string | undefined) ?? 'dev' };

type Phase = 'loading' | 'ready' | 'failed';
type JsonRpcId = string | number;

/** 工具结果带界面链接才返回；只认成功结果（失败步骤走原有错误展示） */
export function readMcpAppLink(toolCall: ToolCall): McpAppToolResultLink | null {
  if (!toolCall.result?.success) return null;
  const link = toolCall.result.metadata?.mcpApp;
  if (!isRecord(link) || typeof link.serverName !== 'string' || typeof link.resourceUri !== 'string') return null;
  return { serverName: link.serverName, resourceUri: link.resourceUri };
}

function currentTheme(): 'light' | 'dark' {
  return (document.documentElement.getAttribute('data-theme') ?? '').includes('light') ? 'light' : 'dark';
}

function clampHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.ceil(value), MCP_APP_FRAME_MAX_HEIGHT_PX);
}

interface Props {
  toolCall: ToolCall;
  link: McpAppToolResultLink;
  /** 握手完成（界面接管文字结果的位置）时 true；失败/卸载时 false。组级渲染（没有文字结果可接替）不传 */
  onReadyChange?: (ready: boolean) => void;
}

export function McpAppFrame(props: Props) {
  return <McpAppResourceFrame key={JSON.stringify([props.link.serverName, props.link.resourceUri])} {...props} />;
}

function McpAppResourceFrame({ toolCall, link, onReadyChange }: Props) {
  const { t, language } = useI18n();
  const conversation = useMcpAppConversation();
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const [view, setView] = useState<McpAppResourceView | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [height, setHeight] = useState(MCP_APP_FRAME_INITIAL_HEIGHT_PX);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const toolCallRef = useRef(toolCall);
  toolCallRef.current = toolCall;
  const onReadyChangeRef = useRef(onReadyChange);
  onReadyChangeRef.current = onReadyChange;
  const languageRef = useRef(language);
  languageRef.current = language;
  const frameTitleRef = useRef(t.mcpAppView.frameTitle);
  frameTitleRef.current = t.mcpAppView.frameTitle;

  // 握手总时限（含读资源）：挂载起算，到点还没 initialized 就退回文字结果
  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = setTimeout(() => {
      logger.warn('Connector view stays on the text result', { reason: 'handshake-timeout', serverName: link.serverName, resourceUri: link.resourceUri });
      setPhase('failed');
    }, MCP_TIMEOUTS.APP_HANDSHAKE);
    return () => clearTimeout(timer);
  }, [phase, link.serverName, link.resourceUri]);

  // 读界面资源：失败带稳定错误码（McpAppResourceErrorCode），只记日志，界面不出任何报错
  useEffect(() => {
    let cancelled = false;
    const fail = (reason: string) => {
      if (cancelled) return;
      logger.warn('Connector view stays on the text result', { reason, serverName: link.serverName, resourceUri: link.resourceUri });
      setPhase((current) => (current === 'ready' ? current : 'failed'));
    };
    ipcService.invokeDomain<McpAppResourceView>(IPC_DOMAINS.MCP, 'readAppResource', {
      serverName: link.serverName,
      resourceUri: link.resourceUri,
    }).then((resource) => {
      if (cancelled) return;
      if (typeof resource?.html !== 'string' || typeof resource.sandboxUrl !== 'string') {
        fail('invalid-resource');
        return;
      }
      setView(resource);
    }, (error: unknown) => {
      fail(isRecord(error) && typeof error.code === 'string' ? error.code : 'read-failed');
    });
    return () => {
      cancelled = true;
    };
  }, [link.serverName, link.resourceUri]);

  useEffect(() => {
    if (phase === 'ready') onReadyChangeRef.current?.(true);
    if (phase === 'failed') onReadyChangeRef.current?.(false);
  }, [phase]);
  useEffect(() => () => onReadyChangeRef.current?.(false), []);

  // 握手：只认外层 iframe 自己的窗口、且来自沙箱源的消息
  useEffect(() => {
    if (!view) return;
    let sandboxOrigin: string;
    try {
      sandboxOrigin = new URL(view.sandboxUrl).origin;
    } catch {
      setPhase('failed');
      return;
    }
    let resourceSent = false;
    let initializeAnswered = false;
    let initialized = false;
    let active = true;
    const inflightCalls = new Map<JsonRpcId, AbortController>();
    const post = (message: Record<string, unknown>) => {
      if (active) iframeRef.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, sandboxOrigin);
    };
    const abortInflightCall = (requestId: unknown) => {
      if (typeof requestId !== 'string' && typeof requestId !== 'number') return;
      const direct = inflightCalls.get(requestId);
      if (direct) {
        direct.abort();
        return;
      }
      for (const [id, controller] of inflightCalls) {
        if (String(id) === String(requestId)) {
          controller.abort();
          return;
        }
      }
    };
    const reply = (id: JsonRpcId, method: string, params: unknown) => {
      if (method !== 'ui/initialize') {
        const tracked = method === 'tools/call';
        const controller = tracked ? new AbortController() : undefined;
        const callId = tracked ? crypto.randomUUID() : undefined;
        if (controller) inflightCalls.set(id, controller);
        void replyToMcpAppRequest(method, params, link.serverName, conversationRef.current, initialized, {
          callId,
          signal: controller?.signal,
        }).then((response) => {
          if (controller?.signal.aborted) return;
          post({ id, ...response });
        }).finally(() => {
          if (controller) inflightCalls.delete(id);
        });
        return;
      }
      initializeAnswered = true;
      post({
        id,
        result: {
          protocolVersion: MCP_APPS_PROTOCOL_VERSION,
          hostInfo: HOST_INFO,
          hostCapabilities: { openLinks: {}, serverTools: {} },
          hostContext: {
            theme: currentTheme(),
            displayMode: 'inline',
            availableDisplayModes: ['inline'],
            containerDimensions: { maxHeight: MCP_APP_FRAME_MAX_HEIGHT_PX },
            locale: languageRef.current === 'zh' ? 'zh-CN' : 'en-US',
            platform: 'desktop',
          },
        },
      });
    };
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow || event.origin !== sandboxOrigin) return;
      const message: unknown = event.data;
      if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return;
      const { method, id } = message;
      if (method === 'notifications/cancelled') {
        abortInflightCall(isRecord(message.params) ? message.params.requestId : undefined);
        return;
      }
      if (typeof id === 'string' || typeof id === 'number') {
        reply(id, method, message.params);
        return;
      }
      if (method === 'ui/notifications/sandbox-proxy-ready') {
        if (resourceSent) return;
        resourceSent = true;
        // title 给沙箱页里的内层 iframe 用（读屏要能叫出内层框的名字）
        post({ method: 'ui/notifications/sandbox-resource-ready', params: { html: view.html, title: frameTitleRef.current } });
        return;
      }
      if (method === 'ui/notifications/initialized') {
        if (!initializeAnswered || initialized) return;
        initialized = true;
        const call = toolCallRef.current;
        const structuredContent = call.result?.metadata?.mcpStructuredContent;
        post({ method: 'ui/notifications/tool-input', params: { arguments: call.arguments ?? {} } });
        post({
          method: 'ui/notifications/tool-result',
          params: {
            content: [{ type: 'text', text: call.result?.output ?? '' }],
            ...(structuredContent !== undefined ? { structuredContent } : {}),
            isError: call.result?.success !== true,
          },
        });
        setPhase((current) => (current === 'failed' ? current : 'ready'));
        return;
      }
      if (method === 'ui/notifications/size-changed') {
        const next = clampHeight(isRecord(message.params) ? message.params.height : undefined);
        if (next !== null) setHeight(next);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      active = false;
      for (const controller of inflightCalls.values()) controller.abort();
      inflightCalls.clear();
      window.removeEventListener('message', onMessage);
    };
  }, [link.serverName, view]);

  if (phase === 'failed' || !view) return null;
  const ready = phase === 'ready';
  return (
    <div
      className={ready ? 'mt-1 overflow-hidden rounded-md border border-zinc-700/60' : 'h-0 overflow-hidden'}
      data-testid="mcp-app-frame"
      data-state={phase}
    >
      <iframe
        ref={iframeRef}
        src={view.sandboxUrl}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="origin"
        title={t.mcpAppView.frameTitle}
        aria-hidden={ready ? undefined : true}
        tabIndex={ready ? 0 : -1}
        className="block w-full border-0"
        style={{ height: ready ? height : 0 }}
      />
    </div>
  );
}

/**
 * 整轮折叠（「用时」收起，步骤组跟着藏起来）时，连接器界面卡锚在最终答案之后——
 * 与产物卡同一处，不随步骤一起看不见。展开态由 ToolStepGroup / ToolCallDisplay 渲染。
 */
export function FoldedTurnMcpAppFrames({ nodes }: { nodes: TraceNode[] }) {
  return (
    <>
      {nodes.map((node) => {
        if (node.type !== 'tool_call' || !node.toolCall) return null;
        const toolCall = traceTerminalToolCall(node.toolCall);
        const link = readMcpAppLink(toolCall);
        return link ? (
          <div key={`mcp-app-${toolCall.id}`} className="my-1">
            <McpAppFrame toolCall={toolCall} link={link} />
          </div>
        ) : null;
      })}
    </>
  );
}
