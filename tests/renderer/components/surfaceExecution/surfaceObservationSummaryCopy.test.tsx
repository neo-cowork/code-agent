// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SurfaceSemanticTimeline } from '../../../../src/renderer/components/features/surfaceExecution/SurfaceSemanticTimeline';
import { SurfaceSessionHeader } from '../../../../src/renderer/components/features/surfaceExecution/SurfaceSessionHeader';
import { localizedSurfaceEventSummary } from '../../../../src/renderer/components/features/surfaceExecution/surfaceExecutionPresentation';
import { getSurfaceExecutionTranslations } from '../../../../src/renderer/i18n/surfaceExecution';
import { surfaceEvent, surfaceScope, surfaceSession } from './fixtures';

afterEach(() => {
  cleanup();
});

const INTERNAL_OBSERVATION_SUMMARIES = [
  'Observed managed browser after navigate',
  'Observed managed browser after organic framenavigated',
  'Refreshed a stale managed browser observation before keep_result_page',
] as const;

const preparedSessions = [
  {
    raw: 'Prepared an isolated managed Browser Surface session',
    zh: '已打开独立的浏览器窗口（可能需要重新登录）',
    en: 'Opened a separate browser window (you may need to sign in again)',
  },
  {
    raw: 'Prepared a personal managed Browser Surface session',
    zh: '已打开浏览器（沿用之前保存的登录）',
    en: 'Opened the browser (keeps your saved sign-ins)',
  },
];

describe('managed browser internal observation summaries localization', () => {
  it('localizes every prepared session literal emitted by the managed browser adapter', () => {
    const source = readFileSync('src/host/services/surfaceExecution/ManagedBrowserProviderAdapter.ts', 'utf8');
    const literals = Array.from(source.matchAll(/'(Prepared [^'\n]+ Browser Surface session)'/g), match => match[1]);
    expect(literals.sort()).toEqual(preparedSessions.map(({ raw }) => raw).sort());
    const copy = getSurfaceExecutionTranslations('zh');
    for (const userSummary of literals) {
      const event = surfaceEvent(surfaceScope('sync'), { phase: 'observe', userSummary });
      expect(localizedSurfaceEventSummary(event, copy)).toBe(preparedSessions.find(p => p.raw === userSummary)?.zh);
    }
  });

  for (const language of ['zh', 'en'] as const) {
    it.each(preparedSessions)(`localizes $raw in ${language} in the header and timeline`, (prepared) => {
      const copy = getSurfaceExecutionTranslations(language);
      const event = surfaceEvent(surfaceScope('prepared'), {
        phase: 'observe', status: 'succeeded', userSummary: prepared.raw,
      });
      const session = surfaceSession({ id: 'prepared', state: 'waiting_human', events: [event] });
      expect(localizedSurfaceEventSummary(event, copy)).toBe(prepared[language]);
      const header = render(<SurfaceSessionHeader session={session} copy={copy} language={language} now={10_000} />);
      const timeline = render(<SurfaceSemanticTimeline events={[event]} copy={copy} language={language} />);
      for (const view of [header, timeline]) {
        expect(view.container.textContent).toContain(prepared[language]);
        expect(view.container.textContent).not.toContain('managed Browser Surface session');
      }
    });

    it(`maps all three internal observation summaries to fallback.stage in ${language} and never renders English source`, () => {
      const copy = getSurfaceExecutionTranslations(language);
      for (const rawSummary of INTERNAL_OBSERVATION_SUMMARIES) {
        const scope = surfaceScope(`obs-${language}`);
        const event = surfaceEvent(scope, {
          phase: 'observe',
          status: 'succeeded',
          userSummary: rawSummary,
        });
        expect(localizedSurfaceEventSummary(event, copy)).toBe(copy.fallback.stage);

        const session = surfaceSession({
          id: `obs-${language}`,
          title: language === 'zh' ? '采购门户登录' : 'Purchasing Portal Sign-In',
          state: 'waiting_human',
          events: [event],
        });

        const headerView = render(
          <SurfaceSessionHeader session={session} copy={copy} language={language} now={10_000} />,
        );
        expect(headerView.container.textContent).toContain(copy.fallback.stage);
        expect(headerView.container.textContent).not.toContain(rawSummary);
        expect(headerView.container.textContent).not.toContain('Observed managed browser');
        expect(headerView.container.textContent).not.toContain('Refreshed a stale');
        cleanup();

        const timelineView = render(<SurfaceSemanticTimeline events={[event]} copy={copy} />);
        expect(timelineView.container.textContent).toContain(copy.fallback.stage);
        expect(timelineView.container.textContent).not.toContain(rawSummary);
        expect(timelineView.container.textContent).not.toContain('Observed managed browser');
        expect(timelineView.container.textContent).not.toContain('Refreshed a stale');
        cleanup();
      }
    });
  }
});
