import { describe, expect, it } from 'vitest';
import { getDeferredToolsSummary } from '../../../src/host/tools/dispatch/toolDefinitions';
import { getToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { getSessionCommandCenterTurnRulesForPrompt, getTextForegroundToolNamesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';

describe('skill draft tool exposure', () => {
  it.each([
    '请把采购比价流程存成一个技能，先给我预览草稿，我确认后再保存。流程：核对报价与币种。',
    'Draft a skill for reconciling vendor invoices. Show me a preview before saving.',
  ])('exposes propose_skill through the foreground and deferred paths for %s', (text) => {
    expect(getTextForegroundToolNamesForPrompt(text)).toContain('propose_skill');
    expect(getSessionCommandCenterTurnRulesForPrompt(text).join('\n')).toContain('propose_skill');
    expect(getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      messages: [{ id: 'u', role: 'user', content: text, timestamp: 1 }],
      turn: TurnState.forTest(),
    })).toContain('propose_skill');
  });

  it('keeps the default prompt summary unchanged while making the tool searchable', async () => {
    expect(getDeferredToolsSummary()).not.toContain('propose_skill');
    const result = await getToolSearchService().searchTools('preview skill');
    expect(result.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'propose_skill' })]));
  });

  it('keeps propose_skill deferred for an unrelated preview', () => {
    const text = 'Show the preview of the procurement report.';
    expect(getTextForegroundToolNamesForPrompt(text)).not.toContain('propose_skill');
    expect(getSessionCommandCenterTurnRulesForPrompt(text)).toEqual([]);
  });
});
