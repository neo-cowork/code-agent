// ============================================================================
// Scheduled runs state their reply language explicitly (N-FIX-CRON-RUN-NO-OUTPUT-MARKED-COMPLETED).
// The language comes from the task prompt and falls back to the UI language, so the
// reason inside <cron_summary> reaches notifications, run rows and the inbox in the
// task's language, without the user having to write "reply in English".
// ============================================================================

import { describe, expect, it, vi } from 'vitest';

const uiState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/host/session/sessionTitleHostPrompt', () => ({
  readUiLanguage: () => uiState.language,
}));

import {
  buildCronAgentPrompt,
  CRON_NO_WORKING_FOLDER_NOTICE,
  CRON_NO_WORKING_FOLDER_NOTICE_EN,
  resolveCronReplyLanguage,
} from '../../../src/host/cron/cronAgentPrompt';

const EN_RULE = 'Write the summary, including any reason the task was not done, in English.';
const ZH_RULE = '摘要和没有完成的原因都用中文写。';
const EN_TASK = 'Every Friday evening, turn the to-dos I noted this week into a weekly report and save it as out/weekly-report.md; tell me when saved. If I have not selected a working folder yet, tell me and wait.';
const ZH_TASK = '每周五晚上把我这周记下的待办整理成周报，存成 out/weekly-report.md，存好告诉我。';

describe('cron reply language', () => {
  it('requests localized per-item labels with either triage gate', () => {
    expect(buildCronAgentPrompt(EN_TASK, undefined, false, undefined, 'urgent')).toContain('Can wait: ');
    expect(buildCronAgentPrompt(ZH_TASK, undefined, false, undefined, undefined, '紧急')).toContain('可以稍后：');
    expect(buildCronAgentPrompt(ZH_TASK, undefined, false)).not.toContain('可以稍后：');
  });

  it('an English task asks for an English summary even when the UI is Chinese', () => {
    uiState.language = 'zh';
    expect(resolveCronReplyLanguage(EN_TASK)).toBe('en');
    const built = buildCronAgentPrompt(EN_TASK, undefined, false);
    expect(built).toContain(EN_RULE);
    expect(built).not.toContain(ZH_RULE);
  });

  it('a Chinese task asks for a Chinese summary even when the UI is English', () => {
    uiState.language = 'en';
    expect(resolveCronReplyLanguage(ZH_TASK)).toBe('zh');
    const built = buildCronAgentPrompt(ZH_TASK, undefined, false);
    expect(built).toContain(ZH_RULE);
    expect(built).not.toContain(EN_RULE);
    uiState.language = 'zh';
  });

  it('an explicit reply directive in the task wins over the task language', () => {
    uiState.language = 'zh';
    expect(resolveCronReplyLanguage('每周五把本周笔记整理成周报，用英文回复。')).toBe('en');
    expect(buildCronAgentPrompt('每周五把本周笔记整理成周报，用英文回复。', undefined, true)).toContain(EN_RULE);
  });

  it('a prompt without readable words follows the UI language', () => {
    uiState.language = 'en';
    expect(resolveCronReplyLanguage('12345')).toBe('en');
    expect(buildCronAgentPrompt('12345', undefined, false)).toContain(EN_RULE);
    uiState.language = 'zh';
    expect(resolveCronReplyLanguage('12345')).toBe('zh');
    expect(buildCronAgentPrompt('12345', undefined, false)).toContain(ZH_RULE);
  });

  it('each no-folder notice names its reply language and keeps the not_done line', () => {
    expect(CRON_NO_WORKING_FOLDER_NOTICE).toContain('请用中文回复');
    expect(CRON_NO_WORKING_FOLDER_NOTICE).toContain('在 <cron_summary> 中用中文写明原因并另起一行写 outcome: not_done');
    expect(CRON_NO_WORKING_FOLDER_NOTICE_EN).toContain('Reply in English');
    expect(CRON_NO_WORKING_FOLDER_NOTICE_EN).toContain('In <cron_summary>, write that reason in English and add a separate line outcome: not_done');
    expect(CRON_NO_WORKING_FOLDER_NOTICE_EN).not.toMatch(/[一-鿿]/);
  });
});
