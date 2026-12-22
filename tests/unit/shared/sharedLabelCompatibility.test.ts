import { expect, it } from 'vitest';
import { isPlaceholderSessionTitle } from '../../../src/shared/sessionTitlePlaceholder';
import { isCronCloudUnavailableError } from '../../../src/shared/utils/cronCloudUnavailable';
import { classifyModelErrorMessage } from '../../../src/shared/modelErrorDiagnostics';

it.each(['新对话', '新会话'])('recognizes historical placeholder %s', title => {
  expect(isPlaceholderSessionTitle(title)).toBe(true);
});

it('classifies the stored cloud scheduler failure even with a cause', () => {
  expect(isCronCloudUnavailableError(
    '云端计划任务服务暂时不可用，任务未执行。请检查云端执行地址和令牌后重试。 (timeout)',
  )).toBe(true);
});

it.each([
  ['鉴权失败', 'auth_failed'],
  ['API Key 无效', 'auth_failed'],
  ['欠费', 'quota_exhausted'],
  ['余额不足', 'quota_exhausted'],
  ['配额已用尽', 'quota_exhausted'],
])('recognizes %s in the English UI', (message, code) => {
  expect(classifyModelErrorMessage(message, undefined, 'en')?.code).toBe(code);
});
