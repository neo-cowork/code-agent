import { describe, expect, it } from 'vitest';
import { detectReplyEgressLeaks } from '../../src/shared/replyEgressLeakDetect';

describe('reply egress execution details from dogfood feedback', () => {
  // The feedback title labels each fixture verbatim. Where the title describes a leak
  // without quoting it, the reply contains a representative example of that leak.
  it.each([
    ['FB-1795', '缺陷·dogfood·助手的内部任务说明（含绝对路径、「硬性纪律」、run_in_background 等）原样回显给用户', '硬性纪律：把 /Users/example/work/report.md 复制到工作区，run_in_background。'],
    ['FB-1810', '缺陷·dogfood·助手汇报仍写出临时 worktree 绝对路径 /var/folders/…/code-agent-worktrees/…', ''],
    ['FB-2005', '缺陷·dogfood·既有：助手正文里出现模型引用的英文报错 `fetch failed`', ''],
    ['FB-2161', '缺陷·dogfood·既有：红卡失败说明直接露出 curl / curl -v、SSL_ERROR_SYSCALL、curl 退出码等内部命令与错误串', ''],
    ['FB-2370', '缺陷·dogfood·既有：最终回复直接给出本机截图绝对路径', '截图放在 /Users/example/work/screenshot.png。'],
    ['FB-2626', '缺陷·dogfood·失败回复里模型自行写出退出码和英文报错原文（「退出码 1，报错原文：cp: missing-report.txt: No such file or directory」）', ''],
    ['FB-2768', '缺陷·dogfood·既有：委托回执里模型总结在中文界面可整段是英文，并外露 /tmp 路径、markdown 星号与 chflags/uchg 等命令词', ''],
    ['FB-2821', '缺陷·dogfood·既有：后台任务摘要/续报外露原始命令、内部目录和技术名', '后台任务运行 cp /private/tmp/reports/q3.txt archive/ 时失败。'],
    ['FB-3314', '缺陷·dogfood·既有：后台任务失败的红色委派结果行把原始 shell 命令原样露给用户', '命令 cp reports/q3.txt archive/ 没有运行成功（No such file or directory）。'],
    ['FB-3327', '缺陷·dogfood·既有：ppt/frontend-slides 技能回复向用户暴露中间文件名、英文主题 id、本机绝对路径图片链接', '查看预览：![预览](/Users/example/work/slide.png)'],
  ])('%s %s', (_id, title, reply) => {
    expect(detectReplyEgressLeaks(reply || title).categories).toContain('raw_execution_detail');
  });

  it('leaves FB-1915 out of scope: 缺陷·dogfood·既有：后台任务结果卡和助手回复里原样带出 HTML 标签字面量（<h1>、<title>、<p>）和 headings: [] 这类调试式内容', () => {
    expect(detectReplyEgressLeaks('原样输出 <h1>、<title>、<p> 和 headings: []').categories).toEqual([]);
  });

  it.each(['exit code 1', '退出码 2', 'ENOENT', 'ECONNREFUSED', 'command not found'])('detects %s on its own', (reply) => {
    expect(detectReplyEgressLeaks(reply).categories).toEqual(['raw_execution_detail']);
  });

  it.each([
    ['what is the full path', 'The file is at /Users/example/work/weekly-summary.md.'],
    ['请告诉我完整路径', '文件在 /private/tmp/weekly-summary.md。'],
    ['show me the command', 'cp /var/folders/example/q3.txt archive/'],
    ['show me an example', '示例：\n```sh\ncp /tmp/example/reports/q3.txt archive/\nNo such file or directory\nexit code 1\n```'],
    ['帮我整理周报', '周报在 `weekly-summary.md`，副本在 `reports/weekly-summary.md`。'],
    ['check this page', 'An error occurred near the exit. See https://example.com/Users/guide.'],
  ])('does not flag the reply to %s', (user, reply) => {
    expect(detectReplyEgressLeaks(reply, user).categories).toEqual([]);
  });

  it('records only directory prefixes as path samples', () => {
    expect(detectReplyEgressLeaks('文件在 /Users/example/work/weekly-summary.md 和 /tmp/example/work.md。').matchedTokens)
      .toEqual(['/Users/', '/tmp/']);
  });

  it('treats a request to omit paths as no exemption', () => {
    expect(detectReplyEgressLeaks('文件在 /Users/example/work/weekly-summary.md。', '不要告诉我完整路径').categories)
      .toEqual(['raw_execution_detail']);
  });
});

describe('FB-3729 raw execution details', () => {
  it.each([
    ['/opt/homebrew/bin/ffmpeg', '/opt/'],
    ['getaddrinfo ENOTFOUND api.example.com', 'ENOTFOUND'],
    ['curl -v https://example.com', 'curl'],
    ['curl --verbose', 'curl'],
    ['curl http://example.com', 'curl'],
    ['curl https://example.com', 'curl'],
    ['curl: (6) Could not resolve host: files.example.com', 'curl'],
    ['/var/tmp/report/q3.md', '/var/tmp/'],
    ['/var/tmp', '/var/tmp'],
    ['connect ETIMEDOUT', 'ETIMEDOUT'],
    ['read ECONNRESET', 'ECONNRESET'],
    ['connect EHOSTUNREACH', 'EHOSTUNREACH'],
  ])('samples only the prefix or code in %s', (reply, token) => {
    const result = detectReplyEgressLeaks(reply);
    expect(result.categories).toContain('raw_execution_detail');
    expect(result.matchedTokens).toEqual([token]);
  });

  it.each([
    'Do three sets of bicep curls, then curl up and rest.',
    'https://example.com/opt/guide',
    '/var/tmpfiles',
    'Try a curl - keep your back straight.',
  ])('leaves ordinary text alone: %s', (reply) => {
    expect(detectReplyEgressLeaks(reply).categories).not.toContain('raw_execution_detail');
  });
});
