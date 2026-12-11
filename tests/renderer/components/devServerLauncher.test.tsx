// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameworkDetectionReason, FrameworkDetectionResult } from '@shared/livePreview/devServer';
import { IPC_DOMAINS } from '@shared/ipc';
import { DevServerLauncher } from '../../../src/renderer/components/LivePreview/DevServerLauncher';
import { invokeDomain } from '../../../src/renderer/services/ipcService';
import { pickNativeDirectory } from '../../../src/renderer/services/tauriPluginFacade';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { isTauriMode, isWebMode } from '../../../src/renderer/utils/platform';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  invokeDomain: vi.fn(),
  default: { invoke: vi.fn() },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ pickNativeDirectory: vi.fn() }));
vi.mock('../../../src/renderer/utils/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/renderer/utils/platform')>(),
  isTauriMode: vi.fn(),
  isWebMode: vi.fn(),
}));

const domain = vi.mocked(invokeDomain);
const nativePicker = vi.mocked(pickNativeDirectory);
const projectPath = '/examples/每周报告';
const sessionId = 'preview-session';
const url = 'http://localhost:5173/';
const logLine = '  服务已监听 http://localhost:5173/  ';
const supported = {
  framework: 'vite',
  packageManager: 'npm',
  devScript: 'vite --mode 每周报告',
  supported: true,
} satisfies FrameworkDetectionResult;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const locales = {
  en: {
    title: 'Start Live Preview',
    folder: 'Project folder',
    placeholder: 'Choose a project folder…',
    choose: 'Choose Folder',
    cancel: 'Cancel',
    close: 'Close',
    start: 'Start',
    ready: 'Ready',
    detecting: 'Checking project…',
    starting: 'Starting preview…',
    waiting: 'Waiting for logs…',
    logs: 'Preview logs',
    noLogs: 'No logs yet',
    unknown: 'Unknown framework',
    pickerTitle: 'Choose a project folder',
    pathPrompt: 'Enter the full path to the project folder',
    pickError: 'Could not open the folder picker. Try again.',
    detectError: 'Could not check the project. Make sure the folder is readable, then choose it again.',
    startError: 'Could not start the preview. Check that the project runs locally, then try again.',
    readyError: 'The preview did not become ready. Check the logs, fix any errors, and try again.',
  },
  zh: {
    title: '启动实时预览',
    folder: '项目文件夹',
    placeholder: '请选择项目文件夹…',
    choose: '选择文件夹',
    cancel: '取消',
    close: '关闭',
    start: '启动',
    ready: '已就绪',
    detecting: '正在检查项目…',
    starting: '正在启动预览…',
    waiting: '正在等待日志…',
    logs: '预览日志',
    noLogs: '暂无日志',
    unknown: '未知框架',
    pickerTitle: '选择项目文件夹',
    pathPrompt: '请输入项目文件夹的完整路径',
    pickError: '无法打开文件夹选择器。请重试。',
    detectError: '无法检查这个项目。请确认文件夹可读，再重新选择。',
    startError: '无法启动预览。请检查项目能否在本地运行，然后重试。',
    readyError: '预览启动后未能就绪。请查看日志，解决问题后重试。',
  },
};

const reasons = [
  {
    reasonCode: 'directory-not-found',
    framework: 'unknown',
    en: 'This folder could not be found. Choose an existing project folder.',
    zh: '找不到这个文件夹。请选择一个存在的项目文件夹。',
  },
  {
    reasonCode: 'package-json-unavailable',
    framework: 'unknown',
    en: 'Could not read package.json. Choose a project folder with a valid package.json.',
    zh: '无法读取 package.json。请选择包含有效 package.json 的项目文件夹。',
  },
  {
    reasonCode: 'next-not-supported',
    framework: 'next',
    en: 'Next.js projects cannot be previewed automatically yet. Choose a Vite or Create React App project.',
    zh: '暂不支持自动预览 Next.js 项目。请改选 Vite 或 Create React App 项目。',
  },
  {
    reasonCode: 'unknown-framework',
    framework: 'unknown',
    en: 'The project framework could not be identified. Choose a Vite or Create React App project.',
    zh: '无法识别这个项目的框架。请选择 Vite 或 Create React App 项目。',
  },
  {
    reasonCode: 'missing-start-script',
    framework: 'vite',
    en: 'The project is missing a startup script. Add a dev or start script to package.json, then choose the folder again.',
    zh: '项目缺少启动脚本。请在 package.json 中添加 dev 或 start 脚本后重新选择文件夹。',
  },
] satisfies Array<Record<'en' | 'zh', string> & {
  reasonCode: FrameworkDetectionReason;
  framework: FrameworkDetectionResult['framework'];
}>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isWebMode).mockReturnValue(true);
  vi.spyOn(window, 'prompt').mockReturnValue(projectPath);
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  useAppStore.setState(useAppStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  useAppStore.setState(useAppStore.getInitialState(), true);
});

it('does not render the closed launcher', () => {
  const { container } = render(<DevServerLauncher />);
  expect(container.innerHTML).toBe('');
});

describe.each(['en', 'zh'] as const)('DevServerLauncher [%s]', (language) => {
  const copy = locales[language];
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name, exact: true });
  const pick = () => fireEvent.click(button(copy.choose));
  const start = () => fireEvent.click(button(copy.start));

  beforeEach(() => {
    useAppStore.getState().setLanguage(language);
    useAppStore.getState().openDevServerLauncher();
    render(<DevServerLauncher />);
  });

  it('renders the localized open dialog and disabled Start', () => {
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe(copy.title);
    expect(dialog.getAttribute('aria-label')).toBe(copy.title);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const field = within(dialog).getByLabelText<HTMLInputElement>(copy.folder);
    expect(field.placeholder).toBe(copy.placeholder);
    expect(button(copy.choose).disabled).toBe(false);
    expect(button(copy.cancel).disabled).toBe(false);
    expect(button(copy.close).disabled).toBe(false);
    expect(button(copy.start).disabled).toBe(true);
  });

  it('uses the localized web prompt and leaves the dialog open when it is cancelled', async () => {
    vi.mocked(window.prompt).mockReturnValueOnce(null);
    await act(async () => { pick(); });
    expect(window.prompt).toHaveBeenCalledWith(copy.pathPrompt, '');
    expect(domain).not.toHaveBeenCalled();
    expect(button(copy.start).disabled).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('uses the localized native picker title', async () => {
    vi.mocked(isTauriMode).mockReturnValue(true);
    vi.mocked(isWebMode).mockReturnValue(false);
    nativePicker.mockResolvedValueOnce(null);
    await act(async () => { pick(); });
    expect(nativePicker).toHaveBeenCalledWith({ title: copy.pickerTitle });
    expect(window.prompt).not.toHaveBeenCalled();
    expect(domain).not.toHaveBeenCalled();
  });

  it.each(reasons)('explains $reasonCode and disables Start', async ({ reasonCode, framework, ...messages }) => {
    domain.mockResolvedValueOnce({
      framework, packageManager: 'npm', devScript: null, supported: false, reasonCode,
    } satisfies FrameworkDetectionResult);
    pick();
    expect(await screen.findByText(messages[language])).toBeTruthy();
    expect(screen.getByTestId('dev-server-launcher-detection').textContent).not.toContain(reasonCode);
    if (framework === 'unknown') expect(screen.getByText(copy.unknown)).toBeTruthy();
    expect(button(copy.start).disabled).toBe(true);
  });

  it.each([
    ['pick', '文件夹选择异常', copy.pickError],
    ['detect', '框架探测异常', copy.detectError],
    ['start', '应用启动异常', copy.startError],
    ['ready', '等待预览就绪超时', copy.readyError],
  ] as const)('summarizes %s failures without exposing the exception', async (stage, raw, expected) => {
    const error = new Error(raw);
    if (stage === 'pick') {
      vi.mocked(isTauriMode).mockReturnValue(true);
      nativePicker.mockRejectedValueOnce(error);
    } else if (stage === 'detect') {
      domain.mockRejectedValueOnce(error);
    } else {
      domain.mockResolvedValueOnce(supported);
      if (stage === 'start') {
        domain.mockRejectedValueOnce(error);
      } else {
        domain.mockResolvedValueOnce({ sessionId }).mockRejectedValueOnce(error)
          .mockResolvedValueOnce([{ ts: 1, stream: 'stderr', line: logLine }]);
      }
    }

    pick();
    if (stage === 'start' || stage === 'ready') {
      await waitFor(() => expect(button(copy.start).disabled).toBe(false));
      start();
    }

    expect(await screen.findByTestId('dev-server-launcher-error')).toHaveProperty('textContent', expected);
    expect(screen.getByRole('dialog').textContent).not.toContain(raw);
    expect(screen.getByText(copy.logs)).toBeTruthy();
    if (stage === 'ready') {
      expect(screen.getByTestId('dev-server-launcher-logs').textContent).toBe(logLine);
    } else {
      expect(screen.getByText(copy.noLogs)).toBeTruthy();
    }
  });

  it('shows progress and hands off a ready project to the live preview tab', async () => {
    const detection = deferred<FrameworkDetectionResult>();
    const ready = deferred<{ url: string }>();
    domain.mockReturnValueOnce(detection.promise).mockResolvedValueOnce({ sessionId }).mockReturnValueOnce(ready.promise);
    pick();
    expect(await screen.findByText(copy.detecting)).toBeTruthy();
    expect(button(copy.choose).disabled).toBe(true);
    expect(button(copy.start).disabled).toBe(true);
    await act(async () => { detection.resolve(supported); });
    expect(screen.getByLabelText<HTMLInputElement>(copy.folder).value).toBe(projectPath);
    expect(screen.getByText(supported.devScript)).toBeTruthy();
    start();
    expect(screen.getByText(copy.starting)).toBeTruthy();
    expect(screen.getByText(copy.waiting)).toBeTruthy();
    expect(button(copy.start).disabled).toBe(true);
    await act(async () => { ready.resolve({ url }); });
    expect(button(copy.ready).disabled).toBe(true);
    expect(useAppStore.getState().previewTabs).toEqual([
      expect.objectContaining({ kind: 'liveDev', path: url, devServerSessionId: sessionId }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stops a failed session when the user cancels the launcher', async () => {
    domain.mockResolvedValueOnce(supported).mockResolvedValueOnce({ sessionId })
      .mockRejectedValueOnce(new Error('等待超时')).mockResolvedValueOnce([]).mockResolvedValueOnce(undefined);
    pick();
    await waitFor(() => expect(button(copy.start).disabled).toBe(false));
    start();
    await screen.findByText(copy.readyError);
    fireEvent.click(button(copy.cancel));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(domain).toHaveBeenLastCalledWith(IPC_DOMAINS.LIVE_PREVIEW, 'stopDevServer', { sessionId });
    expect(useAppStore.getState().previewTabs).toEqual([]);
  });
});
