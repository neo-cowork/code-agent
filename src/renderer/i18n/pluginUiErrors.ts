import type { Language } from './index';

export const PLUGIN_UI_ERROR_CODES = {
  UNSUPPORTED_SLOT: 'plugin_ui.unsupported_slot',
  MISSING_ASSETS: 'plugin_ui.missing_assets',
  SDK_VERSION_MISMATCH: 'plugin_ui.sdk_version_mismatch',
  UNSIGNED_MAIN_SURFACE: 'plugin_ui.unsigned_main_surface',
  UNAUTHORIZED_SLOT: 'plugin_ui.unauthorized_slot',
  MISSING_ENTRY: 'plugin_ui.missing_entry',
  INVALID_ACTIVATE_RETURN: 'plugin_ui.invalid_activate_return',
  LOAD_CANCELLED: 'plugin_ui.load_cancelled',
  ASSET_LOAD_FAILED: 'plugin_ui.asset_load_failed',
  ACTIVATE_RETURNED_ELEMENT: 'plugin_ui.activate_returned_element',
  FORBIDDEN_DOM_ACCESS: 'plugin_ui.forbidden_dom_access',
} as const;

export type PluginUiStaticErrorCode =
  | typeof PLUGIN_UI_ERROR_CODES.UNSUPPORTED_SLOT
  | typeof PLUGIN_UI_ERROR_CODES.MISSING_ASSETS
  | typeof PLUGIN_UI_ERROR_CODES.SDK_VERSION_MISMATCH
  | typeof PLUGIN_UI_ERROR_CODES.UNSIGNED_MAIN_SURFACE
  | typeof PLUGIN_UI_ERROR_CODES.UNAUTHORIZED_SLOT
  | typeof PLUGIN_UI_ERROR_CODES.MISSING_ENTRY
  | typeof PLUGIN_UI_ERROR_CODES.INVALID_ACTIVATE_RETURN
  | typeof PLUGIN_UI_ERROR_CODES.LOAD_CANCELLED
  | typeof PLUGIN_UI_ERROR_CODES.ASSET_LOAD_FAILED
  | typeof PLUGIN_UI_ERROR_CODES.ACTIVATE_RETURNED_ELEMENT;

export type PluginUiErrorCode =
  | PluginUiStaticErrorCode
  | typeof PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS;

export interface ForbiddenDomAccessParams {
  label: string;
  reason: string;
}

interface PluginUiErrorCopy {
  staticErrors: Record<PluginUiStaticErrorCode, string>;
  forbiddenDomAccess: (params: ForbiddenDomAccessParams) => string;
  chrome: {
    listLoadFailed: string;
    approvalActionFailed: string;
    slotContentLoadFailed: string;
  };
}

const ZH_COPY: PluginUiErrorCopy = {
  staticErrors: {
    [PLUGIN_UI_ERROR_CODES.UNSUPPORTED_SLOT]: '这个插件申请了当前版本不支持的显示位置，请重新安装',
    [PLUGIN_UI_ERROR_CODES.MISSING_ASSETS]: '这个插件缺少界面文件，请重新安装',
    [PLUGIN_UI_ERROR_CODES.SDK_VERSION_MISMATCH]: '这个插件的界面版本与当前应用不匹配，请重新安装',
    [PLUGIN_UI_ERROR_CODES.UNSIGNED_MAIN_SURFACE]: '这个插件的来源未经验证，不能出现在产品主界面中',
    [PLUGIN_UI_ERROR_CODES.UNAUTHORIZED_SLOT]: '这个插件尝试出现在没有获准的显示位置，已停止装载',
    [PLUGIN_UI_ERROR_CODES.MISSING_ENTRY]: '这个插件没有提供可装载的界面入口',
    [PLUGIN_UI_ERROR_CODES.INVALID_ACTIVATE_RETURN]: '这个插件没有按约定接入应用，已停止装载',
    [PLUGIN_UI_ERROR_CODES.LOAD_CANCELLED]: '插件界面装载已取消',
    [PLUGIN_UI_ERROR_CODES.ASSET_LOAD_FAILED]: '插件界面文件加载失败',
    [PLUGIN_UI_ERROR_CODES.ACTIVATE_RETURNED_ELEMENT]:
      '插件 activate() 不能返回 React 元素或组件；界面只能通过 slots.register 注册',
  },
  forbiddenDomAccess: ({ label, reason }) =>
    `${label} cannot access ${reason}; 插件界面只能使用宿主提供的座位与 props`,
  chrome: {
    listLoadFailed: '插件列表读取失败',
    approvalActionFailed: '插件授权操作失败',
    slotContentLoadFailed: '插件内容加载失败',
  },
};

const EN_COPY: PluginUiErrorCopy = {
  staticErrors: {
    [PLUGIN_UI_ERROR_CODES.UNSUPPORTED_SLOT]:
      'This plugin requested a display area not supported by this version of the app. Please reinstall it.',
    [PLUGIN_UI_ERROR_CODES.MISSING_ASSETS]:
      'This plugin is missing its interface files. Please reinstall it.',
    [PLUGIN_UI_ERROR_CODES.SDK_VERSION_MISMATCH]:
      'This plugin’s interface version does not match the current app. Please reinstall it.',
    [PLUGIN_UI_ERROR_CODES.UNSIGNED_MAIN_SURFACE]:
      'This plugin comes from an unverified source and cannot appear in the main app interface.',
    [PLUGIN_UI_ERROR_CODES.UNAUTHORIZED_SLOT]:
      'This plugin tried to appear in an unapproved display area and was stopped.',
    [PLUGIN_UI_ERROR_CODES.MISSING_ENTRY]:
      'This plugin does not provide a loadable interface entry point.',
    [PLUGIN_UI_ERROR_CODES.INVALID_ACTIVATE_RETURN]:
      'This plugin did not follow the app’s interface contract and was stopped.',
    [PLUGIN_UI_ERROR_CODES.LOAD_CANCELLED]:
      'Plugin interface loading was cancelled.',
    [PLUGIN_UI_ERROR_CODES.ASSET_LOAD_FAILED]:
      'Failed to load the plugin’s interface files.',
    [PLUGIN_UI_ERROR_CODES.ACTIVATE_RETURNED_ELEMENT]:
      'Plugin activate() cannot return a React element or component; register UI through slots.register instead.',
  },
  forbiddenDomAccess: ({ label, reason }) =>
    `${label} cannot access ${reason}; plugin interfaces may only use host-provided slots and props.`,
  chrome: {
    listLoadFailed: 'Failed to load the plugin list.',
    approvalActionFailed: 'Plugin approval action failed.',
    slotContentLoadFailed: 'Plugin content failed to load',
  },
};

const ZH_SENTENCE_TO_CODE = new Map<string, PluginUiStaticErrorCode>(
  (Object.entries(ZH_COPY.staticErrors) as Array<[PluginUiStaticErrorCode, string]>).map(
    ([code, sentence]) => [sentence, code],
  ),
);

const FORBIDDEN_DOM_PREFIX = `${PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS}:`;
const FORBIDDEN_DOM_ZH_RE = /^(.+) cannot access (.+); 插件界面只能使用宿主提供的座位与 props$/u;

export function encodePluginUiError(
  code: PluginUiStaticErrorCode,
): string;
export function encodePluginUiError(
  code: typeof PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS,
  params: ForbiddenDomAccessParams,
): string;
export function encodePluginUiError(
  code: PluginUiErrorCode,
  params?: ForbiddenDomAccessParams,
): string {
  if (code === PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS && params) {
    return `${FORBIDDEN_DOM_PREFIX}${JSON.stringify({ label: params.label, reason: params.reason })}`;
  }
  return code;
}

export class PluginUiLoadError extends Error {
  readonly code: PluginUiErrorCode;
  readonly params?: ForbiddenDomAccessParams;

  constructor(code: PluginUiStaticErrorCode);
  constructor(code: typeof PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS, params: ForbiddenDomAccessParams);
  constructor(code: PluginUiErrorCode, params?: ForbiddenDomAccessParams) {
    const wireMessage = code === PLUGIN_UI_ERROR_CODES.FORBIDDEN_DOM_ACCESS && params
      ? encodePluginUiError(code, params)
      : encodePluginUiError(code as PluginUiStaticErrorCode);
    super(wireMessage);
    this.name = 'PluginUiLoadError';
    this.code = code;
    this.params = params;
  }
}

function parseForbiddenDomParams(raw: string): ForbiddenDomAccessParams | null {
  if (raw.startsWith(FORBIDDEN_DOM_PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(FORBIDDEN_DOM_PREFIX.length)) as Partial<ForbiddenDomAccessParams>;
      if (typeof parsed.label === 'string' && typeof parsed.reason === 'string') {
        return { label: parsed.label, reason: parsed.reason };
      }
    } catch {
      return null;
    }
  }
  const zhMatch = raw.match(FORBIDDEN_DOM_ZH_RE);
  if (zhMatch) {
    return { label: zhMatch[1], reason: zhMatch[2] };
  }
  return null;
}

export function resolvePluginUiErrorMessage(raw: string, language: Language): string {
  const copy = language === 'en' ? EN_COPY : ZH_COPY;
  if (Object.prototype.hasOwnProperty.call(copy.staticErrors, raw)) {
    return copy.staticErrors[raw as PluginUiStaticErrorCode];
  }
  const forbiddenParams = parseForbiddenDomParams(raw);
  if (forbiddenParams) {
    return copy.forbiddenDomAccess(forbiddenParams);
  }
  const matchedCode = ZH_SENTENCE_TO_CODE.get(raw);
  if (matchedCode) {
    return copy.staticErrors[matchedCode];
  }
  return raw;
}

export function getPluginUiChromeCopy(language: Language): PluginUiErrorCopy['chrome'] {
  return (language === 'en' ? EN_COPY : ZH_COPY).chrome;
}
