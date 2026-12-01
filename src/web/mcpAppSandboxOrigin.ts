// ============================================================================
// MCP Apps 独立源沙箱（N-CONNECTOR-APP-CARDS-VIEW）
// ============================================================================
// 规范 apps.mdx:474「The Host and the Sandbox MUST have different origins」：Neo 窗口的源是
// webServer 端口，这里另起一个只监听 127.0.0.1、随机端口的监听器，只提供一个沙箱页，其余 404。
// 页面不带本机 token；CSP 走响应头（界面改不了），只由服务器声明的 ui.csp 域拼出，
// 没声明就用规范缺省（:276-283）。沙箱页做法照参考宿主 examples/basic-host/src/sandbox.ts：
// 校验父窗口来源、建内层 iframe（allow-scripts，连接器之间保持隔离）、转发消息（ui/notifications/sandbox-* 除外）。
//
// CSP 不放进 URL：界面与沙箱同源，能把自己导航到带宽松 CSP 参数的沙箱地址再注入脚本。
// 所以地址里只带一个键，键对应的 CSP 只能由 host 读到的服务器声明登记进来；不认识的键一律给规范缺省。
// ============================================================================

import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_APP_SANDBOX_PATH } from '../shared/constants';
import type { McpAppResourceCsp } from '../shared/contract/mcpApp';
import { setMcpAppSandboxOrigin } from '../host/mcp/mcpAppResource';
import { createLogger } from '../host/services/infra/logger';

const logger = createLogger('McpAppSandboxOrigin');

const SANDBOX_HOST = '127.0.0.1';
/** 登记的 CSP 种类上限（每种 = 一份服务器声明）；超了丢最早的，丢掉的键回落到规范缺省（只会更严） */
const MAX_REGISTERED_POLICIES = 256;

function sourceList(base: string[], declared: string[] | undefined, fallback: string): string {
  const sources = [...base, ...(declared ?? [])];
  return sources.length > 0 ? sources.join(' ') : fallback;
}

/** 规范缺省（:276-283）+ 沙箱页必须的 frame-src/base-uri/object-src（:486-490）；声明的域只追加到对应指令 */
function buildSandboxCsp(csp: McpAppResourceCsp | undefined): string {
  const resources = csp?.resourceDomains ?? [];
  return [
    "default-src 'none'",
    `script-src ${sourceList(["'self'", "'unsafe-inline'"], resources, '')}`,
    `style-src ${sourceList(["'self'", "'unsafe-inline'"], resources, '')}`,
    `img-src ${sourceList(["'self'", 'data:'], resources, '')}`,
    `media-src ${sourceList(["'self'", 'data:'], resources, '')}`,
    ...(resources.length > 0 ? [`font-src ${sourceList(["'self'", 'data:'], resources, '')}`] : []),
    `connect-src ${sourceList([], csp?.connectDomains, "'none'")}`,
    `frame-src ${sourceList([], csp?.frameDomains, "'none'")}`,
    `base-uri ${sourceList([], csp?.baseUriDomains, "'self'")}`,
    "object-src 'none'",
  ].join('; ');
}

const DEFAULT_POLICY = buildSandboxCsp(undefined);

// A MessagePort belongs to the original document. A WindowProxy survives
// navigation, so a wildcard reply to it can deliver app data to a successor.
const APP_PORT_BOOTSTRAP = `(function (relayOrigin, nonce) {
  var channel = new MessageChannel();
  var relayWindow = window.parent;
  var send = channel.port1.postMessage.bind(channel.port1);
  var close = channel.port1.close.bind(channel.port1);
  channel.port1.onmessage = function (event) {
    var packet = event.data;
    if ('toApp' in packet) {
      window.dispatchEvent(new MessageEvent('message', {
        data: packet.toApp, origin: relayOrigin, source: relayWindow
      }));
    } else if ('verifyAppMessage' in packet) {
      // Echo only while this document owns the channel. The proxy then knows
      // the native window message was received while the view was still live.
      send({ fromApp: packet.verifyAppMessage });
    }
  };
  window.addEventListener('pagehide', close, { once: true });
  relayWindow.postMessage({
    method: 'ui/notifications/sandbox-app-port-ready', nonce: nonce
  }, relayOrigin, [channel.port2]);
})`;

// 沙箱页：纯静态，没有任何本机凭据。逻辑对齐 basic-host/src/sandbox.ts:22-120。
const SANDBOX_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body><script>
(function () {
  'use strict';
  var SANDBOX_PREFIX = 'ui/notifications/sandbox-';
  var RESOURCE_READY = 'ui/notifications/sandbox-resource-ready';
  var LOOPBACK_ORIGIN = /^http:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?$/;
  if (window.self === window.top) return;
  var parentOrigin = '';
  try { parentOrigin = document.referrer ? new URL(document.referrer).origin : ''; } catch (e) { parentOrigin = ''; }
  var ownOrigin = window.location.origin;
  // Only serve the local Neo window; refuse when framed by itself (same origin) or by any other site.
  if (!LOOPBACK_ORIGIN.test(parentOrigin) || parentOrigin === ownOrigin) return;
  // Self-test: if the top document is reachable, isolation is broken, so never load the view.
  try { void window.top.document; return; } catch (e) { /* SecurityError expected */ }
  var inner = document.createElement('iframe');
  // The app must not script the relay or a sibling connector sharing this sandbox origin.
  inner.setAttribute('sandbox', 'allow-scripts');
  document.body.appendChild(inner);
  var loaded = false;
  var appNonce = '';
  var appPort;
  function isSandboxMethod(data) {
    return !!data && typeof data.method === 'string' && data.method.indexOf(SANDBOX_PREFIX) === 0;
  }
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (event.source === window.parent) {
      if (event.origin !== parentOrigin) return;
      if (isSandboxMethod(data)) {
        if (data.method === RESOURCE_READY && !loaded && data.params && typeof data.params.html === 'string') {
          loaded = true;
          // Localized frame title from the host, so screen readers can name the nested view.
          if (typeof data.params.title === 'string') inner.setAttribute('title', data.params.title);
          appNonce = window.crypto.randomUUID();
          var html = data.params.html;
          var doctype = /^\\s*(?:<!--[\\s\\S]*?-->\\s*)*<!doctype\\s+[^>]*>/i.exec(html);
          var offset = doctype ? doctype[0].length : 0;
          var bootstrap = '<scr' + 'ipt>' + ${JSON.stringify(APP_PORT_BOOTSTRAP)}
            + '(' + JSON.stringify(ownOrigin) + ',' + JSON.stringify(appNonce) + ');</' + 'script>';
          inner.srcdoc = html.slice(0, offset) + bootstrap + html.slice(offset);
        }
        return;
      }
      if (appPort) appPort.postMessage({ toApp: data });
      return;
    }
    if (event.source === inner.contentWindow) {
      if (!loaded || event.origin !== 'null') return;
      if (!appPort && data && data.method === SANDBOX_PREFIX + 'app-port-ready'
        && data.nonce === appNonce && event.ports.length === 1) {
        appPort = event.ports[0];
        appPort.onmessage = function (reply) {
          var appMessage = reply.data && reply.data.fromApp;
          if (appMessage && !isSandboxMethod(appMessage)) window.parent.postMessage(appMessage, parentOrigin);
        };
      } else if (appPort && !isSandboxMethod(data)) {
        appPort.postMessage({ verifyAppMessage: data });
      }
    }
  });
  window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} }, parentOrigin);
})();
</script></body></html>
`;

interface McpAppSandboxHandle {
  origin: string;
  close(): Promise<void>;
}

/**
 * 起沙箱监听器并登记给 host（readAppResource 据此发沙箱页地址）。
 * 起不来只记 warn：界面退回文字结果，不挡 webServer 启动。
 */
export async function startMcpAppSandboxOrigin(): Promise<McpAppSandboxHandle | null> {
  const policies = new Map<string, string>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${SANDBOX_HOST}`);
    if ((req.method !== 'GET' && req.method !== 'HEAD') || url.pathname !== MCP_APP_SANDBOX_PATH) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }
    const key = url.searchParams.get('csp');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': (key && policies.get(key)) || DEFAULT_POLICY,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : SANDBOX_PAGE);
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, SANDBOX_HOST, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    logger.warn('MCP app sandbox origin failed to start; connector views fall back to text', error);
    return null;
  }
  server.unref();
  const { port } = server.address() as AddressInfo;
  const origin = `http://${SANDBOX_HOST}:${port}`;
  const pageUrl = `${origin}${MCP_APP_SANDBOX_PATH}`;

  setMcpAppSandboxOrigin({
    urlFor(csp) {
      if (!csp) return pageUrl;
      const policy = buildSandboxCsp(csp);
      const key = createHash('sha256').update(policy).digest('hex').slice(0, 32);
      if (!policies.has(key)) {
        if (policies.size >= MAX_REGISTERED_POLICIES) {
          const oldest = policies.keys().next().value;
          if (oldest !== undefined) policies.delete(oldest);
        }
        policies.set(key, policy);
        logger.info('MCP app sandbox CSP registered', { key, policy });
      }
      return `${pageUrl}?csp=${key}`;
    },
  });
  logger.info(`MCP app sandbox origin listening on ${origin}`);
  return {
    origin,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
