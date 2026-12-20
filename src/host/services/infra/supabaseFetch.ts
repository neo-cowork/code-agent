// ============================================================================
// Supabase fetch — proxy-aware fetch; lock-holding GoTrue requests are bounded
// ============================================================================

import { HttpsProxyAgent } from 'https-proxy-agent';
import https from 'https';
import http from 'http';
import { createLogger } from './logger';
import { isNeoProduction } from '../../../shared/constants/network';
import { AUTH_TIMEOUTS } from '../../../shared/constants';

const logger = createLogger('SupabaseFetch');

/**
 * 创建带代理支持的 fetch —— Electron main 进程的 Node.js fetch 不走系统代理，
 * 在 Clash TUN 等场景下会导致 TLS 握手失败（fake-ip DNS + 直连 = ECONNRESET）。
 * 使用 https-proxy-agent（项目已有依赖）通过 http.request 代理所有请求。
 */
function createProxyFetch(): typeof globalThis.fetch | undefined {
  const proxyUrl = process.env.HTTP_PROXY || process.env.HTTPS_PROXY;
  if (!proxyUrl || process.env.NO_PROXY === 'true' || process.env.DISABLE_PROXY === 'true') {
    logger.info('Proxy fetch disabled (no proxy env var)');
    return undefined;
  }
  try {
    const agent = new HttpsProxyAgent(proxyUrl);
    logger.info('Proxy fetch enabled', { proxyUrl });

    return ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      const method = init?.method || 'GET';
      const headers = init?.headers
        ? (init.headers instanceof Headers
          ? Object.fromEntries(init.headers.entries())
          : init.headers as Record<string, string>)
        : {};
      const body = init?.body;

      return new Promise<Response>((resolve, reject) => {
        // URL 用 try-catch 兜底，畸形 url 走 reject 而非 throw
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(url);
        } catch (e) {
          return reject(new TypeError(`Invalid URL: ${url}`, { cause: e }));
        }
        const signal = init?.signal;
        if (signal?.aborted) return reject(signal.reason);
        const mod = parsedUrl.protocol === 'https:' ? https : http;
        const req = mod.request(url, { method, headers, agent: agent as never }, (res) => {
          const chunks: Buffer[] = [];
          // 中止时 res 也会 emit 'error'，不接住就是未捕获异常
          res.on('error', reject);
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const status = res.statusCode || 200;
            // Null-body status codes (204, 304) must not have a body per spec
            const nullBodyStatuses = [101, 204, 205, 304];
            const responseBody = nullBodyStatuses.includes(status) ? null : buf;
            resolve(new Response(responseBody, {
              status,
              statusText: res.statusMessage || '',
              headers: new Headers(res.headers as Record<string, string>),
            }));
          });
        });
        req.on('error', (err) => {
          logger.error('Proxy fetch error', { url, error: err.message });
          reject(err);
        });
        // http.request 的 signal 选项在代理隧道建好之前不生效，这里自己接：销毁请求并立即 reject
        const onAbort = () => {
          req.destroy();
          reject(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => signal?.removeEventListener('abort', onAbort));
        if (body) {
          if (typeof body === 'string') req.write(body);
          else if (body instanceof ArrayBuffer) req.write(Buffer.from(body));
          else req.write(String(body));
        }
        req.end();
      });
    }) as typeof globalThis.fetch;
  } catch (err) {
    logger.error('Failed to create proxy fetch', { error: (err as Error).message });
    return undefined;
  }
}

/** GoTrue 端点的绝对地址（与 supabase-js 的 authUrl 同一拼法）。 */
export function supabaseAuthUrl(supabaseUrl: string, path = ''): string {
  return new URL(`auth/v1/${path}`, supabaseUrl.endsWith('/') ? supabaseUrl : `${supabaseUrl}/`).href;
}

/**
 * 只给会占住 auth-js 会话锁的后台请求（refresh_token 刷新、取用户）和健康探测设上限，返回该用的上限（ms）：
 * 一个被挂住的刷新会让之后所有 getSession()（包括「重试」触发的重校验）都排到 undici 默认的 300 s。
 * 用户主动的登录/注册/找回密码等返回 null（不设上限）——GoTrue 在 /signup、/recover 里同步发信，
 * 经代理访问时超过几秒是正常的，截断会让界面报失败而服务端其实已经建号/发信。
 */
function authRequestTimeoutMs(url: string, method: string, authPrefix: string): number | null {
  if (!url.startsWith(authPrefix)) return null;
  const [path, query = ''] = url.slice(authPrefix.length).split('?');
  if (method === 'GET' && path === 'health') return AUTH_TIMEOUTS.AUTH_BACKEND_PROBE_MS;
  if (method === 'GET' && path === 'user') return AUTH_TIMEOUTS.SUPABASE_AUTH_REFRESH_MS;
  if (method === 'POST' && path === 'token' && new URLSearchParams(query).get('grant_type') === 'refresh_token') {
    return AUTH_TIMEOUTS.SUPABASE_AUTH_REFRESH_MS;
  }
  return null;
}

/**
 * 给上面那类 GoTrue 请求加上限。超时按网络错误处理：auth-js 视为可重试、保留会话并释放锁，
 * 下一次 getSession() 会发新的刷新。REST 请求在锁外发出，且同步批量写入可能很慢，不套这个上限。
 */
function withAuthRequestTimeout(baseFetch: typeof globalThis.fetch, supabaseUrl: string): typeof globalThis.fetch {
  const authPrefix = supabaseAuthUrl(supabaseUrl);
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const timeoutMs = authRequestTimeoutMs(url, (init?.method ?? 'GET').toUpperCase(), authPrefix);
    if (timeoutMs === null) return baseFetch(input, init);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return baseFetch(input, { ...init, signal }).catch((error: unknown) => {
      if (timeout.aborted) logger.warn('Supabase auth request timed out', { path: new URL(url).pathname, timeoutMs });
      throw error;
    });
  }) as typeof globalThis.fetch;
}

/** supabase-js 的 global.fetch：有代理走代理，会占锁的 GoTrue 后台请求加上限。 */
export function createSupabaseFetch(supabaseUrl: string): typeof globalThis.fetch {
  const baseFetch = createProxyFetch() ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input,
    isNeoProduction() ? init : { ...init, redirect: 'error' }));
  return withAuthRequestTimeout(baseFetch, supabaseUrl);
}
