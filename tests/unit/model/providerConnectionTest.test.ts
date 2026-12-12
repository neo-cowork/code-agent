import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  handleTestConnection,
  mapProviderHttpError,
  resolveConnectionTestModel,
} from '../../../src/host/model/providerConnectionTest';

let mockUiLanguage: 'zh' | 'en' = 'zh';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn(() => ''),
    getSettings: () => ({ ui: { language: mockUiLanguage } }),
  }),
}));

const CJK_RE = /[\u4e00-\u9fff]/;

describe('providerConnectionTest', () => {
  afterEach(() => {
    mockUiLanguage = 'zh';
    vi.unstubAllGlobals();
  });

  it('uses the current Claude provider default when no model is supplied', () => {
    expect(resolveConnectionTestModel('claude')).toBe('claude-opus-4-7');
  });

  it('uses the supplied Claude model for connection tests', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response('', { status: 200 });
    }));

    const result = await handleTestConnection({
      provider: 'claude',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-6',
    });

    expect(result.success).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(String(requests[0]?.init.body))).toMatchObject({
      model: 'claude-sonnet-4-6',
      max_tokens: 1,
    });
  });

  it('keeps the user-supplied model verbatim instead of applying MODEL_MIGRATIONS', () => {
    // 撞名 M-4：中转上游确实提供 deepseek-coder，测试必须打用户填的这个 id
    expect(resolveConnectionTestModel('custom-tokenrhythm', undefined, 'deepseek-coder')).toBe('deepseek-coder');
    expect(resolveConnectionTestModel('deepseek', undefined, 'deepseek-coder')).toBe('deepseek-coder');
  });

  it('sends the user-supplied model verbatim on a claude-protocol relay connection test', async () => {
    // model 只在 claude 协议分支进请求体（openai 路是 GET /models 不带 model）；
    // 用户填的退役期型号（迁移表键）必须原样出网，不能被改写成新型号
    const requests: Array<{ init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      requests.push({ init });
      return new Response('', { status: 200 });
    }));

    const result = await handleTestConnection({
      provider: 'custom-tokenrhythm',
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example/v1',
      protocol: 'claude',
      model: 'claude-sonnet-4-20250514',
    });

    expect(result.success).toBe(true);
    expect(JSON.parse(String(requests[0]?.init.body))).toMatchObject({
      model: 'claude-sonnet-4-20250514',
    });
  });

  it('does not fall back to the legacy Claude 3 Haiku test model', async () => {
    const requests: Array<{ init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      requests.push({ init });
      return new Response('', { status: 200 });
    }));

    const result = await handleTestConnection({
      provider: 'claude',
      apiKey: 'sk-ant-test',
    });

    expect(result.success).toBe(true);
    expect(JSON.parse(String(requests[0]?.init.body))).toMatchObject({
      model: 'claude-opus-4-7',
    });
    expect(String(requests[0]?.init.body)).not.toContain('claude-3-haiku-20240307');
  });

  describe('localized error messages and suggestions', () => {
    const httpCases: Array<{
      status: number;
      body: string;
      code: string;
      zhMessage: string;
      zhSuggestion: string;
      enMessageContains: string;
    }> = [
      {
        status: 401,
        body: 'Unauthorized',
        code: 'AUTH_FAILED',
        zhMessage: '认证失败 (401)',
        zhSuggestion: '请检查 API Key 是否正确，注意前后不要有空格',
        enMessageContains: 'Authentication failed (401)',
      },
      {
        status: 403,
        body: 'Forbidden',
        code: 'FORBIDDEN',
        zhMessage: '权限不足 (403)',
        zhSuggestion: '账户可能已欠费或 API Key 权限不足，请登录对应平台检查',
        enMessageContains: 'Access denied (403)',
      },
      {
        status: 429,
        body: 'Too Many Requests',
        code: 'RATE_LIMITED',
        zhMessage: '请求频率超限 (429)',
        zhSuggestion: '请稍后重试，或检查账户配额',
        enMessageContains: 'Rate limit exceeded (429)',
      },
      {
        status: 500,
        body: 'Internal\nServer\tError',
        code: 'API_ERROR',
        zhMessage: 'API 错误 (500): Internal\nServer\tError',
        zhSuggestion: '请检查 API 端点和 Key 配置',
        enMessageContains: 'API error (500): Internal Server Error',
      },
    ];

    it.each(httpCases)('localizes HTTP $status ($code) via mapProviderHttpError and handleTestConnection for zh and en', async ({
      status,
      body,
      code,
      zhMessage,
      zhSuggestion,
      enMessageContains,
    }) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));

      mockUiLanguage = 'zh';
      const directZh = mapProviderHttpError(status, body);
      const resZh = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(directZh).toEqual({ code, message: zhMessage, suggestion: zhSuggestion });
      expect(resZh.success).toBe(false);
      expect(resZh.error).toEqual({ code, message: zhMessage, suggestion: zhSuggestion });

      mockUiLanguage = 'en';
      const directEn = mapProviderHttpError(status, body);
      const resEn = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(directEn?.code).toBe(code);
      expect(directEn?.message).toContain(enMessageContains);
      expect(CJK_RE.test(directEn?.message ?? '')).toBe(false);
      expect(CJK_RE.test(directEn?.suggestion ?? '')).toBe(false);
      expect(resEn.success).toBe(false);
      expect(resEn.error).toEqual(directEn);
    });

    it('omits trailing colon for empty API_ERROR body in en UI', () => {
      mockUiLanguage = 'en';
      const err = mapProviderHttpError(502, '   \n\t  ');
      expect(err?.code).toBe('API_ERROR');
      expect(err?.message).toBe('API error (502)');
      expect(CJK_RE.test(err?.message ?? '')).toBe(false);
      expect(CJK_RE.test(err?.suggestion ?? '')).toBe(false);
    });

    it.each([
      { label: 'plain Chinese body', body: '服务暂不可用' },
      { label: 'JSON Chinese body', body: '{"error":{"message":"服务暂不可用","type":"server_error"}}' },
    ])('omits CJK upstream HTTP 500 body ($label) in en UI while keeping it in zh UI', async ({ body }) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 500 })));

      mockUiLanguage = 'zh';
      const directZh = mapProviderHttpError(500, body);
      const resZh = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(directZh).toEqual({
        code: 'API_ERROR',
        message: `API 错误 (500): ${body}`,
        suggestion: '请检查 API 端点和 Key 配置',
      });
      expect(resZh.success).toBe(false);
      expect(resZh.error).toEqual(directZh);

      mockUiLanguage = 'en';
      const directEn = mapProviderHttpError(500, body);
      const resEn = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(directEn).toEqual({
        code: 'API_ERROR',
        message: 'API error (500)',
        suggestion: 'Check your API endpoint and API key settings',
      });
      expect(CJK_RE.test(directEn?.message ?? '')).toBe(false);
      expect(CJK_RE.test(directEn?.suggestion ?? '')).toBe(false);
      expect(resEn.success).toBe(false);
      expect(resEn.error).toEqual(directEn);
    });

    it('omits CJK raw detail for UNSUPPORTED_PROVIDER, NETWORK_ERROR, and UNKNOWN_ERROR in en UI', async () => {
      mockUiLanguage = 'en';

      const unsupported = await handleTestConnection({
        provider: '自定义厂商',
        apiKey: 'sk-test',
      });
      expect(unsupported.success).toBe(false);
      expect(unsupported.error).toEqual({
        code: 'UNSUPPORTED_PROVIDER',
        message: 'Unsupported provider for connection test',
        suggestion: 'Check that the provider name is correct',
      });
      expect(CJK_RE.test(unsupported.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(unsupported.error?.suggestion ?? '')).toBe(false);

      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new Error('fetch failed: 代理服务器拒绝连接');
      }));
      const network = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(network.success).toBe(false);
      expect(network.error).toEqual({
        code: 'NETWORK_ERROR',
        message: 'Network error',
        suggestion: 'Check your network and proxy settings, or verify the API endpoint URL',
      });
      expect(CJK_RE.test(network.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(network.error?.suggestion ?? '')).toBe(false);

      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new Error('上游证书校验失败');
      }));
      const unknown = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(unknown.success).toBe(false);
      expect(unknown.error).toEqual({
        code: 'UNKNOWN_ERROR',
        message: 'Connection failed',
        suggestion: 'Check your network and settings, then try again',
      });
      expect(CJK_RE.test(unknown.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(unknown.error?.suggestion ?? '')).toBe(false);
    });

    it('localizes UNSUPPORTED_PROVIDER for zh and en', async () => {
      mockUiLanguage = 'zh';
      const resZh = await handleTestConnection({
        provider: 'nonexistent-provider',
        apiKey: 'sk-test',
      });
      expect(resZh.success).toBe(false);
      expect(resZh.error).toEqual({
        code: 'UNSUPPORTED_PROVIDER',
        message: '不支持测试的 Provider: nonexistent-provider',
        suggestion: '请确认 Provider 名称正确',
      });

      mockUiLanguage = 'en';
      const resEn = await handleTestConnection({
        provider: 'nonexistent-provider',
        apiKey: 'sk-test',
      });
      expect(resEn.success).toBe(false);
      expect(resEn.error?.code).toBe('UNSUPPORTED_PROVIDER');
      expect(resEn.error?.message).toContain('nonexistent-provider');
      expect(CJK_RE.test(resEn.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(resEn.error?.suggestion ?? '')).toBe(false);
    });

    it('localizes TIMEOUT (AbortError) for zh and en', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new DOMException('The operation was aborted', 'AbortError');
      }));

      mockUiLanguage = 'zh';
      const resZh = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resZh.success).toBe(false);
      expect(resZh.error?.code).toBe('TIMEOUT');
      expect(resZh.error?.message).toMatch(/^连接超时 \(\d+s\)$/);
      expect(resZh.error?.suggestion).toBe('请检查网络连接，国际 API 可能需要代理');

      mockUiLanguage = 'en';
      const resEn = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resEn.success).toBe(false);
      expect(resEn.error?.code).toBe('TIMEOUT');
      expect(resEn.error?.message).toMatch(/^Connection timed out \(\d+s\)$/);
      expect(CJK_RE.test(resEn.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(resEn.error?.suggestion ?? '')).toBe(false);
    });

    it('localizes NETWORK_ERROR for zh and en', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new Error('fetch failed: ECONNREFUSED 127.0.0.1:9');
      }));

      mockUiLanguage = 'zh';
      const resZh = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resZh.success).toBe(false);
      expect(resZh.error).toEqual({
        code: 'NETWORK_ERROR',
        message: '网络错误: fetch failed: ECONNREFUSED 127.0.0.1:9',
        suggestion: '请检查网络连接和代理设置，或确认 API 端点地址正确',
      });

      mockUiLanguage = 'en';
      const resEn = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resEn.success).toBe(false);
      expect(resEn.error?.code).toBe('NETWORK_ERROR');
      expect(resEn.error?.message).toBe('Network error: fetch failed: ECONNREFUSED 127.0.0.1:9');
      expect(CJK_RE.test(resEn.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(resEn.error?.suggestion ?? '')).toBe(false);
    });

    it('localizes UNKNOWN_ERROR for zh and en', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => {
        throw new Error('TLS handshake reset');
      }));

      mockUiLanguage = 'zh';
      const resZh = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resZh.success).toBe(false);
      expect(resZh.error).toEqual({
        code: 'UNKNOWN_ERROR',
        message: '连接失败: TLS handshake reset',
        suggestion: '请检查网络和配置后重试',
      });

      mockUiLanguage = 'en';
      const resEn = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      });
      expect(resEn.success).toBe(false);
      expect(resEn.error?.code).toBe('UNKNOWN_ERROR');
      expect(resEn.error?.message).toBe('Connection failed: TLS handshake reset');
      expect(CJK_RE.test(resEn.error?.message ?? '')).toBe(false);
      expect(CJK_RE.test(resEn.error?.suggestion ?? '')).toBe(false);
    });

    it('supports explicit locale override parameter on mapProviderHttpError and handleTestConnection', async () => {
      mockUiLanguage = 'zh';
      vi.stubGlobal('fetch', vi.fn(async () => new Response('Unauthorized', { status: 401 })));

      const direct = mapProviderHttpError(401, 'Unauthorized', 'en');
      expect(direct?.message).toBe('Authentication failed (401)');
      expect(CJK_RE.test(direct?.message ?? '')).toBe(false);
      expect(CJK_RE.test(direct?.suggestion ?? '')).toBe(false);

      const res = await handleTestConnection({
        provider: 'openai',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example/v1',
      }, 'en');
      expect(res.error).toEqual(direct);
    });
  });
});
