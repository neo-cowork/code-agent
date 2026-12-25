import type { CapabilityPackagePreview } from '@shared/contract/capabilityPackage';
import type { Language } from './index';
import { resolvePluginUiErrorMessage } from './pluginUiErrors';

type SandboxSummaryCode = NonNullable<CapabilityPackagePreview['sandbox']['summaryCode']>;

interface PluginImportCopy {
  sandboxSummaries: {
    'internal-feature': string;
    ui: string;
    tools: (count: number) => string;
    generic: string;
    bundled: string;
  };
  staticErrors: Record<StaticImportErrorCode, string>;
  invalidManifestJson: (filename: string) => string;
  missingManifestField: (field: string, label: string) => string;
  invalidCapabilityDecl: (kind: 'depends' | 'capabilities', detail: string) => string;
  validationFieldPrefix: {
    main: (detail: string) => string;
    permissions: (detail: string) => string;
    surfaces: (detail: string) => string;
    pluginUi: (detail: string) => string;
    other: (field: string, detail: string) => string;
  };
  validationJoiner: string;
  validatorMessages: {
    missingUiFile: (relativePath: string) => string;
    unknownSlot: (slot: string) => string;
    duplicateSlot: (slot: string) => string;
    disallowedSlot: (slot: string) => string;
    uiNeedsSlot: string;
    missingUiDecl: string;
    missingUiSdkVersion: string;
    uiFileOutsideDir: string;
    uiSlotsNeedUiSurface: string;
  };
  internalHostMismatch: (appVersion?: string) => string;
  dependencyCheckFailed: (detail: string) => string;
  unsignedDisallowedSlot: (slot: string) => string;
  entryParseFailed: (detail: string) => string;
  unauthorizedGlobal: (name: string) => string;
  sandboxCheckFailed: (detail: string) => string;
  probeInner: {
    noToolsRegistered: string;
    noToolsRegisteredAny: string;
    noToolListReturned: string;
    missingActivateExport: string;
    permissionRequired: (operation: string, permission: string) => string;
    registerToolMissingName: string;
    toolMissingExecute: (name: string) => string;
    registerToolModuleMissingName: string;
    toolMissingCreateHandler: (name: string) => string;
    probeNoHostPrimitives: string;
  };
  bundledAlreadyInstalled: (name: string) => string;
  bundledActivateFailed: (name: string) => string;
  bundledNotInstalled: (name: string) => string;
  bundledRuntimeUninstallFailed: (name: string) => string;
}

type StaticImportErrorCode =
  | 'no_active_window'
  | 'missing_import_path'
  | 'builtin_install_only'
  | 'confirm_source_invalid'
  | 'approval_request_invalid'
  | 'uninstall_scope_invalid'
  | 'manifest_file_not_found'
  | 'manifest_not_object'
  | 'missing_manifest'
  | 'invalid_id_format'
  | 'invalid_semver'
  | 'missing_permissions_array'
  | 'single_surface_only'
  | 'internal_requires_flags'
  | 'unsupported_surface'
  | 'selected_not_found'
  | 'archive_too_large'
  | 'invalid_source_kind'
  | 'manifest_unreadable'
  | 'admin_only'
  | 'signature_file_invalid'
  | 'signature_invalid'
  | 'signature_id_mismatch'
  | 'signature_hash_mismatch'
  | 'publisher_revoked'
  | 'entry_too_large'
  | 'commonjs_required'
  | 'direct_module_load_blocked'
  | 'builtin_not_found'
  | 'computer_use_macos_only'
  | 'confirm_expired'
  | 'cua_driver_unavailable'
  | 'approval_expired'
  | 'version_pending_not_found'
  | 'version_not_found'
  | 'version_not_approved'
  | 'version_manifest_invalid'
  | 'plugin_start_failed'
  | 'plugin_no_runtime_instance'
  | 'version_record_not_found'
  | 'manual_uninstall_not_found'
  | 'runtime_uninstall_failed'
  | 'builtin_uninstall_not_found';

const ZH_COPY: PluginImportCopy = {
  sandboxSummaries: {
    'internal-feature': '装入前检查已完成，内建插件界面声明可读取',
    ui: '装入前检查已完成，插件申请的显示位置可读取',
    tools: (count) => `装入前检查已完成，发现 ${count} 个工具`,
    generic: '装入前检查已完成',
    bundled: '随 Neo 发货的内建插件已通过完整性校验',
  },
  staticErrors: {
    no_active_window: '当前没有可用窗口',
    missing_import_path: '没有收到可导入的插件路径',
    builtin_install_only: '只允许安装 Neo 内置插件',
    confirm_source_invalid: '插件确认来源无效或已过期',
    approval_request_invalid: '插件授权请求无效或已过期',
    uninstall_scope_invalid: '只允许卸载 Neo 内置或本机导入的插件',
    manifest_file_not_found: '插件里找不到 plugin.json、manifest.json 或 package.json',
    manifest_not_object: '清单内容必须是 JSON 对象',
    missing_manifest: '插件缺少清单文件',
    invalid_id_format: '能力 ID 只能用小写字母、数字、点、下划线和短横线，最长 64 个字符',
    invalid_semver: '版本号需使用 1.2.3 这样的格式',
    missing_permissions_array: '插件清单必须声明 permissions 权限列表，可以是空数组',
    single_surface_only: '插件只能声明一个 surface',
    internal_requires_flags: '内部插件必须声明 distribution=internal 且 adminOnly=true',
    unsupported_surface: '插件的 surfaces 只能声明 tools 或 ui；内部插件可声明 internal-feature',
    selected_not_found: '选择的插件已经不存在',
    archive_too_large: '插件超过 50 MB，已拒绝',
    invalid_source_kind: '请选择插件目录、清单文件或 .zip 文件',
    manifest_unreadable: '插件清单无法读取',
    admin_only: '这个插件只能由管理员安装',
    signature_file_invalid: '插件签名文件无效，无法确认发布来源，请从插件市场重新下载',
    signature_invalid: '插件签名无效，无法确认发布来源，请从插件市场重新下载',
    signature_id_mismatch: '插件签名与插件身份不一致，请从插件市场重新下载',
    signature_hash_mismatch: '插件内容与签名不一致，可能已被篡改，请从插件市场重新下载',
    publisher_revoked: '这个插件的发布者已被吊销，插件已停止装载，请联系管理员',
    entry_too_large: '入口代码超过 48 KB，已拒绝',
    commonjs_required: '当前只支持 CommonJS 插件，入口需使用 module.exports',
    direct_module_load_blocked: '入口代码不能直接加载模块；请只使用宿主提供的能力 API',
    builtin_not_found: '找不到可安装的内置插件',
    computer_use_macos_only: 'Computer Use 插件当前只支持 macOS',
    confirm_expired: '导入确认已过期，请重新选择插件',
    cua_driver_unavailable: 'cua-driver 在当前平台不可用',
    approval_expired: '插件授权请求已过期',
    version_pending_not_found: '找不到待启动的插件版本',
    version_not_found: '找不到这个插件版本',
    version_not_approved: '这个插件版本尚未获得授权',
    version_manifest_invalid: '这个插件版本缺少有效清单',
    plugin_start_failed: '插件启动失败',
    plugin_no_runtime_instance: '插件已写入磁盘，但运行时没有返回实例',
    version_record_not_found: '找不到插件版本记录',
    manual_uninstall_not_found: '找不到可卸载的手动插件',
    runtime_uninstall_failed: '插件运行时卸载失败',
    builtin_uninstall_not_found: '找不到可卸载的内置插件',
  },
  invalidManifestJson: (filename) => `插件清单 ${filename} 不是合法 JSON`,
  missingManifestField: (field, label) => `插件清单缺少${label}（${field}）`,
  invalidCapabilityDecl: (kind, detail) => `${kind === 'depends' ? '依赖声明' : '能力声明'}不合规：${detail}`,
  validationFieldPrefix: {
    main: (detail) => `入口文件不合规：${detail}`,
    permissions: (detail) => `权限声明不合规：${detail}`,
    surfaces: (detail) => `能力类型声明不合规：${detail}`,
    pluginUi: (detail) => `界面文件不合规：${detail}`,
    other: (field, detail) => `${field} 不合规：${detail}`,
  },
  validationJoiner: '；',
  validatorMessages: {
    missingUiFile: (relativePath) => `插件界面文件不存在：${relativePath}`,
    unknownSlot: (slot) => `插件申请的座位 "${slot}" 不存在，请检查 uiSlots。`,
    duplicateSlot: (slot) => `插件重复申请了座位 "${slot}"。`,
    disallowedSlot: (slot) => `插件当前来源不能申请座位 "${slot}"。`,
    uiNeedsSlot: '插件声明 ui surface 时，uiSlots 至少要申请一个座位。',
    missingUiDecl: '插件必须声明界面文件和兼容版本。',
    missingUiSdkVersion: '插件必须声明界面兼容版本。',
    uiFileOutsideDir: '插件界面文件必须位于插件目录内。',
    uiSlotsNeedUiSurface: "申请 uiSlots 的插件必须在 surfaces 中包含 'ui'。",
  },
  internalHostMismatch: (appVersion) =>
    `这个插件与当前应用的内部接口不匹配，请用当前版本重新构建${appVersion ? `（插件构建于 Neo ${appVersion}）` : ''}`,
  dependencyCheckFailed: (detail) => `插件依赖校验没通过：${detail}`,
  unsignedDisallowedSlot: (slot) =>
    `这个插件的来源未经验证，不能挂到 ${slot}；手工导入的未签名插件只能使用 ${['workspace', 'page'].join('.')} 或 settings.section`,
  entryParseFailed: (detail) => `入口代码无法按 CommonJS 解析：${detail}`,
  unauthorizedGlobal: (name) => `入口代码使用了未授权的全局对象 ${name}`,
  sandboxCheckFailed: (detail) => `沙箱校验没通过：${detail}`,
  probeInner: {
    noToolsRegistered: '插件没有注册工具',
    noToolsRegisteredAny: '插件没有注册任何工具',
    noToolListReturned: '入口探针没有返回工具清单',
    missingActivateExport: '入口必须导出 activate(api)',
    permissionRequired: (operation, permission) => `${operation} 需要在 permissions 声明 ${permission}`,
    registerToolMissingName: 'registerTool 缺少工具名',
    toolMissingExecute: (name) => `工具 ${name} 缺少 execute`,
    registerToolModuleMissingName: 'registerToolModule 缺少工具名',
    toolMissingCreateHandler: (name) => `工具 ${name} 缺少 createHandler`,
    probeNoHostPrimitives: '插件探针不允许调用宿主原语',
  },
  bundledAlreadyInstalled: (name) => `${name} 插件已经安装`,
  bundledActivateFailed: (name) => `${name} 插件激活失败`,
  bundledNotInstalled: (name) => `${name} 插件尚未安装`,
  bundledRuntimeUninstallFailed: (name) => `${name} 插件运行时卸载失败`,
};

const EN_MANIFEST_FIELD_LABELS: Record<string, string> = {
  id: 'plugin ID',
  name: 'plugin name',
  description: 'description',
  version: 'version',
  main: 'entry file',
};

const EN_COPY: PluginImportCopy = {
  sandboxSummaries: {
    'internal-feature': 'Pre-install check passed; built-in plugin interface declaration is readable.',
    ui: 'Pre-install check passed; the plugin’s requested display areas are readable.',
    tools: (count) => `Pre-install check passed; discovered ${count} ${count === 1 ? 'tool' : 'tools'}.`,
    generic: 'Pre-install check passed.',
    bundled: 'Built-in plugin shipped with Neo passed integrity verification.',
  },
  staticErrors: {
    no_active_window: 'No active app window is available.',
    missing_import_path: 'No plugin path was provided to import.',
    builtin_install_only: 'Only built-in Neo plugins can be installed through this action.',
    confirm_source_invalid: 'The plugin confirmation request is invalid or has expired.',
    approval_request_invalid: 'The plugin approval request is invalid or has expired.',
    uninstall_scope_invalid: 'Only built-in Neo plugins or locally imported plugins can be uninstalled here.',
    manifest_file_not_found: 'Could not find plugin.json, manifest.json, or package.json in this plugin.',
    manifest_not_object: 'The plugin manifest must be a JSON object.',
    missing_manifest: 'This plugin is missing a manifest file.',
    invalid_id_format: 'Plugin ID may only use lowercase letters, digits, dots, underscores, and hyphens (up to 64 characters).',
    invalid_semver: 'Version must follow semantic versioning, such as 1.2.3.',
    missing_permissions_array: 'Plugin manifest must declare a permissions list (an empty array is allowed).',
    single_surface_only: 'A plugin may declare only one surface.',
    internal_requires_flags: 'Internal plugins must declare distribution="internal" and adminOnly=true.',
    unsupported_surface: 'Plugin surfaces may only be "tools" or "ui" (internal plugins may use "internal-feature").',
    selected_not_found: 'The selected plugin no longer exists.',
    archive_too_large: 'This plugin exceeds the 50 MB size limit and was rejected.',
    invalid_source_kind: 'Choose a plugin folder, manifest file, or .zip archive.',
    manifest_unreadable: 'Could not read the plugin manifest.',
    admin_only: 'Only an administrator can install this plugin.',
    signature_file_invalid: 'The plugin signature file is invalid, so its publisher cannot be verified. Download it again from the plugin marketplace.',
    signature_invalid: 'The plugin signature is invalid, so its publisher cannot be verified. Download it again from the plugin marketplace.',
    signature_id_mismatch: 'The plugin signature does not match this plugin’s ID. Download it again from the plugin marketplace.',
    signature_hash_mismatch: 'The plugin contents do not match its signature and may have been modified. Download it again from the plugin marketplace.',
    publisher_revoked: 'This plugin’s publisher has been revoked and loading was stopped. Contact your administrator.',
    entry_too_large: 'The plugin entry file exceeds the 48 KB limit and was rejected.',
    commonjs_required: 'Only CommonJS plugins are supported; the entry file must use module.exports.',
    direct_module_load_blocked: 'The entry file cannot load modules directly; use only the host-provided capability API.',
    builtin_not_found: 'Built-in plugin not found.',
    computer_use_macos_only: 'The Computer Use plugin is currently supported on macOS only.',
    confirm_expired: 'Import confirmation has expired. Select the plugin again.',
    cua_driver_unavailable: 'cua-driver is not available on this platform.',
    approval_expired: 'The plugin approval request has expired.',
    version_pending_not_found: 'Could not find the plugin version queued to start.',
    version_not_found: 'Could not find this plugin version.',
    version_not_approved: 'This plugin version has not been approved yet.',
    version_manifest_invalid: 'This plugin version is missing a valid manifest.',
    plugin_start_failed: 'Plugin failed to start.',
    plugin_no_runtime_instance: 'The plugin was written to disk, but the runtime did not return an instance.',
    version_record_not_found: 'Plugin version record not found.',
    manual_uninstall_not_found: 'No manually imported plugin was found to uninstall.',
    runtime_uninstall_failed: 'Failed to unload the plugin at runtime.',
    builtin_uninstall_not_found: 'No built-in plugin was found to uninstall.',
  },
  invalidManifestJson: (filename) => `Plugin manifest ${filename} is not valid JSON.`,
  missingManifestField: (field) => {
    const label = EN_MANIFEST_FIELD_LABELS[field];
    return label ? `Plugin manifest is missing the ${label} (${field}).` : `Plugin manifest is missing ${field}.`;
  },
  invalidCapabilityDecl: (kind, detail) =>
    `${kind === 'depends' ? 'Invalid dependency declaration' : 'Invalid capability declaration'}: ${detail}`,
  validationFieldPrefix: {
    main: (detail) => `Invalid entry file: ${detail}`,
    permissions: (detail) => `Invalid permissions declaration: ${detail}`,
    surfaces: (detail) => `Invalid surface declaration: ${detail}`,
    pluginUi: (detail) => `Invalid interface file: ${detail}`,
    other: (field, detail) => `Invalid ${field}: ${detail}`,
  },
  validationJoiner: '; ',
  validatorMessages: {
    missingUiFile: (relativePath) => `Plugin interface file not found: ${relativePath}`,
    unknownSlot: (slot) => `Requested display area "${slot}" does not exist. Check uiSlots.`,
    duplicateSlot: (slot) => `Display area "${slot}" is listed more than once.`,
    disallowedSlot: (slot) => `This plugin’s source is not allowed to request display area "${slot}".`,
    uiNeedsSlot: 'Plugins with the "ui" surface must request at least one display area in uiSlots.',
    missingUiDecl: 'Plugin must declare its interface files and compatible version.',
    missingUiSdkVersion: 'Plugin must declare a compatible interface version.',
    uiFileOutsideDir: 'Plugin interface files must stay inside the plugin directory.',
    uiSlotsNeedUiSurface: 'Plugins that request uiSlots must include "ui" in surfaces.',
  },
  internalHostMismatch: (appVersion) =>
    `This plugin’s internal host interface does not match the current app; rebuild it for this version${appVersion ? ` (built for Neo ${appVersion})` : ''}.`,
  dependencyCheckFailed: (detail) => `Plugin dependency check failed: ${detail}`,
  unsignedDisallowedSlot: (slot) =>
    `This plugin comes from an unverified source and cannot use ${slot}; manually imported unsigned plugins may only appear in a standalone page or settings section.`,
  entryParseFailed: (detail) => `Could not parse the entry file as CommonJS: ${detail}`,
  unauthorizedGlobal: (name) => `The entry file uses an unauthorized global object: ${name}.`,
  sandboxCheckFailed: (detail) => `Sandbox check failed: ${detail}`,
  probeInner: {
    noToolsRegistered: 'the plugin did not register any tools.',
    noToolsRegisteredAny: 'the plugin did not register any tools.',
    noToolListReturned: 'the entry check did not return a tool list.',
    missingActivateExport: 'the entry file must export activate(api).',
    permissionRequired: (operation, permission) => `${operation} requires declaring "${permission}" in permissions.`,
    registerToolMissingName: 'registerTool is missing a tool name.',
    toolMissingExecute: (name) => `tool "${name}" is missing an execute function.`,
    registerToolModuleMissingName: 'registerToolModule is missing a tool name.',
    toolMissingCreateHandler: (name) => `tool "${name}" is missing a createHandler function.`,
    probeNoHostPrimitives: 'the plugin check is not allowed to call host primitives.',
  },
  bundledAlreadyInstalled: (name) => `${name} is already installed.`,
  bundledActivateFailed: (name) => `Failed to activate ${name}.`,
  bundledNotInstalled: (name) => `${name} is not installed yet.`,
  bundledRuntimeUninstallFailed: (name) => `Failed to unload ${name} at runtime.`,
};

const ZH_STATIC_ERROR_TO_CODE = new Map<string, StaticImportErrorCode>(
  (Object.entries(ZH_COPY.staticErrors) as Array<[StaticImportErrorCode, string]>).map(
    ([code, sentence]) => [sentence, code],
  ),
);

const ZH_STATIC_SUMMARY_TO_CODE = new Map<string, Exclude<SandboxSummaryCode, 'tools'>>([
  [ZH_COPY.sandboxSummaries['internal-feature'], 'internal-feature'],
  [ZH_COPY.sandboxSummaries.ui, 'ui'],
  [ZH_COPY.sandboxSummaries.generic, 'generic'],
  [ZH_COPY.sandboxSummaries.bundled, 'bundled'],
]);

const TOOLS_SUMMARY_ZH_RE = /^装入前检查已完成，发现 (\d+) 个工具$/u;

export function resolvePluginSandboxSummary(
  sandbox: Pick<CapabilityPackagePreview['sandbox'], 'summary' | 'summaryCode' | 'toolCount'>,
  language: Language,
): string {
  const copy = language === 'en' ? EN_COPY : ZH_COPY;
  if (sandbox.summaryCode === 'tools' && typeof sandbox.toolCount === 'number') {
    return copy.sandboxSummaries.tools(sandbox.toolCount);
  }
  if (sandbox.summaryCode && sandbox.summaryCode !== 'tools') {
    return copy.sandboxSummaries[sandbox.summaryCode];
  }
  const matchedStatic = ZH_STATIC_SUMMARY_TO_CODE.get(sandbox.summary);
  if (matchedStatic) {
    return copy.sandboxSummaries[matchedStatic];
  }
  const toolsMatch = sandbox.summary.match(TOOLS_SUMMARY_ZH_RE);
  if (toolsMatch) {
    return copy.sandboxSummaries.tools(Number(toolsMatch[1]));
  }
  return sandbox.summary;
}

function translateValidatorMessage(raw: string, copy: PluginImportCopy): string {
  const v = copy.validatorMessages;
  if (raw === ZH_COPY.validatorMessages.uiNeedsSlot) return v.uiNeedsSlot;
  if (raw === ZH_COPY.validatorMessages.missingUiDecl) return v.missingUiDecl;
  if (raw === ZH_COPY.validatorMessages.missingUiSdkVersion) return v.missingUiSdkVersion;
  if (raw === ZH_COPY.validatorMessages.uiFileOutsideDir) return v.uiFileOutsideDir;
  if (raw === ZH_COPY.validatorMessages.uiSlotsNeedUiSurface) return v.uiSlotsNeedUiSurface;

  const missingFile = raw.match(/^插件界面文件不存在：(.+)$/u);
  if (missingFile) return v.missingUiFile(missingFile[1]);
  const unknownSlot = raw.match(/^插件申请的座位 "(.+)" 不存在，请检查 uiSlots。$/u);
  if (unknownSlot) return v.unknownSlot(unknownSlot[1]);
  const dupSlot = raw.match(/^插件重复申请了座位 "(.+)"。$/u);
  if (dupSlot) return v.duplicateSlot(dupSlot[1]);
  const disallowedSlot = raw.match(/^插件当前来源不能申请座位 "(.+)"。$/u);
  if (disallowedSlot) return v.disallowedSlot(disallowedSlot[1]);
  return raw;
}

function translateProbeInner(raw: string, copy: PluginImportCopy): string {
  const p = copy.probeInner;
  if (raw === ZH_COPY.probeInner.noToolsRegistered) return p.noToolsRegistered;
  if (raw === ZH_COPY.probeInner.noToolsRegisteredAny) return p.noToolsRegisteredAny;
  if (raw === ZH_COPY.probeInner.noToolListReturned) return p.noToolListReturned;
  if (raw === ZH_COPY.probeInner.missingActivateExport) return p.missingActivateExport;
  if (raw === ZH_COPY.probeInner.registerToolMissingName) return p.registerToolMissingName;
  if (raw === ZH_COPY.probeInner.registerToolModuleMissingName) return p.registerToolModuleMissingName;
  if (raw === ZH_COPY.probeInner.probeNoHostPrimitives) return p.probeNoHostPrimitives;

  const permReq = raw.match(/^(.+) 需要在 permissions 声明 (.+)$/u);
  if (permReq) return p.permissionRequired(permReq[1], permReq[2]);
  const missingExec = raw.match(/^工具 (.+) 缺少 execute$/u);
  if (missingExec) return p.toolMissingExecute(missingExec[1]);
  const missingHandler = raw.match(/^工具 (.+) 缺少 createHandler$/u);
  if (missingHandler) return p.toolMissingCreateHandler(missingHandler[1]);
  return raw;
}

function resolveSingleImportError(raw: string, language: Language): string {
  const copy = language === 'en' ? EN_COPY : ZH_COPY;

  const uiResolved = resolvePluginUiErrorMessage(raw, language);
  if (uiResolved !== raw) return uiResolved;

  const staticCode = ZH_STATIC_ERROR_TO_CODE.get(raw);
  if (staticCode) return copy.staticErrors[staticCode];

  const invalidJson = raw.match(/^插件清单 (.+) 不是合法 JSON$/u);
  if (invalidJson) return copy.invalidManifestJson(invalidJson[1]);

  const missingField = raw.match(/^插件清单缺少(.+)（([^）]+)）$/u);
  if (missingField) return copy.missingManifestField(missingField[2], missingField[1]);

  const capDecl = raw.match(/^(依赖声明|能力声明)不合规：(.+)$/su);
  if (capDecl) return copy.invalidCapabilityDecl(capDecl[1] === '依赖声明' ? 'depends' : 'capabilities', capDecl[2]);

  const mainVal = raw.match(/^入口文件不合规：(.+)$/su);
  if (mainVal) return copy.validationFieldPrefix.main(translateValidatorMessage(mainVal[1], copy));

  const permVal = raw.match(/^权限声明不合规：(.+)$/su);
  if (permVal) return copy.validationFieldPrefix.permissions(translateValidatorMessage(permVal[1], copy));

  const surfVal = raw.match(/^能力类型声明不合规：(.+)$/su);
  if (surfVal) return copy.validationFieldPrefix.surfaces(translateValidatorMessage(surfVal[1], copy));

  const uiVal = raw.match(/^界面文件不合规：(.+)$/su);
  if (uiVal) return copy.validationFieldPrefix.pluginUi(translateValidatorMessage(uiVal[1], copy));

  const otherVal = raw.match(/^([A-Za-z0-9_.]+) 不合规：(.+)$/su);
  if (otherVal) return copy.validationFieldPrefix.other(otherVal[1], translateValidatorMessage(otherVal[2], copy));

  const hostMismatch = raw.match(/^这个插件与当前应用的内部接口不匹配，请用当前版本重新构建(?:（插件构建于 Neo (.+)）)?$/u);
  if (hostMismatch) return copy.internalHostMismatch(hostMismatch[1]);

  const depFailed = raw.match(/^插件依赖校验没通过：(.+)$/su);
  if (depFailed) return copy.dependencyCheckFailed(depFailed[1]);

  const unsignedSlot = raw.match(
    /^这个插件的来源未经验证，不能挂到 (.+)；手工导入的未签名插件只能使用 [a-z]+\.page 或 settings\.section$/u,
  );
  if (unsignedSlot) return copy.unsignedDisallowedSlot(unsignedSlot[1]);

  const parseFailed = raw.match(/^入口代码无法按 CommonJS 解析：(.+)$/su);
  if (parseFailed) return copy.entryParseFailed(parseFailed[1]);

  const unauthGlobal = raw.match(/^入口代码使用了未授权的全局对象 (.+)$/u);
  if (unauthGlobal) return copy.unauthorizedGlobal(unauthGlobal[1]);

  const sandboxFailed = raw.match(/^沙箱校验没通过：(.+)$/su);
  if (sandboxFailed) return copy.sandboxCheckFailed(translateProbeInner(sandboxFailed[1], copy));

  const bundledInstalled = raw.match(/^(.+) 插件已经安装$/u);
  if (bundledInstalled) return copy.bundledAlreadyInstalled(bundledInstalled[1]);

  const bundledActivate = raw.match(/^(.+) 插件激活失败$/u);
  if (bundledActivate) return copy.bundledActivateFailed(bundledActivate[1]);

  const bundledNotInst = raw.match(/^(.+) 插件尚未安装$/u);
  if (bundledNotInst) return copy.bundledNotInstalled(bundledNotInst[1]);

  const bundledUninstall = raw.match(/^(.+) 插件运行时卸载失败$/u);
  if (bundledUninstall) return copy.bundledRuntimeUninstallFailed(bundledUninstall[1]);

  return raw;
}

const UNSIGNED_SLOT_ZH_RE =
  /^这个插件的来源未经验证，不能挂到 (.+)；手工导入的未签名插件只能使用 [a-z]+\.page 或 settings\.section$/u;

export function resolvePluginImportError(raw: string, language: Language): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;

  if (ZH_STATIC_ERROR_TO_CODE.has(trimmed) || UNSIGNED_SLOT_ZH_RE.test(trimmed) || !trimmed.includes('；')) {
    return resolveSingleImportError(trimmed, language);
  }

  const copy = language === 'en' ? EN_COPY : ZH_COPY;
  const parts = trimmed.split('；');
  const translated = parts.map((part) => resolveSingleImportError(part, language));
  const changed = translated.some((item, index) => item !== parts[index]);
  return changed ? translated.join(copy.validationJoiner) : trimmed;
}
