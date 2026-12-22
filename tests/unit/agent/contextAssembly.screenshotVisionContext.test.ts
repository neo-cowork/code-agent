import { describe, expect, it, vi } from 'vitest';
import { injectScreenshotVisionContext } from '../../../src/host/agent/runtime/contextAssembly/screenshotVisionContext';

vi.mock('../../../src/host/services/desktop/visionAnalysisService', () => ({
  previewScreenshotRecipient: () => ({
    provider: 'xiaomi', model: 'mimo-v2.6-flash', origin: 'https://first.test',
  }),
}));

describe.each([true, false])('screenshot guidance with foregroundToolFace=%s', (foreground) => {
  function guidance(query: string) {
    const prompt = injectScreenshotVisionContext('BASE', query, undefined, foreground);
    expect(prompt).toContain('xiaomi / mimo-v2.6-flash (https://first.test)');
    expect(prompt).toContain('one-time host approval card');
    expect(prompt).toContain('recipient and screenshot type in plain text without Markdown emphasis');
    expect(prompt).toContain('Waiting or declining sends zero images');
    expect(prompt).toContain(foreground ? 'delegate_task' : 'call screenshot directly');
    return prompt;
  }

  it.each([
    'After I approve, analyze my whole screen’s multi-window layout.',
    'Use screenshot(target="screen", analyze=true) for the full desktop after approval.',
    'Analyze a screenshot of the selected region after approval.',
    '请在我批准后分析指定区域的截图。',
  ])('preserves the requested screen or region for %s', (query) => {
    const prompt = guidance(query);
    expect(prompt).not.toMatch(/target="window"|outside the window|window content only/);
    expect(prompt).toContain('full screen without cropping');
    expect(prompt).toContain('exact region coordinates');
  });

  it('restricts window analysis to the named window', () => {
    const prompt = guidance('Analyze a screenshot of only the Neo window after approval.');
    expect(prompt).toContain('Only for a window target');
    expect(prompt).toContain('exact windowName');
    expect(prompt).toContain('only that window’s pixels');
  });
});
