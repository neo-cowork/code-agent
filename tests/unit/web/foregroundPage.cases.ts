import { expect, it, vi } from 'vitest';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { getSessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { CHAT_QUESTIONS } from '../../../src/shared/constants/jevTurnQuestions';
import * as turnSignals from '../../../src/host/model/jevTurnSignals';
import {
  BACKGROUND_REQUESTS, DESCRIBED_PAGES, ELSEWHERE_RULED_OUT, OFFLINE_TOPICS, PAGE_QUESTIONS, SUPPLIED_HOME_PAGES, UNCLEAR_PAGE_QUESTIONS,
} from '../tools/foregroundPage.table';

const UNCLEAR = new Set(UNCLEAR_PAGE_QUESTIONS.map(([question]) => question));
const CLEAR = new Set([...DESCRIBED_PAGES, ...ELSEWHERE_RULED_OUT, ...OFFLINE_TOPICS, ...SUPPLIED_HOME_PAGES.map(([question]) => question)]);

type Face = { allowedToolNames?: string[]; foregroundToolFace?: boolean };

export function foregroundPageCases(baseUrl: () => string, mockRun: ReturnType<typeof vi.fn>, config: () => Face) {
  it.each([...PAGE_QUESTIONS, ...UNCLEAR_PAGE_QUESTIONS])('Web and desktop bind the complete page URL for %s', async (prompt, url) => {
    mockRun.mockResolvedValueOnce(undefined);
    const response = await fetch(`${baseUrl()}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, sessionId: 'web-page' }),
    });
    await response.text();
    expect(response.ok).toBe(true);
    const desktop = withSessionCommandCenterBrain(undefined, prompt);
    const webPrompt = String(mockRun.mock.calls.at(-1)?.[0]);
    const desktopRules = desktop.turnSystemContext?.join(' ');
    const unclearRule = 'If it is unclear which page';
    if (UNCLEAR.has(prompt)) {
      expect(config().allowedToolNames).toContain('delegate_task');
      expect(desktop.allowedToolNames).toContain('delegate_task');
      expect(webPrompt).toContain(unclearRule);
      expect(desktopRules).toContain(unclearRule);
    } else if (CLEAR.has(prompt)) {
      expect(webPrompt).not.toContain(unclearRule);
      expect(desktopRules).not.toContain(unclearRule);
    }
    const outbound = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
      '<title>Page title</title><p>First paragraph.</p><p>Published 2026-12-20 by Alex Example</p>', { headers: { 'content-type': 'text/html' } },
    ));
    vi.stubGlobal('fetch', outbound);
    try {
      for (const [sessionId, face] of [['web-page', config()], ['desktop-page', desktop]] as const) {
        expect(face.foregroundToolFace).toBe(true);
        expect(face.allowedToolNames).toEqual([...getTextForegroundToolNames(), 'web_fetch']);
        const executor = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission: async () => true });
        executor.setAuditEnabled(false);
        const read = (target: string) => executor.execute('web_fetch', { url: target, prompt }, {
          sessionId, foregroundUserPrompt: prompt, foregroundToolFace: face.foregroundToolFace,
          allowedToolNames: face.allowedToolNames,
        });
        const replacement = new URL(url).pathname === '/' ? 'https://example.com/other' : 'https://example.com/';
        expect((await read(replacement)).error).toBe('FOREGROUND_PAGE_MISMATCH');
        expect(outbound).not.toHaveBeenCalled();
        const result = await read(url);
        expect(result).toMatchObject({ success: true, output: expect.stringContaining('Title: Page title') });
        expect(result.output).toContain('First paragraph.');
        expect(result.output).toContain('Published 2026-12-20 by Alex Example');
        expect(outbound).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ redirect: 'manual' }));
        outbound.mockClear();
        expect(getSessionCommandCenter().list(sessionId)).toHaveLength(0);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['absent', {}],
    ['present', Object.fromEntries(Object.keys(CHAT_QUESTIONS).map(key => [key, false]))],
    ['positive', { newTopic: true }],
  ])('Web offers web_fetch when turn signals are %s', async (_label, signals) => {
    const prompt = '看看 https://example.com 的标题是什么';
    const read = vi.spyOn(turnSignals, 'readTurnSignals').mockResolvedValue(signals);
    try {
      mockRun.mockResolvedValueOnce(undefined);
      const response = await fetch(`${baseUrl()}/api/run`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, sessionId: 'web-page-signals' }),
      });
      await response.text();
      expect(read).toHaveBeenCalledWith('user', prompt, CHAT_QUESTIONS, undefined, undefined);
      expect(config().allowedToolNames).toEqual([...getTextForegroundToolNames(), 'web_fetch']);
      expect(String(mockRun.mock.calls.at(-1)?.[0])).toContain('call it once with the exact supplied URL');
    } finally {
      read.mockRestore();
    }
  });

  it.each(BACKGROUND_REQUESTS)('Web and desktop keep the background route for %s', async (prompt) => {
    mockRun.mockResolvedValueOnce(undefined);
    const response = await fetch(`${baseUrl()}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, sessionId: 'web-background' }),
    });
    await response.text();
    expect(response.ok).toBe(true);
    const outbound = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', outbound);
    try {
      for (const face of [config(), withSessionCommandCenterBrain(undefined, prompt)]) {
        expect(face.foregroundToolFace).toBe(true);
        expect(face.allowedToolNames).toContain('delegate_task');
        for (const name of ['web_fetch', 'WebFetch', 'http_request', 'Browser', 'Bash']) expect(face.allowedToolNames).not.toContain(name);
        const executor = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission: async () => true });
        executor.setAuditEnabled(false);
        const result = await executor.execute('web_fetch', { url: 'https://example.com', prompt }, {
          sessionId: 'web-background', foregroundUserPrompt: prompt, foregroundToolFace: true,
          allowedToolNames: [...face.allowedToolNames!, 'web_fetch'],
        });
        expect(result.error).toBe('FOREGROUND_PAGE_MISMATCH');
        expect(outbound).not.toHaveBeenCalled();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
}
