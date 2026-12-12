// ============================================================================
// Provider 连接测试错误与建议文案（zh / en）
// locale 由 host 侧 getHostUiLocale() 解析传入；error.code 与 HTTP 状态码保持稳定。
// ============================================================================

import { containsCjk } from '../containsCjk';

type ProviderConnectionTestLocale = 'zh' | 'en';

interface ProviderConnectionTestError {
  code: string;
  message: string;
  suggestion: string;
}

function sanitizeEnglishDetail(raw: string, maxLength: number): string {
  const snippet = raw.replace(/[\r\n\t]+/g, ' ').trim().substring(0, maxLength);
  if (!snippet || containsCjk(snippet)) return '';
  return snippet;
}

export function buildProviderHttpError(
  status: number,
  body: string,
  locale: ProviderConnectionTestLocale,
): ProviderConnectionTestError {
  switch (status) {
    case 401:
      return locale === 'en'
        ? {
            code: 'AUTH_FAILED',
            message: `Authentication failed (${status})`,
            suggestion: 'Check that your API key is correct and has no leading or trailing spaces',
          }
        : {
            code: 'AUTH_FAILED',
            message: `认证失败 (${status})`,
            suggestion: '请检查 API Key 是否正确，注意前后不要有空格',
          };
    case 403:
      return locale === 'en'
        ? {
            code: 'FORBIDDEN',
            message: `Access denied (${status})`,
            suggestion: 'Your account may be out of balance or your API key may lack permission. Check your provider dashboard',
          }
        : {
            code: 'FORBIDDEN',
            message: `权限不足 (${status})`,
            suggestion: '账户可能已欠费或 API Key 权限不足，请登录对应平台检查',
          };
    case 429:
      return locale === 'en'
        ? {
            code: 'RATE_LIMITED',
            message: `Rate limit exceeded (${status})`,
            suggestion: 'Try again in a moment, or check your account quota',
          }
        : {
            code: 'RATE_LIMITED',
            message: `请求频率超限 (${status})`,
            suggestion: '请稍后重试，或检查账户配额',
          };
    default: {
      if (locale === 'en') {
        const snippet = sanitizeEnglishDetail(body, 200);
        return {
          code: 'API_ERROR',
          message: snippet ? `API error (${status}): ${snippet}` : `API error (${status})`,
          suggestion: 'Check your API endpoint and API key settings',
        };
      }
      return {
        code: 'API_ERROR',
        message: `API 错误 (${status}): ${body.substring(0, 200)}`,
        suggestion: '请检查 API 端点和 Key 配置',
      };
    }
  }
}

export function buildUnsupportedProviderError(
  provider: string,
  locale: ProviderConnectionTestLocale,
): ProviderConnectionTestError {
  if (locale === 'en') {
    const detail = sanitizeEnglishDetail(provider, 150);
    return {
      code: 'UNSUPPORTED_PROVIDER',
      message: detail
        ? `Unsupported provider for connection test: ${detail}`
        : 'Unsupported provider for connection test',
      suggestion: 'Check that the provider name is correct',
    };
  }
  return {
    code: 'UNSUPPORTED_PROVIDER',
    message: `不支持测试的 Provider: ${provider}`,
    suggestion: '请确认 Provider 名称正确',
  };
}

export function buildProviderTimeoutError(
  timeoutSeconds: number,
  locale: ProviderConnectionTestLocale,
): ProviderConnectionTestError {
  return locale === 'en'
    ? {
        code: 'TIMEOUT',
        message: `Connection timed out (${timeoutSeconds}s)`,
        suggestion: 'Check your network connection; international APIs may require a proxy',
      }
    : {
        code: 'TIMEOUT',
        message: `连接超时 (${timeoutSeconds}s)`,
        suggestion: '请检查网络连接，国际 API 可能需要代理',
      };
}

export function buildProviderNetworkError(
  rawMessage: string,
  locale: ProviderConnectionTestLocale,
): ProviderConnectionTestError {
  if (locale === 'en') {
    const detail = sanitizeEnglishDetail(rawMessage, 150);
    return {
      code: 'NETWORK_ERROR',
      message: detail ? `Network error: ${detail}` : 'Network error',
      suggestion: 'Check your network and proxy settings, or verify the API endpoint URL',
    };
  }
  return {
    code: 'NETWORK_ERROR',
    message: `网络错误: ${rawMessage.substring(0, 150)}`,
    suggestion: '请检查网络连接和代理设置，或确认 API 端点地址正确',
  };
}

export function buildProviderUnknownError(
  rawMessage: string,
  locale: ProviderConnectionTestLocale,
): ProviderConnectionTestError {
  if (locale === 'en') {
    const detail = sanitizeEnglishDetail(rawMessage, 150);
    return {
      code: 'UNKNOWN_ERROR',
      message: detail ? `Connection failed: ${detail}` : 'Connection failed',
      suggestion: 'Check your network and settings, then try again',
    };
  }
  return {
    code: 'UNKNOWN_ERROR',
    message: `连接失败: ${rawMessage.substring(0, 150)}`,
    suggestion: '请检查网络和配置后重试',
  };
}
