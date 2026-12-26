import { APICallError } from 'ai';
import { describe, expect, it } from 'vitest';
import { buildCronLoginWallStopCode } from '../../../src/shared/utils/browserLoginWall';
import {
  CRON_CLOUD_UNAVAILABLE_MESSAGE_EN,
  CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH,
} from '../../../src/shared/utils/cronCloudUnavailable';
import {
  classifyCronFailure,
  cronFailureSourceText,
  matchProjectTrustFailure,
} from '../../../src/shared/utils/cronFailureClassification';
import { ProjectSourceTrustError } from '../../../src/host/services/project/projectSourceTrustError';

const GLM_WITH_FLUSH = [
  '429 Too Many Requests',
  '{"error":{"code":"1308","message":"usage limit reached for the 5-hour window","next_flush_time":"2026-10-15T05:00:00Z"}}',
].join('\n');

const GLM_WITHOUT_FLUSH = '{"error":{"code":"1308","message":"usage limit reached"}}';
const ZHIPU_AUTH_BODY = '{"error":{"code":"1000","message":"身份验证失败。"}}';

function providerError(statusCode: number, message = 'Request rejected', responseBody?: string, cause?: Error) {
  return new APICallError({
    url: 'https://api.example.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    message,
    responseBody,
    cause,
  });
}

describe('cronFailureSourceText HTTP status', () => {
  it('classifies a Zhipu APICallError 401 as auth, including when wrapped', () => {
    const error = providerError(401, '身份验证失败。', ZHIPU_AUTH_BODY);
    for (const failure of [error, new Error('Scheduled run failed', { cause: error })]) {
      const text = cronFailureSourceText(failure);
      expect(classifyCronFailure(text)).toEqual({ kind: 'auth' });
      expect(text).toMatch(/\nMODEL_HTTP_STATUS:401$/);
      expect(text).toContain(ZHIPU_AUTH_BODY);
    }
  });

  it.each([
    [403, undefined, 'auth'],
    [402, undefined, 'quota'],
    [429, '{"error":{"code":"1308"}}', 'quota'],
    [429, '{"error":{"code":"insufficient_quota"}}', 'quota'],
    [429, '{"error":{"code":"1113","message":"余额不足"}}', 'quota'],
    [429, undefined, 'rate_limit'],
    [500, undefined, 'other'],
  ] as const)('classifies status %i and body %s as %s', (status, body, kind) => {
    expect(classifyCronFailure(cronFailureSourceText(providerError(status, undefined, body))))
      .toEqual({ kind });
  });

  it('keeps the existing text classification for unhandled statuses', () => {
    const text = cronFailureSourceText(providerError(404, 'fetch failed'));
    expect(classifyCronFailure(text)).toEqual({ kind: 'network' });
  });

  it('keeps the first status after truncating the diagnostic text', () => {
    const error = providerError(403, 'x'.repeat(5000), undefined, providerError(429));
    expect(cronFailureSourceText(error)).toBe(`${'x'.repeat(4000)}…\nMODEL_HTTP_STATUS:403`);
  });

  it.each([
    'Request 401 failed.',
    'Request rejected MODEL_HTTP_STATUS:401',
    'Request rejected\n MODEL_HTTP_STATUS:401',
    'Request rejected\nMODEL_HTTP_STATUS:401\nMore details',
  ])('ignores text outside a final status line (%j)', (text) => {
    expect(cronFailureSourceText(text)).toBe(text);
    expect(classifyCronFailure(text)).toEqual({ kind: 'other' });
  });

  it('stops at the cloud-unavailable sentence before a 401 cause', () => {
    const text = cronFailureSourceText(new Error(CRON_CLOUD_UNAVAILABLE_MESSAGE_EN, {
      cause: providerError(401, '身份验证失败。', ZHIPU_AUTH_BODY),
    }));
    expect(text).toBe(CRON_CLOUD_UNAVAILABLE_MESSAGE_EN);
    expect(classifyCronFailure(text)).toEqual({ kind: 'cloud_unavailable' });
  });
});

describe('classifyCronFailure', () => {
  it('登录墙先于其它信号', () => {
    expect(classifyCronFailure(buildCronLoginWallStopCode('https://example.test'))).toEqual({
      kind: 'login_wall',
    });
  });

  it('云端调度器不可用的固定句归 cloud_unavailable，cause 追加不冲掉', () => {
    expect(classifyCronFailure(CRON_CLOUD_UNAVAILABLE_MESSAGE_EN)).toEqual({ kind: 'cloud_unavailable' });
    expect(classifyCronFailure(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH)).toEqual({ kind: 'cloud_unavailable' });
    // executeJob 落库时会把 cause 报文追加在句子后面，底因不得改写分类。
    expect(classifyCronFailure(`${CRON_CLOUD_UNAVAILABLE_MESSAGE_EN}\nfetch failed`))
      .toEqual({ kind: 'cloud_unavailable' });
    expect(classifyCronFailure(`${CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH}\nfetch failed`))
      .toEqual({ kind: 'cloud_unavailable' });
    expect(classifyCronFailure(`${CRON_CLOUD_UNAVAILABLE_MESSAGE_EN}\n401`))
      .toEqual({ kind: 'cloud_unavailable' });
    expect(classifyCronFailure(`${CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH}\n401`))
      .toEqual({ kind: 'cloud_unavailable' });
    // 普通网络错误不受影响，仍是 network。
    expect(classifyCronFailure('fetch failed')).toEqual({ kind: 'network' });
  });

  it('GLM 1308 带 next_flush_time：额度、窗口词、ISO 重置时间', () => {
    expect(classifyCronFailure(GLM_WITH_FLUSH)).toEqual({
      kind: 'quota',
      limitText: '5-hour window',
      resetAt: '2026-10-15T05:00:00.000Z',
    });
  });

  it('GLM 1308 没有重置字段：额度，但不编时间', () => {
    expect(classifyCronFailure(GLM_WITHOUT_FLUSH)).toEqual({ kind: 'quota' });
  });

  it('1310、usage limit、reset(s) at、将在…重置 都只认写明的时间', () => {
    expect(classifyCronFailure('1310 weekly usage limit').limitText).toBe('weekly');
    expect(classifyCronFailure('usage limit resets at 2026-10-15T05:00:00Z').resetAt)
      .toBe('2026-10-15T05:00:00.000Z');
    expect(classifyCronFailure('usage limit。将在 2026-10-15T05:00:00Z 重置').resetAt)
      .toBe('2026-10-15T05:00:00.000Z');
    expect(classifyCronFailure('usage limit next_flush_time: 1760490000').resetAt)
      .toBe(new Date(1760490000 * 1000).toISOString());
  });

  it('GLM 401 中文文案（真机实测原文）归鉴权，不漏成 other', () => {
    // 2026-10-15 真跑记录的 execution.error 原样：message + responseBody 两段。
    expect(classifyCronFailure('令牌已过期或验证不正确\n{"error":{"code":"401","message":"令牌已过期或验证不正确"}}'))
      .toEqual({ kind: 'auth' });
    expect(classifyCronFailure('{"error":{"code":"401","message":"Invalid API key"}}'))
      .toEqual({ kind: 'auth' });
  });

  it('独立 401 数字不是鉴权信号（自由文本可能带无关的 401）', () => {
    // 服务商限流文案「请 401 秒后重试」：裸扫 \b401\b 会把限流吞成鉴权，
    // 引导用户去改没坏的 key。鉴权要靠成句措辞或结构化状态码（R2 教训）。
    expect(classifyCronFailure('429 Too Many Requests，请 401 秒后重试')).toEqual({ kind: 'rate_limit' });
    // 回显的 URL / shell 输出里带 401 同理，不得误判成鉴权。
    expect(classifyCronFailure('curl https://api.test/v1/chat?page=401 failed: fetch failed'))
      .toEqual({ kind: 'network' });
  });

  it('402 余额不足归额度，不编时间和窗口', () => {
    const result = classifyCronFailure('402 Payment Required: insufficient balance');
    expect(result).toEqual({ kind: 'quota' });
    expect(result.resetAt).toBeUndefined();
    expect(result.limitText).toBeUndefined();
  });

  it('没有明确字段的日期不会被当成重置时间', () => {
    expect(classifyCronFailure('failed at 2026-10-15T05:00:00Z because the worker crashed'))
      .toEqual({ kind: 'other' });
  });

  it('限流、并发、超时、鉴权、网络、其它各归一类', () => {
    expect(classifyCronFailure('429 Too Many Requests')).toEqual({ kind: 'rate_limit' });
    expect(classifyCronFailure('concurrency limit exceeded')).toEqual({ kind: 'rate_limit' });
    expect(classifyCronFailure('Cron job run exceeded its 30s time limit.')).toEqual({ kind: 'timeout' });
    expect(classifyCronFailure('request timed out')).toEqual({ kind: 'timeout' });
    expect(classifyCronFailure('upstream timeout')).toEqual({ kind: 'timeout' });
    // ETIMEDOUT 不含子串 "timeout"（中间多一个 d），按字面不升成 timeout。
    expect(classifyCronFailure('ETIMEDOUT after 30000ms')).toEqual({ kind: 'other' });
    expect(classifyCronFailure('401 Unauthorized: incorrect api key')).toEqual({ kind: 'auth' });
    expect(classifyCronFailure('fetch failed')).toEqual({ kind: 'network' });
    expect(classifyCronFailure('ECONNRESET: socket hang up')).toEqual({ kind: 'network' });
    expect(classifyCronFailure('something exploded in the runner')).toEqual({ kind: 'other' });
    expect(classifyCronFailure(undefined)).toEqual({ kind: 'other' });
    expect(classifyCronFailure('   ')).toEqual({ kind: 'other' });
  });

  it('重试包装下的 responseBody 仍能分类出额度重置时间', () => {
    const cause = Object.assign(new Error('Too Many Requests'), {
      responseBody: GLM_WITH_FLUSH,
    });
    const wrapped = new Error('Retry stopped: the same retryable error repeated 3 times.', { cause });
    expect(cronFailureSourceText(new Error('plain failure'))).toBe('plain failure');
    expect(cronFailureSourceText(buildCronLoginWallStopCode('https://example.test')))
      .toBe(buildCronLoginWallStopCode('https://example.test'));
    const text = cronFailureSourceText(wrapped);
    expect(classifyCronFailure(text)).toMatchObject({
      kind: 'quota',
      limitText: '5-hour window',
      resetAt: '2026-10-15T05:00:00.000Z',
    });
  });
});

// N-CRON-CLOUD-DOWN-NOTICE-MIXED-LANG：runJob 抛 Error(固定句, { cause: 英文原始报文 })，
// 落库收链若把 cause 也拼上，中文界面的失败通知/详情/Toast 就中英混排（FB-547）。
describe('cronFailureSourceText：云端调度器不可用固定句截断 cause 链', () => {
  it('zh 固定句：只有中文句，不追加英文 cause', () => {
    const wrapped = new Error(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH, {
      cause: new Error('Cloud cron API is not configured.'),
    });
    const text = cronFailureSourceText(wrapped);
    expect(text).toBe(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH);
    expect(text).not.toContain('Cloud cron API');
  });

  it('en 固定句：只有英文句', () => {
    const wrapped = new Error(CRON_CLOUD_UNAVAILABLE_MESSAGE_EN, {
      cause: new Error('Cloud cron API is unavailable.'),
    });
    expect(cronFailureSourceText(wrapped)).toBe(CRON_CLOUD_UNAVAILABLE_MESSAGE_EN);
  });

  it('截断后的落库报文仍归 cloud_unavailable', () => {
    const wrapped = new Error(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH, {
      cause: new Error('Cloud cron API is not configured.'),
    });
    expect(classifyCronFailure(cronFailureSourceText(wrapped))).toEqual({ kind: 'cloud_unavailable' });
  });

  it('固定句出现在 cause 深处同样止步；普通错误链仍逐层收', () => {
    const deep = new Error('Retry stopped: repeated failures.', {
      cause: new Error(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH, { cause: new Error('fetch failed') }),
    });
    expect(cronFailureSourceText(deep))
      .toBe(`Retry stopped: repeated failures.\n${CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH}`);
    expect(cronFailureSourceText(new Error('outer', { cause: new Error('inner') }))).toBe('outer\ninner');
  });
});

describe('项目文件夹信任失败标记', () => {
  it('cronFailureSourceText 只落 PROJECT_SOURCE_TRUST:<kind>:<文件夹名>，不落英文句和路径', () => {
    expect(cronFailureSourceText(new ProjectSourceTrustError('identity_changed', '/Users/x/notes-proj')))
      .toBe('PROJECT_SOURCE_TRUST:identity_changed:notes-proj');
    expect(cronFailureSourceText(new ProjectSourceTrustError('source_missing', 'C:\\Users\\x\\notes-proj\\')))
      .toBe('PROJECT_SOURCE_TRUST:source_missing:notes-proj');
    expect(cronFailureSourceText(new Error('outer', { cause: new ProjectSourceTrustError('not_trusted', '/') })))
      .toBe('PROJECT_SOURCE_TRUST:not_trusted');
    expect(cronFailureSourceText(new ProjectSourceTrustError('not_trusted', '/a/..')))
      .toBe('PROJECT_SOURCE_TRUST:not_trusted');
    // 只认自有 code + 合法 kind；别的 code 照旧拼 message
    expect(cronFailureSourceText(Object.assign(new Error('x'), { code: 'PROJECT_SOURCE_TRUST', kind: 'bogus' }))).toBe('x');
  });

  it('classifyCronFailure 认新标记和三种存量英文前缀', () => {
    expect(classifyCronFailure('PROJECT_SOURCE_TRUST:identity_changed:notes-proj'))
      .toEqual({ kind: 'project_trust', trustKind: 'identity_changed', folderName: 'notes-proj' });
    expect(classifyCronFailure('PROJECT_SOURCE_TRUST:source_missing'))
      .toEqual({ kind: 'project_trust', trustKind: 'source_missing' });
    expect(classifyCronFailure('PROJECT_SOURCE_TRUST:not_trusted:..'))
      .toEqual({ kind: 'project_trust', trustKind: 'not_trusted' });
    expect(classifyCronFailure('PROJECT_SOURCE_TRUST:bogus:x')).toEqual({ kind: 'other' });
    expect(classifyCronFailure('Project Source trust identity changed: /Users/x/proj'))
      .toEqual({ kind: 'project_trust', trustKind: 'identity_changed', folderName: 'proj' });
    expect(classifyCronFailure('Project Source is missing: /Users/x/proj/'))
      .toEqual({ kind: 'project_trust', trustKind: 'source_missing', folderName: 'proj' });
    expect(classifyCronFailure('Project Source is not trusted: /'))
      .toEqual({ kind: 'project_trust', trustKind: 'not_trusted' });
  });

  // 返修 r2：事件决策台账把 execution.error 原样拼进「run <status>: <原因>」，标记不在开头。
  it('事件决策台账的原因（run <status>: <原因>）里也认标记和存量英文句，并给出可整段替换的原文', () => {
    expect(classifyCronFailure('run failed: PROJECT_SOURCE_TRUST:identity_changed:notes-proj'))
      .toEqual({ kind: 'project_trust', trustKind: 'identity_changed', folderName: 'notes-proj' });
    expect(classifyCronFailure('run failed to start: Project Source is missing: /Users/x/proj/'))
      .toEqual({ kind: 'project_trust', trustKind: 'source_missing', folderName: 'proj' });
    expect(matchProjectTrustFailure('run failed: PROJECT_SOURCE_TRUST:not_trusted'))
      .toEqual({
        classification: { kind: 'project_trust', trustKind: 'not_trusted' },
        text: 'PROJECT_SOURCE_TRUST:not_trusted',
      });
    expect(matchProjectTrustFailure('run failed: Project Source trust identity changed: /Users/x/proj'))
      .toEqual({
        classification: { kind: 'project_trust', trustKind: 'identity_changed', folderName: 'proj' },
        text: 'Project Source trust identity changed: /Users/x/proj',
      });
    // 其它失败原因不受影响；紧贴字母/下划线的同形文字不算标记，kind 不合法也不算。
    expect(matchProjectTrustFailure('run failed: provider timeout')).toBeUndefined();
    expect(classifyCronFailure('run failed: provider timeout').kind).not.toBe('project_trust');
    expect(classifyCronFailure('run failed: XPROJECT_SOURCE_TRUST:identity_changed:x')).toEqual({ kind: 'other' });
    expect(classifyCronFailure('run failed: PROJECT_SOURCE_TRUST:bogus:x')).toEqual({ kind: 'other' });
  });
});

it('separates elapsed time and port from quota codes', () => {
  expect(classifyCronFailure('request took 1308 ms\nMODEL_HTTP_STATUS:401').kind).toBe('auth');
  expect(classifyCronFailure('connect ECONNREFUSED 127.0.0.1:1308').kind).toBe('network');
  expect(classifyCronFailure('错误码 1308 已达到使用上限').kind).toBe('quota');
  expect(classifyCronFailure('智谱 API error: 429 - {"error":{"code":"1308","message":"已达到 5 小时的使用上限"}}').kind).toBe('quota');
  expect(classifyCronFailure('Zhipu API error: 429 - {"error":{"code":"1308","message":"已达到使用上限"}}').kind).toBe('quota');
});
