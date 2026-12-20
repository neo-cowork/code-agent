// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { enSettingsCore } from '../../../src/renderer/i18n/enSettingsCore';
import { toast } from '../../../src/renderer/hooks/useToast';

const invoke = vi.hoisted(() => vi.fn());
const invokeDomain = vi.hoisted(() => vi.fn());

const isWebMode = vi.hoisted(() => vi.fn(() => false));
vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke, invokeDomain, on: vi.fn(), off: vi.fn() },
}));

import { GeneralSettings, resolvePermissionRulesBlur } from '../../../src/renderer/components/features/settings/tabs/GeneralSettings';
import { useAuthStore } from '../../../src/renderer/stores/authStore';

const invalidCopy = enSettingsCore.general.permissions.userRules.invalid;
const zhInvalid = zh.settings.general.permissions.userRules.invalid;

function setCalls(): unknown[][] {
  return invokeDomain.mock.calls.filter((call) => call[1] === 'set');
}

describe('permission rule blur decision', () => {
  it('does not hand an invalid line to persist, and does hand a valid set', () => {
    expect(resolvePermissionRulesBlur('allow', 'Read\nBash(', invalidCopy)).toEqual({
      ok: false,
      message: `Bash(: ${invalidCopy.malformed}`,
    });
    expect(resolvePermissionRulesBlur('allow', 'Bash(git *)\n\nRead\n', invalidCopy)).toEqual({
      ok: true,
      rules: ['Bash(git *)', 'Read'],
    });
  });

  it('states that allowing every Bash command is not permitted', () => {
    const decision = resolvePermissionRulesBlur('allow', 'Bash(*)', invalidCopy);
    expect(decision).toEqual({
      ok: false,
      message: `Bash(*): ${invalidCopy.allowAllBash}`,
    });
    expect(invalidCopy.allowAllBash).toContain('Allowing every Bash command is not permitted');
    expect(invalidCopy.allowAllBash).toContain('ask list');
    expect(zhInvalid.allowAllBash).toContain('不允许放行全部 Bash 命令');
    expect(zhInvalid.allowAllBash).toContain('询问列表');
  });
});

describe('GeneralSettings permission rule editor', () => {
  beforeEach(() => {
    invoke.mockReset();
    invokeDomain.mockReset();
    invoke.mockResolvedValue(undefined);
    useAuthStore.setState({ user: { id: 'test-admin', email: 'admin@test.dev', isAdmin: true } });
    invokeDomain.mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') {
        return Promise.resolve({
          permissions: {
            inheritance: 'strict-inherit',
            deny: [],
            ask: [],
            allow: ['Read'],
          },
        });
      }
      if (domain === IPC_DOMAINS.SETTINGS && action === 'getBudgetStatus') {
        return Promise.resolve({ scopes: { unattended: { currentCost: 0 } } });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function renderEditor(): Promise<HTMLTextAreaElement> {
    render(<GeneralSettings />);
    const allow = await screen.findByDisplayValue('Read');
    return allow as HTMLTextAreaElement;
  }

  it('renders look-ups ON by default for a non-admin and sends exactly the OFF patch', async () => {
    useAuthStore.setState({ user: { id: 'local-owner', email: 'owner@test.dev', isAdmin: false } });
    await renderEditor();
    const toggle = screen.getByRole('switch', { name: zh.settings.general.permissions.readOnlyLookups.title });
    const success = vi.spyOn(toast, 'success');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    await waitFor(() => expect(success).toHaveBeenCalledWith(zh.settings.general.permissions.readOnlyLookups.savedOff));
    expect(setCalls()).toEqual([[IPC_DOMAINS.SETTINGS, 'set', { permissions: { readOnlyProbePlan: false } }]]);
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(success).toHaveBeenCalledWith(zh.settings.general.permissions.readOnlyLookups.savedOn));
    expect(setCalls()[1]).toEqual([IPC_DOMAINS.SETTINGS, 'set', { permissions: { readOnlyProbePlan: true } }]);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('reverts the look-ups toggle and shows the existing error toast when saving fails', async () => {
    await renderEditor();
    const toggle = screen.getByRole('switch', { name: zh.settings.general.permissions.readOnlyLookups.title });
    const error = vi.spyOn(toast, 'error');
    const success = vi.spyOn(toast, 'success');
    invokeDomain.mockRejectedValueOnce(new Error('save unavailable'));

    fireEvent.click(toggle);

    await waitFor(() => expect(error).toHaveBeenCalledWith(zh.settings.general.permissions.saveFailedPrefix + 'save unavailable'));
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.hasAttribute('disabled')).toBe(false);
    expect(success).not.toHaveBeenCalled();
  });

  it('keeps an invalid line on screen and does not persist it, then persists a valid set', async () => {
    const allow = await renderEditor();
    const success = vi.spyOn(toast, 'success');

    fireEvent.change(allow, { target: { value: 'Bash(' } });
    fireEvent.blur(allow);

    expect(allow.value).toBe('Bash(');
    expect(screen.getByText(`Bash(: ${zhInvalid.malformed}`)).toBeTruthy();
    expect(setCalls()).toEqual([]);
    expect(success).not.toHaveBeenCalled();

    fireEvent.change(allow, { target: { value: 'Bash(git *)\nRead' } });
    fireEvent.blur(allow);

    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
        permissions: { allow: ['Bash(git *)', 'Read'] },
      });
    });
    expect(screen.queryByText(`Bash(: ${zhInvalid.malformed}`)).toBeNull();
    expect(allow.value).toBe('Bash(git *)\nRead');
  });

  it('shows the allow-all Bash reason and does not persist', async () => {
    const allow = await renderEditor();

    fireEvent.change(allow, { target: { value: 'Bash(*)' } });
    fireEvent.blur(allow);

    expect(allow.value).toBe('Bash(*)');
    expect(screen.getByText(`Bash(*): ${zhInvalid.allowAllBash}`)).toBeTruthy();
    expect(setCalls()).toEqual([]);
  });

  it('saves an admin-edited allow rule with exactly one set call and a success toast (N-PERMRULES-UI-FIX-ADMIN)', async () => {
    const allow = await renderEditor();
    const success = vi.spyOn(toast, 'success');

    fireEvent.change(allow, { target: { value: 'Bash(npm test)' } });
    fireEvent.blur(allow);

    await waitFor(() => {
      expect(success).toHaveBeenCalledTimes(1);
    });
    expect(setCalls()).toHaveLength(1);
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
      permissions: { allow: ['Bash(npm test)'] },
    });
    expect(success).toHaveBeenCalledWith(
      `直接允许${zh.settings.general.permissions.ruleSavedPrefix}1${zh.settings.general.permissions.ruleSavedSuffix}`,
    );
  });
});

describe('GeneralSettings Web rules for a non-admin', () => {
  const copy = zh.settings.general.permissions;
  beforeEach(() => {
    isWebMode.mockReturnValue(true);
    useAuthStore.setState({ user: { id: 'member', email: 'member@test.dev', isAdmin: false } });
    const permissions = { deny: ['Write(notes.md)'], ask: ['Read(notes.md)'], allow: ['Read(public.md)'] };
    invokeDomain.mockReset().mockImplementation(async (domain, action, patch) => {
      if (domain !== IPC_DOMAINS.SETTINGS) return;
      if (action === 'get') return { permissions: { ...permissions } };
      if (action === 'set') Object.assign(permissions, patch.permissions);
    });
  });

  afterEach(() => {
    cleanup();
    isWebMode.mockReturnValue(false);
    vi.restoreAllMocks();
  });

  it.each([
    ['deny', 'Write(notes.md)', 'Write(**/reminder.md)'],
    ['ask', 'Read(notes.md)', 'Read(private.md)'],
    ['allow', 'Read(public.md)', 'Read(summary.md)'],
  ] as const)('edits, saves, reloads and deletes Web %s rules', async (kind, initial, rule) => {
    const success = vi.spyOn(toast, 'success');
    const view = render(<GeneralSettings />);
    const input = await screen.findByDisplayValue<HTMLTextAreaElement>(initial);
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: rule } });
    fireEvent.blur(input);
    await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
    expect(setCalls()).toEqual([[IPC_DOMAINS.SETTINGS, 'set', { permissions: { [kind]: [rule] } }]]);

    view.unmount();
    const reload = render(<GeneralSettings />);
    const saved = await screen.findByDisplayValue<HTMLTextAreaElement>(rule);
    fireEvent.change(saved, { target: { value: '' } });
    fireEvent.blur(saved);
    await waitFor(() => expect(success).toHaveBeenCalledTimes(2));
    expect(setCalls()[1]).toEqual([IPC_DOMAINS.SETTINGS, 'set', { permissions: { [kind]: [] } }]);
    reload.unmount();
    render(<GeneralSettings />);
    await screen.findByDisplayValue(kind === 'deny' ? 'Read(notes.md)' : 'Write(notes.md)');
    expect(screen.queryByDisplayValue(rule)).toBeNull();
  });

  it('keeps both editors unavailable on a failed settings read and restores existing rules on retry', async () => {
    const original = invokeDomain.getMockImplementation()!;
    invokeDomain.mockImplementation(async (domain, action, patch) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') throw new Error('settings unavailable');
      return original(domain, action, patch);
    });
    render(<GeneralSettings />);
    const retry = await screen.findByRole('button', { name: zh.common.retry, hidden: true });
    expect(screen.queryByTestId('nl-rule-input')).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
    expect(setCalls()).toEqual([]);
    invokeDomain.mockImplementation(original);
    fireEvent.click(retry);
    await screen.findByDisplayValue('Write(notes.md)');
    expect(screen.getByTestId('nl-saved-rules').textContent).toContain('Write(notes.md)');
  });

  it('normalizes a committed edit and retains a newer draft while a save is pending', async () => {
    render(<GeneralSettings />);
    const deny = await screen.findByDisplayValue<HTMLTextAreaElement>('Write(notes.md)');
    fireEvent.change(deny, { target: { value: '  Write(summary.md)\n' } });
    fireEvent.blur(deny);
    await waitFor(() => expect(deny.value).toBe('Write(summary.md)'));
    let finish!: () => void;
    invokeDomain.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    fireEvent.change(deny, { target: { value: 'Write(private.md)' } });
    fireEvent.blur(deny);
    fireEvent.change(deny, { target: { value: 'Write(next.md)' } });
    finish();
    await waitFor(() => expect(screen.getByTestId('nl-saved-rules').textContent).toContain('Write(private.md)'));
    expect(deny.value).toBe('Write(next.md)');
  });

  it('updates the saved list in place for every Web edit and deletion without losing drafts', async () => {
    render(<GeneralSettings />);
    const saved = () => Array.from(screen.getByTestId('nl-saved-rules').querySelectorAll('code'), node => node.textContent);
    const initial = ['Write(notes.md)', 'Read(notes.md)', 'Read(public.md)'];
    const rules = ['Write(**/reminder.md)', 'Read(private.md)', 'Read(summary.md)'];
    const inputs = await Promise.all(initial.map(value => screen.findByDisplayValue<HTMLTextAreaElement>(value)));
    const sentence = await screen.findByTestId<HTMLInputElement>('nl-rule-input');
    fireEvent.change(sentence, { target: { value: 'Ask before posting' } });
    const success = vi.spyOn(toast, 'success');
    await waitFor(() => expect(saved()).toEqual(initial));

    for (const [index, input] of inputs.entries()) {
      fireEvent.change(input, { target: { value: rules[index] } });
      fireEvent.blur(input);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(index + 1));
      expect(saved()).toEqual([...rules.slice(0, index + 1), ...initial.slice(index + 1)]);
    }

    const error = vi.spyOn(toast, 'error');
    fireEvent.change(inputs[2], { target: { value: 'Bash(*)' } });
    fireEvent.blur(inputs[2]);
    expect(saved()).toEqual(rules);
    invokeDomain.mockRejectedValueOnce(new Error('save unavailable'));
    fireEvent.change(inputs[1], { target: { value: 'Read(other.md)' } });
    fireEvent.blur(inputs[1]);
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(saved()).toEqual(rules);
    expect(success).toHaveBeenCalledTimes(3);

    for (const [index, input] of inputs.entries()) {
      fireEvent.change(input, { target: { value: '' } });
      fireEvent.blur(input);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(index + 4));
      expect(saved()).toEqual(rules.slice(index + 1));
      if (index === 0) {
        expect(inputs[1].value).toBe('Read(other.md)');
        expect(inputs[2].value).toBe('Bash(*)');
      }
    }
    expect(screen.getByDisplayValue('Ask before posting')).toBe(sentence);
  });

  it('rejects Bash(*) inline on Web without saving or reporting success', async () => {
    render(<GeneralSettings />);
    const allow = await screen.findByDisplayValue('Read(public.md)');
    const success = vi.spyOn(toast, 'success');
    fireEvent.change(allow, { target: { value: 'Bash(*)' } });
    fireEvent.blur(allow);
    expect(screen.getByText(`Bash(*): ${zhInvalid.allowAllBash}`)).toBeTruthy();
    expect(setCalls()).toEqual([]);
    expect(success).not.toHaveBeenCalled();
  });

  it('shows the Web save error without a success toast on rejection', async () => {
    render(<GeneralSettings />);
    const deny = await screen.findByDisplayValue('Write(notes.md)');
    const error = vi.spyOn(toast, 'error');
    const success = vi.spyOn(toast, 'success');
    invokeDomain.mockRejectedValueOnce(new Error('save unavailable'));
    fireEvent.change(deny, { target: { value: '' } });
    fireEvent.blur(deny);
    await waitFor(() => expect(error).toHaveBeenCalledWith(copy.saveFailedPrefix + 'save unavailable'));
    expect(success).not.toHaveBeenCalled();
  });
});
