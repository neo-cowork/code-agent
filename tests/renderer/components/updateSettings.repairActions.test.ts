import { expect, it } from 'vitest';
import type { DesktopShellDiagnostics, DesktopShellRepairAction } from '../../../src/shared/contract/desktopShell';
import { getDesktopShellDiagnosticRows } from '../../../src/renderer/components/features/settings/tabs/UpdateSettings.helpers';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const kinds = [
  'inspect-boot-diagnostics', 'clear-webserver-port', 'disable-hot-renderer',
  'rebuild-renderer-cache', 'rebuild-desktop-bundle',
] as const satisfies readonly DesktopShellRepairAction['kind'][];

const repairActions = kinds.map((kind) => ({ kind, label: 'host label', reason: 'not shown' }));
const diagnostics: DesktopShellDiagnostics = {
  schemaVersion: 1, generatedAt: '', app: { version: '1', mode: 'tauri', dataDir: '', webPort: 1, pid: 1 },
  boot: { stage: 'health-ready' }, webServer: { url: '', health: 'ok' }, renderer: null, resources: [],
  rendererBundle: null, runtimeAssets: null, issues: [],
  repairActions: [
    ...repairActions,
    // An older renderer can receive an action from a newer host.
    { kind: 'constructor' as DesktopShellRepairAction['kind'], label: 'Ask support', reason: 'not shown' },
  ],
};

it.each([
  { text: en.settings.update, expected: [
    'Review the startup report', 'Quit the program using the port', 'Use the interface included with the app',
    'Download the interface update again', 'Reinstall Agent Neo',
  ] },
  { text: zh.settings.update, expected: [
    '查看启动报告', '退出占用端口的程序', '使用安装包自带的界面', '重新下载界面更新', '重新安装 Agent Neo',
  ] },
])('shows all five repair labels with a host fallback for an unknown kind ($text.desktopShell.title)', ({ text, expected }) => {
  const rows = getDesktopShellDiagnosticRows(diagnostics, text);
  expect(rows).toContainEqual({
    label: text.desktopShell.diagnosticLabels.repairActions,
    value: [...expected, 'Ask support'].join(' · '),
  });
});
