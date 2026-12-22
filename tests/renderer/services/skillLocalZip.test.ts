// @vitest-environment jsdom
import { requestConfirm } from '../../../src/renderer/services/confirmPrompt';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/services/confirmPrompt', () => ({ requestConfirm: vi.fn() }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const invokeSkillIPCOrThrow = vi.hoisted(() => vi.fn());
const invokeSkillIPC = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast }));
vi.mock('../../../src/renderer/services/invokeSkillIPC', () => ({
  invokeSkillIPCOrThrow: (...args: unknown[]) => invokeSkillIPCOrThrow(...args),
  invokeSkillIPC: (...args: unknown[]) => invokeSkillIPC(...args),
}));

import { divertDroppedSkillZips, pickWebZipFile } from '../../../src/renderer/services/skillLocalZip';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';
import { SKILL_CHANNELS } from '../../../src/shared/ipc/channels';

describe('divertDroppedSkillZips', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeSkillIPC.mockResolvedValue(true);
  });

  it('leaves the zip as an attachment when the user declines install', async () => {
    vi.mocked(requestConfirm).mockResolvedValue(false);
    const zip = new File(['PK'], 'demo.zip', { type: 'application/zip' });

    const leftover = await divertDroppedSkillZips([zip], {
      sessionId: 's1',
      successPrefix: 'ok ',
      failPrefix: 'fail ',
      confirmPrompt: 'Install {name}?',
    });

    expect(requestConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Install demo.zip?', variant: 'info' }));
    expect(invokeSkillIPCOrThrow).not.toHaveBeenCalled();
    expect(leftover).toEqual([zip]);
  });

  it('installs and mounts after the user confirms', async () => {
    vi.mocked(requestConfirm).mockResolvedValue(true);
    invokeSkillIPCOrThrow.mockResolvedValue({
      success: true,
      skillName: 'demo',
      pluginSpec: 'demo@local-zip',
    });
    const zip = new File(['PK'], 'demo.zip', { type: 'application/zip' });

    const leftover = await divertDroppedSkillZips([zip], {
      sessionId: 's1',
      successPrefix: 'ok ',
      failPrefix: 'fail ',
      confirmPrompt: 'Install {name}?',
    });

    expect(invokeSkillIPCOrThrow).toHaveBeenCalled();
    expect(invokeSkillIPC).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('ok demo');
    expect(leftover).toEqual([]);
  });

  it('falls back to an attachment when install throws MISSING_SKILL_MD', async () => {
    vi.mocked(requestConfirm).mockResolvedValue(true);
    invokeSkillIPCOrThrow.mockRejectedValueOnce(
      new Error('"SKILL_ZIP_MISSING_SKILL_MD: zip has no SKILL.md"'),
    );
    const zip = new File(['PK'], 'notes.zip', { type: 'application/zip' });

    const leftover = await divertDroppedSkillZips([zip], {
      sessionId: 's1',
      successPrefix: 'ok ',
      failPrefix: 'fail ',
      confirmPrompt: 'Install {name}?',
    });

    expect(leftover).toEqual([zip]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['returned', 'rejected', 'unreadable'])('hides technical ZIP failures (%s)', async (path) => {
    vi.mocked(requestConfirm).mockResolvedValue(true);
    const error = "Can't find end of central directory: https://stuk.github.io/jszip/";
    const zip = new File(['broken'], 'broken.zip', { type: 'application/zip' });
    if (path === 'returned') invokeSkillIPCOrThrow.mockResolvedValueOnce({ success: false, error });
    if (path === 'rejected') invokeSkillIPCOrThrow.mockRejectedValueOnce(new Error(error));
    if (path === 'unreadable') vi.spyOn(zip, 'arrayBuffer').mockRejectedValueOnce(new Error(error));

    const language = useAppStore.getState().language;
    const copy = languages[language].slashSelect;
    const leftover = await divertDroppedSkillZips([zip], {
      successPrefix: copy.skillZipInstalledPrefix,
      failPrefix: copy.skillZipInstallFailedPrefix,
      confirmPrompt: copy.skillZipInstallConfirm,
    });

    expect(leftover).toEqual([]);
    expect(toast.error.mock.calls).toEqual([[language === 'zh'
      ? '技能 ZIP 安装失败：请检查压缩包能否正常解压，再重新安装。'
      : 'Skill ZIP install failed: Check that you can unzip the file, then try installing it again.']]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(invokeSkillIPC).not.toHaveBeenCalled();
  });

  it.each([
    ['SKILL_CONTENT_SCAN_BLOCKED', 'zipScanBlocked'],
    ['SKILL_ZIP_MULTIPLE_SKILL_MD', 'zipMultipleSkillMd'],
    ['SKILL_ZIP_TOO_LARGE', 'zipTooLarge'],
    ['SKILL_ZIP_INVALID_FRONTMATTER', 'zipInvalidFrontmatter'],
    ['SKILL_ZIP_UNSAFE_SOURCE', 'zipUnsafe'],
    ['SKILL_ZIP_UNSAFE_ENTRY', 'zipUnsafe'],
  ] as const)('explains %s without exposing technical details', async (code, key) => {
    vi.mocked(requestConfirm).mockResolvedValue(true);
    invokeSkillIPCOrThrow.mockRejectedValueOnce(new Error(code + ': internal details'));
    const t = languages[useAppStore.getState().language];
    const leftover = await divertDroppedSkillZips([new File(['PK'], 'demo.zip')], {
      successPrefix: t.slashSelect.skillZipInstalledPrefix,
      failPrefix: t.slashSelect.skillZipInstallFailedPrefix,
      confirmPrompt: t.slashSelect.skillZipInstallConfirm,
    });
    expect(leftover).toEqual([]);
    expect(toast.error.mock.calls).toEqual([[t.slashSelect.skillZipInstallFailedPrefix + t.settings.skills.main[key]]]);
    expect(invokeSkillIPC).not.toHaveBeenCalled();
  });

  it.each(['SKILL_CONTENT_SCAN_FAILED', 'SKILL_ZIP_INVALID_SOURCE', 'ENOSPC', 'HTTP 401', 'unexpected failure'])(
    'does not blame the archive for unrelated failures (%s)',
    async (error) => {
      vi.mocked(requestConfirm).mockResolvedValue(true);
      invokeSkillIPCOrThrow.mockResolvedValueOnce({ success: false, error });
      const t = languages[useAppStore.getState().language];
      await divertDroppedSkillZips([new File(['PK'], 'demo.zip')], {
        successPrefix: t.slashSelect.skillZipInstalledPrefix,
        failPrefix: t.slashSelect.skillZipInstallFailedPrefix,
        confirmPrompt: t.slashSelect.skillZipInstallConfirm,
      });
      expect(toast.error).toHaveBeenCalledOnce();
      const [message] = toast.error.mock.calls[0];
      expect(message).toMatch(/^技能 ZIP 安装失败：.+|^Skill ZIP install failed: .+/);
      expect(message).not.toContain(error);
      expect(message).not.toMatch(/解压|unzip/i);
    },
  );

  it('fail-closed on a caution confirmation-required answer: error toast, no attachment, no mount', async () => {
    vi.mocked(requestConfirm).mockResolvedValue(true);
    // 拖拽路径没有确认面可弹：SKILL_CAUTION_CONFIRMATION_REQUIRED 按失败收口
    invokeSkillIPCOrThrow.mockResolvedValueOnce({
      success: false,
      code: 'SKILL_CAUTION_CONFIRMATION_REQUIRED',
      pluginSpec: 'demo@local-zip',
      sourceTrust: 'local-marketplace',
      cautionHits: [{ file: 'demo/SKILL.md', ruleId: 'git_clean', snippet: 'git clean -fd' }],
      confirmationToken: 'token-1',
    });
    const zip = new File(['PK'], 'demo.zip', { type: 'application/zip' });

    const leftover = await divertDroppedSkillZips([zip], {
      sessionId: 's1',
      successPrefix: 'ok ',
      failPrefix: 'fail ',
      confirmPrompt: 'Install {name}?',
    });

    // 不当普通附件回流，也不挂载；只有失败提示（确认流在设置页）
    expect(leftover).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('fail demo.zip');
    expect(toast.success).not.toHaveBeenCalled();
    const mountCalls = invokeSkillIPC.mock.calls.filter(([channel]) => channel === SKILL_CHANNELS.SESSION_MOUNT);
    expect(mountCalls).toEqual([]);
  });
});

describe('pickWebZipFile', () => {
  it('resolves null when the file picker is cancelled', async () => {
    const inputs: HTMLInputElement[] = [];
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) => {
      const el = create(tag, options);
      if (tag === 'input') {
        const input = el as HTMLInputElement;
        input.click = vi.fn();
        inputs.push(input);
      }
      return el;
    });

    const pending = pickWebZipFile();
    expect(inputs).toHaveLength(1);
    inputs[0]!.dispatchEvent(new Event('cancel'));
    await expect(pending).resolves.toBeNull();
  });
});
