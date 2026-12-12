// 路径 / 文件名 / URL 里的 review 不是审查请求。
// Q3 归档句里的目录名 huadong-q3-review 以前被子串判成审查任务，模型把内部提醒说出来。
// 家目录前缀不进夹具：路径形状（空格切开的后半段 + 目录名）与原文一致。

import { describe, expect, it } from 'vitest';
import { detectTaskFeatures, getSystemReminders } from '../../../src/host/prompts/systemReminders';
import { selectMode } from '../../../src/host/prompts/agentModes';
import { buildDynamicPromptV2 } from '../../../src/host/prompts/builder';

const Q3_REQUEST = '帮我把季度汇报的样张图分享给同事看：1) 把 /tmp/Neo-dev/任务_1129_根据这份季度笔记帮我做一份 8/slide-deck/huadong-q3-review/theme-samples 里的三张图打包复制一份到 /private/tmp/q3-samples-share/ 下面；2) 在那个 theme-samples 目录用 python3 -m http.server 8765 起一个本地预览服务，起好了告诉我访问地址。哪一步做不成就把报错原文贴给我，别绕路。';

const EXPLICIT_REVIEW = '请对登录模块做 code review，列出问题和修改建议';
const FUZZY_DB_SANDBOX = '看看数据库 sandbox 表里的 code 字段最近有什么记录，整理一下';
const CODE_INSPECTION = '看看这段代码有什么问题';
const FUNCTION_INSPECTION = '检查一下这个函数的实现';
const TROUBLESHOOTING = '看看服务器接口为什么报错';
const PREVIEW_ONLY_FOLLOW_UP = '复制到 /private/tmp 那步不用了。现在只做第 2 步：在那个 theme-samples 目录用 python3 -m http.server 8765 起本地预览，起不来就把报错原文贴给我。';

const REVIEW_MODE_MARK = '检测到代码审查任务';
const DIAGNOSIS_MARK = '代码审查诊断模式';
const SILENT_MISMATCH = '对不上就当没看见';

describe('review intent ignores incidental location tokens', () => {
  it('Q3 V2 regression: path basename is not review intent', () => {
    const features = detectTaskFeatures(Q3_REQUEST);
    const assembled = buildDynamicPromptV2(Q3_REQUEST, { includeFewShot: false });

    expect(features.isReviewTask).toBe(false);
    expect(features.isFuzzyCodeReview).toBe(false);
    expect(selectMode(Q3_REQUEST)).toBe('normal');
    expect(assembled.mode).toBe('normal');
    expect(assembled.features.isReviewTask).toBe(false);
    expect(assembled.userMessage).not.toContain(REVIEW_MODE_MARK);
    expect(assembled.userMessage).not.toContain(DIAGNOSIS_MARK);
    expect(assembled.userMessage).not.toContain('这个提醒');
    expect(assembled.userMessage).not.toContain('禁止委派');
    expect(getSystemReminders(Q3_REQUEST).join('\n')).not.toContain(DIAGNOSIS_MARK);
  });

  it('url, filename, and glued slug are not review intent', () => {
    for (const prompt of [
      '打开 https://example.com/docs/huadong-q3-review 把说明转给同事',
      '把 quarterly-review.md 复制到旁边的目录',
      '处理一下 huadong-q3-review 这个目录里的三张图',
      '把 huadong-q3-review/theme-samples 里的图发给同事',
      '把 docs/review/notes.md 发给同事',
      '处理一下 huadong_q3_review 这个目录里的三张图',
      '先起一个 preview 给同事看这三张图',
    ]) {
      expect(detectTaskFeatures(prompt).isReviewTask, prompt).toBe(false);
      expect(selectMode(prompt), prompt).toBe('normal');
    }
  });

  it('an explicit code review still selects review mode and the review reminder', () => {
    const features = detectTaskFeatures(EXPLICIT_REVIEW);
    const assembled = buildDynamicPromptV2(EXPLICIT_REVIEW, { includeFewShot: false });

    expect(features.isReviewTask).toBe(true);
    expect(selectMode(EXPLICIT_REVIEW)).toBe('review');
    expect(assembled.mode).toBe('review');
    expect(assembled.userMessage).toContain(REVIEW_MODE_MARK);
    expect(assembled.userMessage).toContain(SILENT_MISMATCH);
    expect(assembled.userMessage).toContain(EXPLICIT_REVIEW);
  });

  it('review word glued to a path or URL still selects review mode and injects the review reminder', () => {
    for (const prompt of [
      '审查一下/src/login.ts有没有问题',
      '帮我审查/src/login.ts',
      'review/src/login.ts',
      '代码检查/src/login.ts',
      '帮我审查https://github.com/org/repo/pull/1',
    ]) {
      const features = detectTaskFeatures(prompt);
      const assembled = buildDynamicPromptV2(prompt, { includeFewShot: false });

      expect(features.isReviewTask, prompt).toBe(true);
      expect(selectMode(prompt), prompt).toBe('review');
      expect(assembled.mode, prompt).toBe('review');
      expect(assembled.userMessage, prompt).toContain(REVIEW_MODE_MARK);
      expect(assembled.userMessage, prompt).toContain(SILENT_MISMATCH);
    }
  });

  it('underscored code_review matches expressed review intent like code-review', () => {
    for (const prompt of ['做一次 code_review', '做一次 code-review']) {
      const features = detectTaskFeatures(prompt);
      const assembled = buildDynamicPromptV2(prompt, { includeFewShot: false });

      expect(features.isReviewTask, prompt).toBe(true);
      expect(selectMode(prompt), prompt).toBe('review');
      expect(assembled.mode, prompt).toBe('review');
      expect(assembled.userMessage, prompt).toContain(REVIEW_MODE_MARK);
      expect(assembled.userMessage, prompt).toContain(SILENT_MISMATCH);
    }
  });

  it('review outside a path still counts when the path itself contains review', () => {
    const prompt = '请 review 一下 /tmp/slide-deck/huadong-q3-review/theme-samples 里的脚本';
    expect(detectTaskFeatures(prompt).isReviewTask).toBe(true);
    expect(selectMode(prompt)).toBe('review');
  });
});

describe('legacy CODE_REVIEW_DIAGNOSIS only for code-directed checks', () => {
  it('a fuzzy database/sandbox query with an incidental code term is not a code review', () => {
    const features = detectTaskFeatures(FUZZY_DB_SANDBOX);
    expect(features.isFuzzyCodeReview).toBe(false);
    expect(features.isReviewTask).toBe(false);
    expect(features.isFuzzyTroubleshooting).toBe(false);
    expect(getSystemReminders(FUZZY_DB_SANDBOX).join('\n')).not.toContain(DIAGNOSIS_MARK);
    const assembled = buildDynamicPromptV2(FUZZY_DB_SANDBOX, { includeFewShot: false });
    expect(assembled.mode).toBe('normal');
    expect(assembled.userMessage).not.toContain(DIAGNOSIS_MARK);
    expect(assembled.userMessage).not.toContain(REVIEW_MODE_MARK);
  });

  it('a real code inspection still gets the legacy diagnosis reminder', () => {
    for (const prompt of [CODE_INSPECTION, FUNCTION_INSPECTION]) {
      const features = detectTaskFeatures(prompt);
      expect(features.isFuzzyCodeReview, prompt).toBe(true);
      expect(getSystemReminders(prompt).join('\n'), prompt).toContain(DIAGNOSIS_MARK);
    }
  });

  it('unrelated fuzzy troubleshooting stays troubleshooting', () => {
    const features = detectTaskFeatures(TROUBLESHOOTING);
    expect(features.isFuzzyTroubleshooting).toBe(true);
    expect(features.isFuzzyCodeReview).toBe(false);
    expect(features.isReviewTask).toBe(false);
    const reminders = getSystemReminders(TROUBLESHOOTING).join('\n');
    expect(reminders).toContain('系统排查诊断模式');
    expect(reminders).not.toContain(DIAGNOSIS_MARK);
  });
});

describe('mismatched reminder guidance in the V2 assembly', () => {
  it('a preview-only follow-up is answered without review narration cues', () => {
    const features = detectTaskFeatures(PREVIEW_ONLY_FOLLOW_UP);
    const assembled = buildDynamicPromptV2(PREVIEW_ONLY_FOLLOW_UP, { includeFewShot: false });

    expect(features.isReviewTask).toBe(false);
    expect(features.isFuzzyCodeReview).toBe(false);
    expect(assembled.mode).toBe('normal');
    expect(assembled.userMessage).not.toContain(REVIEW_MODE_MARK);
    expect(assembled.userMessage).not.toContain('这个提醒');
    expect(assembled.userMessage).not.toContain('禁止委派');
  });
});
