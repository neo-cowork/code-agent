// @vitest-environment jsdom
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

describe('managed browser internal observation summaries localization', () => {
  for (const language of ['zh', 'en'] as const) {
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
