// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedSkill } from '../../../src/shared/contract/agentSkill';
import { CronAgentActionFields } from '../../../src/renderer/components/features/cron/CronAgentActionFields';
import { CronPersonalSkillFields } from '../../../src/renderer/components/features/cron/CronPersonalSkillFields';
import { CronRunsOnSelector } from '../../../src/renderer/components/features/cron/CronRunsOnSelector';
import { createDefaultCronJobDraft, type CronJobDraft } from '../../../src/renderer/components/features/cron/types';
import { useSkillStore } from '../../../src/renderer/stores/skillStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

function Harness({ selected = [], runsOn = 'local' }: { selected?: string[]; runsOn?: CronJobDraft['runsOn'] }) {
  const [draft, setDraft] = useState(() => ({ ...createDefaultCronJobDraft(), agentAllowedPersonalSkillIds: selected }));
  return <CronPersonalSkillFields draft={draft} runsOn={runsOn} setField={(key, value) => setDraft((prev) => ({ ...prev, [key]: value }))} />;
}

function AgentForm() {
  const [draft, setDraft] = useState<CronJobDraft>(() => ({ ...createDefaultCronJobDraft(), runsOn: 'cloud' }));
  const setField = <K extends keyof CronJobDraft>(key: K, value: CronJobDraft[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };

  return (
    <>
      <CronRunsOnSelector value={draft.runsOn} onChange={(value) => setField('runsOn', value)} />
      <CronAgentActionFields draft={draft} setField={setField} errors={{}} />
    </>
  );
}

const locationCopy = [
  {
    language: 'zh',
    label: '允许本任务使用这些个人技能',
    cloudNotice: '个人技能安装在这台电脑上，云端任务无法使用。要使用它们，请把运行位置切回这台电脑。',
    cloudApproval: /不能做需要你确认的事/,
    localHint: '勾选后，这个任务运行时可以用它；它要执行的命令仍会请你批准',
    stillAsksApproval: /仍会请你批准/,
  },
  {
    language: 'en',
    label: 'Allow this task to use these personal skills',
    cloudNotice: "Personal skills are installed on this computer, so cloud runs can't use them. To use them, switch where the task runs back to this computer.",
    cloudApproval: /Can't do anything that needs your approval/,
    localHint: 'Selected skills can be used when this task runs. Commands they run still require your approval.',
    stillAsksApproval: /still .*approval/i,
  },
] as const;
const skills = [
  { name: 'wechat-local-query', description: '读取本地微信未读消息', source: 'user' },
  { name: 'second-personal', description: '另一个个人技能', source: 'user' },
  { name: 'docx', description: '内置文档技能', source: 'builtin' },
] as ParsedSkill[];
const originalFetch = useSkillStore.getState().fetchAvailableSkills;
afterEach(() => { cleanup(); useAppStore.setState({ language: 'zh' }); useSkillStore.setState({ availableSkills: [], fetchAvailableSkills: originalFetch }); });

describe('CronPersonalSkillFields', () => {
  it('fetches installed skills, shows only personal names/descriptions, defaults unchecked, selects and clears independently', async () => {
    const fetchAvailableSkills = vi.fn(async () => { useSkillStore.setState({ availableSkills: skills }); });
    useSkillStore.setState({ availableSkills: [], fetchAvailableSkills });
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    expect(fetchAvailableSkills).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('docx')).toBeNull();
    expect(screen.getByText('允许本任务使用这些个人技能')).toBeTruthy();
    expect(screen.getByText('勾选后，这个任务运行时可以用它；它要执行的命令仍会请你批准')).toBeTruthy();
    const first = screen.getByRole('checkbox', { name: /wechat-local-query/ }) as HTMLInputElement;
    const second = screen.getByRole('checkbox', { name: /second-personal/ }) as HTMLInputElement;
    expect(first.checked).toBe(false); expect(second.checked).toBe(false);
    fireEvent.click(first); expect(first.checked).toBe(true); expect(second.checked).toBe(false);
    fireEvent.click(first); expect(first.checked).toBe(false);
  });
  it('shows saved selection and English approval hint', () => {
    useAppStore.setState({ language: 'en' });
    useSkillStore.setState({ availableSkills: skills, fetchAvailableSkills: vi.fn(async () => undefined) });
    render(<Harness selected={['wechat-local-query']} />);
    expect((screen.getByRole('checkbox', { name: /wechat-local-query/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Allow this task to use these personal skills')).toBeTruthy();
    expect(screen.getByText('Selected skills can be used when this task runs. Commands they run still require your approval.')).toBeTruthy();
  });
  it.each(['zh', 'en'] as const)('shows an empty state with no empty checkbox area (%s)', (language) => {
    useAppStore.setState({ language });
    useSkillStore.setState({ availableSkills: [], fetchAvailableSkills: vi.fn(async () => undefined) });
    render(<Harness />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(language === 'zh' ? '你还没有安装个人技能' : 'You have not installed any personal skills yet')).toBeTruthy();
  });

  it.each(locationCopy)('shows only the cloud notice and restores local selections ($language)', ({
    language, label, cloudNotice, localHint, stillAsksApproval,
  }) => {
    useAppStore.setState({ language });
    useSkillStore.setState({ availableSkills: skills, fetchAvailableSkills: vi.fn(async () => undefined) });
    const { rerender } = render(<Harness selected={['wechat-local-query']} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /second-personal/ }));

    rerender(<Harness runsOn="cloud" />);
    expect(screen.getByRole('group', { name: label })).toBeTruthy();
    expect(screen.getByTestId('cron-personal-skills-cloud-notice').textContent).toBe(cloudNotice);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(localHint)).toBeNull();
    expect(screen.queryByText(stillAsksApproval)).toBeNull();

    rerender(<Harness runsOn="local" />);
    expect(screen.queryByTestId('cron-personal-skills-cloud-notice')).toBeNull();
    expect(screen.getByText(localHint)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /wechat-local-query/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: /second-personal/ }) as HTMLInputElement).checked).toBe(true);
  });

  it.each(locationCopy)('keeps the run-location card and Agent action skills copy consistent ($language)', ({
    language, cloudNotice, cloudApproval, localHint, stillAsksApproval,
  }) => {
    useAppStore.setState({ language });
    useSkillStore.setState({ availableSkills: skills, fetchAvailableSkills: vi.fn(async () => undefined) });
    render(<AgentForm />);

    const section = within(screen.getByTestId('cron-personal-skills'));
    const cloudCard = screen.getByTestId('cron-runs-on-cloud');
    expect(within(cloudCard).getByText(cloudApproval)).toBeTruthy();
    expect(section.queryByText(stillAsksApproval)).toBeNull();
    expect(section.getByText(cloudNotice)).toBeTruthy();
    expect(section.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByTestId('cron-runs-on-local'));
    expect(section.getByText(localHint)).toBeTruthy();
    expect(section.queryByText(cloudNotice)).toBeNull();
    expect(section.getAllByRole('checkbox')).toHaveLength(2);
  });
});
