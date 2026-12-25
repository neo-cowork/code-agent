// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapabilityPackagePreview } from '../../../src/shared/contract/capabilityPackage';
import {
  resolvePluginImportError,
  resolvePluginSandboxSummary,
} from '../../../src/renderer/i18n/pluginImportCopy';
import { PluginInstallDisclosure } from '../../../src/renderer/components/features/settings/tabs/PluginInstallDisclosure';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: invokeMock },
}));

import { PluginApprovalOverlay } from '../../../src/renderer/slots/PluginApprovalOverlay';

const CJK_RE = /[\u4e00-\u9fff]/u;

function makePreview(sandbox: CapabilityPackagePreview['sandbox']): CapabilityPackagePreview {
  return {
    token: 'tok-1',
    id: 'reading-list',
    packageId: '1.0.0-abc',
    mode: 'run',
    approvalRequired: true,
    name: 'Reading list',
    version: '1.0.0',
    description: 'Save articles and notes to read later.',
    permissions: [],
    toolNames: [],
    surface: 'ui',
    sourceKind: 'directory',
    sourceLabel: 'reading-list-plugin',
    sourceTrust: { level: 'unsigned', reason: '插件包没有签名，来源未经验证' },
    requestedUiSlots: ['settings.section'],
    sandbox,
    expiresAt: Date.now() + 60_000,
  };
}

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  useAppStore.setState({ language: 'zh' });
});

describe('G1: PluginInstallDisclosure sandbox summary localization', () => {
  const SUMMARY_CASES: ReadonlyArray<{
    name: string;
    sandbox: CapabilityPackagePreview['sandbox'];
    expectedZh: string;
    expectedEnContains: string;
  }> = [
    {
      name: 'internal-feature (with code)',
      sandbox: { passed: true, summary: '装入前检查已完成，内建插件界面声明可读取', summaryCode: 'internal-feature' },
      expectedZh: '装入前检查已完成，内建插件界面声明可读取',
      expectedEnContains: 'built-in plugin interface declaration',
    },
    {
      name: 'ui (with code)',
      sandbox: { passed: true, summary: '装入前检查已完成，插件申请的显示位置可读取', summaryCode: 'ui' },
      expectedZh: '装入前检查已完成，插件申请的显示位置可读取',
      expectedEnContains: 'requested display areas',
    },
    {
      name: 'tools (plural, with code)',
      sandbox: { passed: true, summary: '装入前检查已完成，发现 3 个工具', summaryCode: 'tools', toolCount: 3 },
      expectedZh: '装入前检查已完成，发现 3 个工具',
      expectedEnContains: 'discovered 3 tools',
    },
    {
      name: 'tools (singular, legacy summary without code)',
      sandbox: { passed: true, summary: '装入前检查已完成，发现 1 个工具' },
      expectedZh: '装入前检查已完成，发现 1 个工具',
      expectedEnContains: 'discovered 1 tool.',
    },
    {
      name: 'generic pending approval',
      sandbox: { passed: true, summary: '装入前检查已完成', summaryCode: 'generic' },
      expectedZh: '装入前检查已完成',
      expectedEnContains: 'Pre-install check passed.',
    },
    {
      name: 'bundled plugin',
      sandbox: { passed: true, summary: '随 Neo 发货的内建插件已通过完整性校验', summaryCode: 'bundled' },
      expectedZh: '随 Neo 发货的内建插件已通过完整性校验',
      expectedEnContains: 'integrity verification',
    },
  ];

  it.each(SUMMARY_CASES)('renders $name in zh (exact) and en (no CJK) through PluginInstallDisclosure', ({
    sandbox,
    expectedZh,
    expectedEnContains,
  }) => {
    useAppStore.setState({ language: 'zh' });
    const { rerender } = render(
      <PluginInstallDisclosure
        busy={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        preview={makePreview(sandbox)}
        text={zh.settings.plugins.manualImport}
      />,
    );
    expect(screen.getByText(expectedZh)).toBeTruthy();

    useAppStore.setState({ language: 'en' });
    rerender(
      <PluginInstallDisclosure
        busy={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        preview={makePreview(sandbox)}
        text={en.settings.plugins.manualImport}
      />,
    );
    const enEl = screen.getByText((content) => content.includes(expectedEnContains));
    expect(enEl.textContent).not.toMatch(CJK_RE);
  });

  it('keeps unknown sandbox summary unchanged in both languages', () => {
    const unknown = { passed: true as const, summary: 'Custom verifier notice 99' };
    expect(resolvePluginSandboxSummary(unknown, 'zh')).toBe('Custom verifier notice 99');
    expect(resolvePluginSandboxSummary(unknown, 'en')).toBe('Custom verifier notice 99');
  });
});

describe('G2: Plugin import refusal error localization', () => {
  const IMPORT_ERRORS: ReadonlyArray<readonly [string, string[]]> = [
    // capabilityPackage.ipc.ts
    ['当前没有可用窗口', ['window']],
    ['没有收到可导入的插件路径', ['path']],
    ['只允许安装 Neo 内置插件', ['built-in']],
    ['插件确认来源无效或已过期', ['confirmation', 'expired']],
    ['插件授权请求无效或已过期', ['approval', 'expired']],
    ['只允许卸载 Neo 内置或本机导入的插件', ['uninstalled']],
    // manualCapabilityPackageService.ts manifest & staging
    ['插件里找不到 plugin.json、manifest.json 或 package.json', ['plugin.json', 'manifest.json', 'package.json']],
    ['清单内容必须是 JSON 对象', ['JSON object']],
    ['插件清单 plugin.json 不是合法 JSON', ['plugin.json', 'valid JSON']],
    ['插件缺少清单文件', ['manifest file']],
    ['插件清单缺少能力 ID（id）', ['id']],
    ['插件清单缺少能力名称（name）', ['name']],
    ['插件清单缺少能力说明（description）', ['description']],
    ['插件清单缺少版本号（version）', ['version']],
    ['插件清单缺少入口文件（main）', ['main']],
    ['能力 ID 只能用小写字母、数字、点、下划线和短横线，最长 64 个字符', ['64']],
    ['版本号需使用 1.2.3 这样的格式', ['1.2.3']],
    ['依赖声明不合规：invalid range', ['invalid range']],
    ['能力声明不合规：bad tag', ['bad tag']],
    ['插件清单必须声明 permissions 权限列表，可以是空数组', ['permissions']],
    ['插件只能声明一个 surface', ['one surface']],
    ['内部插件必须声明 distribution=internal 且 adminOnly=true', ['distribution="internal"', 'adminOnly=true']],
    ['插件的 surfaces 只能声明 tools 或 ui；内部插件可声明 internal-feature', ['tools', 'ui', 'internal-feature']],
    ['选择的插件已经不存在', ['no longer exists']],
    ['插件超过 50 MB，已拒绝', ['50 MB']],
    ['请选择插件目录、清单文件或 .zip 文件', ['.zip']],
    ['插件清单无法读取', ['manifest']],
    ['这个插件只能由管理员安装', ['administrator']],
    // internalFeatureContract.ts
    ['这个插件与当前应用的内部接口不匹配，请用当前版本重新构建（插件构建于 Neo 1.4.0）', ['1.4.0']],
    ['这个插件与当前应用的内部接口不匹配，请用当前版本重新构建', ['rebuild']],
    ['这个插件的界面版本与当前应用不匹配，请重新安装', ['reinstall']],
    // dependency & trust
    ['插件依赖校验没通过：missing dep foo', ['missing dep foo']],
    ['这个插件的来源未经验证，不能挂到 hub.tab；手工导入的未签名插件只能使用 workspace.page 或 settings.section', ['hub.tab', 'settings section']],
    ['插件签名文件无效，无法确认发布来源，请从插件市场重新下载', ['signature file']],
    ['插件签名无效，无法确认发布来源，请从插件市场重新下载', ['signature is invalid']],
    ['插件签名与插件身份不一致，请从插件市场重新下载', ['ID']],
    ['插件内容与签名不一致，可能已被篡改，请从插件市场重新下载', ['modified']],
    ['这个插件的发布者已被吊销，插件已停止装载，请联系管理员', ['revoked']],
    // pluginValidator.ts + describeValidationError (single & joined with '；')
    ['入口文件不合规：\'main\' must stay inside the plugin directory', ['Invalid entry file', 'plugin directory']],
    ['权限声明不合规：Unknown permission', ['Invalid permissions declaration', 'Unknown permission']],
    ['能力类型声明不合规：申请 uiSlots 的插件必须在 surfaces 中包含 \'ui\'。', ['Invalid surface declaration', 'uiSlots']],
    ['界面文件不合规：插件界面文件不存在：dist/renderer/index.js', ['Invalid interface file', 'dist/renderer/index.js']],
    ['界面文件不合规：插件必须声明界面文件和兼容版本。', ['Invalid interface file']],
    ['界面文件不合规：插件必须声明界面兼容版本。', ['Invalid interface file']],
    ['界面文件不合规：插件界面文件必须位于插件目录内。', ['Invalid interface file', 'plugin directory']],
    ['uiSlots 不合规：插件申请的座位 "missing.seat" 不存在，请检查 uiSlots。', ['Invalid uiSlots', 'missing.seat']],
    ['uiSlots 不合规：插件重复申请了座位 "settings.section"。', ['settings.section']],
    ['uiSlots 不合规：插件当前来源不能申请座位 "hub.tab"。', ['hub.tab']],
    ['uiSlots 不合规：插件声明 ui surface 时，uiSlots 至少要申请一个座位。', ['uiSlots']],
    [
      '界面文件不合规：插件界面文件不存在：dist/renderer/index.js；uiSlots 不合规：插件申请的座位 "bad.slot" 不存在，请检查 uiSlots。',
      ['dist/renderer/index.js', 'bad.slot', '; '],
    ],
    // entry & sandbox probe
    ['入口代码超过 48 KB，已拒绝', ['48 KB']],
    ['当前只支持 CommonJS 插件，入口需使用 module.exports', ['module.exports']],
    ['入口代码无法按 CommonJS 解析：Unexpected token', ['Unexpected token']],
    ['入口代码不能直接加载模块；请只使用宿主提供的能力 API', ['capability API']],
    ['入口代码使用了未授权的全局对象 fetch', ['fetch']],
    ['沙箱校验没通过：插件没有注册工具', ['Sandbox check failed', 'tools']],
    ['沙箱校验没通过：插件没有注册任何工具', ['Sandbox check failed', 'tools']],
    ['沙箱校验没通过：入口探针没有返回工具清单', ['tool list']],
    ['沙箱校验没通过：入口必须导出 activate(api)', ['activate(api)']],
    ['沙箱校验没通过：fs.read 需要在 permissions 声明 filesystem', ['fs.read', 'filesystem']],
    ['沙箱校验没通过：registerTool 缺少工具名', ['registerTool']],
    ['沙箱校验没通过：工具 demo 缺少 execute', ['demo', 'execute']],
    ['沙箱校验没通过：registerToolModule 缺少工具名', ['registerToolModule']],
    ['沙箱校验没通过：工具 demo 缺少 createHandler', ['demo', 'createHandler']],
    ['沙箱校验没通过：插件探针不允许调用宿主原语', ['host primitives']],
    ['沙箱校验没通过：Unexpected probe crash', ['Sandbox check failed', 'Unexpected probe crash']],
    // confirm / bundled / versionRuntime
    ['找不到可安装的内置插件', ['Built-in plugin']],
    ['Computer Use 插件当前只支持 macOS', ['macOS']],
    ['Demo 插件已经安装', ['Demo', 'already installed']],
    ['导入确认已过期，请重新选择插件', ['expired']],
    ['Demo 插件激活失败', ['Demo', 'activate']],
    ['cua-driver 在当前平台不可用', ['cua-driver']],
    ['插件授权请求已过期', ['approval request', 'expired']],
    ['找不到待启动的插件版本', ['queued to start']],
    ['找不到这个插件版本', ['plugin version']],
    ['这个插件版本尚未获得授权', ['not been approved']],
    ['这个插件版本缺少有效清单', ['valid manifest']],
    ['插件启动失败', ['failed to start']],
    ['插件已写入磁盘，但运行时没有返回实例', ['runtime']],
    ['找不到插件版本记录', ['version record']],
    ['找不到可卸载的手动插件', ['uninstall']],
    ['插件运行时卸载失败', ['unload']],
    ['找不到可卸载的内置插件', ['built-in']],
    ['Demo 插件尚未安装', ['Demo', 'not installed']],
    ['Demo 插件运行时卸载失败', ['Demo', 'unload']],
  ];

  it.each(IMPORT_ERRORS)('translates "%s" to exact zh and CJK-free en preserving parameters', (zhRaw, expectedEnSnippets) => {
    expect(resolvePluginImportError(zhRaw, 'zh')).toBe(zhRaw);
    const enResult = resolvePluginImportError(zhRaw, 'en');
    expect(enResult).not.toMatch(CJK_RE);
    for (const snippet of expectedEnSnippets) {
      expect(enResult).toContain(snippet);
    }
  });

  it('keeps unknown refusal error messages unchanged in both languages', () => {
    const unknown = 'EACCES: permission denied, open /custom/file';
    expect(resolvePluginImportError(unknown, 'zh')).toBe(unknown);
    expect(resolvePluginImportError(unknown, 'en')).toBe(unknown);
  });

  it('PluginApprovalOverlay localizes host confirm refusal in en UI', async () => {
    useAppStore.setState({ language: 'en' });
    invokeMock.mockImplementation(async (channel: string) => {
      if (channel.includes('approval-list')) {
        return {
          success: true,
          data: [makePreview({ passed: true, summary: '装入前检查已完成，插件申请的显示位置可读取', summaryCode: 'ui' })],
        };
      }
      if (channel.includes('confirm')) {
        return { success: false, error: '导入确认已过期，请重新选择插件' };
      }
      return { success: true };
    });

    render(<PluginApprovalOverlay />);
    const confirmBtn = await screen.findByRole('button', { name: en.settings.plugins.manualImport.confirm });
    fireEvent.click(confirmBtn);

    const errBanner = await screen.findByText('Import confirmation has expired. Select the plugin again.');
    expect(errBanner.textContent).not.toMatch(CJK_RE);
  });
});
