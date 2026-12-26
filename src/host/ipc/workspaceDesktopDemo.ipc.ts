import { demoReadiness, type DemoDraft } from '../../shared/contract/demoDraft';
import { demoText } from '../../shared/demoDraftText';
import { desktopDemo } from '../services/surfaceExecution/desktopDemo';
import { editDemo, synthesizeDemo } from '../services/surfaceExecution/demoDraft';
import { enqueueSkillDraft } from '../services/skills/skillDraftQueue';

type Input = { conversationId: string; recordingId?: string; windowId?: string; language?: string; draft?: DemoDraft };
function route(action: (session: string, input: Input) => unknown) {
  return async (_context: unknown, payload: unknown) => {
    const input = payload as Input;
    if (typeof input?.conversationId !== 'string' || !input.conversationId.trim()) throw new Error('DEMO_SESSION_REQUIRED');
    try {
      return await action(input.conversationId, input);
    } catch (error) {
      if (error instanceof Error && /^DEMO_[A-Z_]+$/.test(error.message)) throw error;
      throw new Error('DEMO_UNAVAILABLE', { cause: error });
    }
  };
}

function draftHandler(save: boolean) {
  return route(async (sessionId, { recordingId, language, draft: edits }) => {
    const recording = desktopDemo.state(sessionId);
    if (recording.state !== 'stopped' || recording.recordingId !== recordingId ||
        !recording.steps.length) throw new Error('DEMO_STOPPED_REQUIRED');
    let draft = synthesizeDemo(recording, language === 'en' ? 'en' : 'zh');
    let draftId: string | undefined;
    if (save) {
      if (!edits) throw new Error('DEMO_REQUIRED');
      draft = editDemo(draft, edits);
      const meta = await enqueueSkillDraft({
        name: 'desktop-steps-' + recordingId.slice(0, 8),
        description: [demoText[draft.language].desktopTitle, recording.source.fileName].join(' · '),
        sessionId, patternKey: 'desktop:' + recordingId, origin: 'demonstration', demonstration: draft,
      });
      if (!meta) throw new Error('DEMO_SAVE_FAILED');
      draftId = meta.id;
      await desktopDemo.control(sessionId, 'discard', recordingId);
    }
    return { draft, draftId, readiness: demoReadiness(draft) };
  });
}

export const desktopDemoRoutes = {
  desktopAvailable: () => desktopDemo.available(),
  desktopAllow: route(async () => {
    const { showExcelDemoAccessibilityGuide } = await import('./envAssist.ipc');
    if (!await showExcelDemoAccessibilityGuide()) throw new Error('DEMO_PERMISSION');
    return true;
  }),
  desktopList: route(session => desktopDemo.list(session)),
  desktopStart: route((session, input) => desktopDemo.start(session, input.windowId)),
  desktopState: route(session => desktopDemo.state(session)),
  desktopResume: route((session, input) => desktopDemo.control(session, 'resume', input.recordingId)),
  desktopFinish: route((session, input) => desktopDemo.control(session, 'stop', input.recordingId)),
  desktopDiscard: route((session, input) => desktopDemo.control(session, 'discard', input.recordingId)),
  desktopSynthesize: draftHandler(false),
  desktopSave: draftHandler(true),
};
