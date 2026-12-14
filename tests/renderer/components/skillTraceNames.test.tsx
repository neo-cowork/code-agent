// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_CAPABILITY_IDS } from '../../../src/host/plugins/builtin/builtinCapabilityIds';
import { SkillActivityBanner } from '../../../src/renderer/components/features/chat/SkillActivityBanner';
import { formatSkillStatusText } from '../../../src/renderer/components/features/chat/MessageBubble/SkillStatusMessage';
import { TurnTimelineNodeRenderer } from '../../../src/renderer/components/features/chat/TraceTimelineNodes';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';

afterEach(cleanup);

describe.each(['zh', 'en'] as const)('skill trace %s', (language) => {
  const t = languages[language];
  beforeEach(() => { useAppStore.setState({ language, cloudUIStrings: null }); });

  describe.each([...BUILTIN_CAPABILITY_IDS, 'builtin.newThing', 'my-notes'] as const)('%s', (id) => {
    const activity = {
      summary: id,
      items: [{ skillId: id, label: id, action: 'triggered' as const, timestamp: 1 }],
    };
    const name = id === 'my-notes' ? id : id === 'builtin.newThing' ? undefined
      : t.capabilityPackages.builtinPlugins[id]?.name;
    const sentence = name ? t.toolStepHumanize.skill.replace('{skill}', name) : t.toolStepHumanize.skillFallback;

    function check(actual: string | null, expected: string) {
      if (id !== 'builtin.newThing') expect(name, `Missing display name for ${id}`).toBeTruthy();
      expect(actual).not.toContain('builtin.');
      expect(actual).toBe(expected);
    }

    it('SkillActivityBanner summary and expanded row', () => {
      const view = render(<SkillActivityBanner activity={activity} />);
      const button = view.getByRole('button');
      check(button.textContent, name ? `${name} · ${t.skillTimeline.triggered}` : sentence);
      fireEvent.click(button);
      check(view.getByText(name ?? t.turnSections.skills, { exact: true }).textContent, name ?? t.turnSections.skills);
      expect(view.container.textContent).not.toContain('builtin.');
    });

    it('TraceTimelineNodes pill', () => {
      const view = render(<TurnTimelineNodeRenderer node={{
        id: 'timeline', type: 'turn_timeline', content: '', timestamp: 1,
        turnTimeline: { id: 'timeline', kind: 'skill_activity', tone: 'neutral', timestamp: 1, skillActivity: activity },
      }} />);
      expect(view.container.textContent).not.toContain('builtin.');
      check(view.container.textContent, `${t.turnSections.skills}1${name ?? t.turnSections.skills}${t.skillTimeline.triggered}`);
    });

    it('SkillStatusMessage envelope', () => {
      check(formatSkillStatusText(
        `<command-message>Loading skill: ${id}</command-message><command-name>${id}</command-name>`, t, language,
      ), sentence);
    });

    it('humanizeToolStep Skill step', () => {
      check(humanizeToolStep('Skill', { skill: id }, t), sentence);
    });
  });
});
