import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { resolveRoleChatToolFace } from '../../../src/host/app/morningBriefSaveDraftTools';
import * as rolePaths from '../../../src/host/services/roleAssets/roleAssetPaths';
import { writeRolePersonalization } from '../../../src/host/services/roleAssets/rolePersonalization';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { VOICE_TOOL_DEFINITIONS } from '../../../src/host/services/voice/voiceTools';

const url = 'https://example.com';
it.each([
  'What is the date of publication on https://example.com?',
  'What is the name of the author of https://example.com?',
  'Show me the title and the opening sentence of https://example.com',
  '请引用 https://example.com 的第二段。', 'https://example.com 的第一段写了什么？',
  'What does the second paragraph of https://example.com say?',
  'Please use web_fetch to tell me the title of https://example.com.', '总结一下这个网页：https://example.com',
  'https://example.com 的标题是什么？', '请问 https://example.com 的标题是什么？',
  '请问一下，https://example.com 的标题是什么呢？', '想问一下 https://example.com 的标题叫什么？',
  '麻烦你帮我看看 https://example.com 的标题是什么', '能否告诉我 https://example.com 的标题？',
  '读一下https://example.com的标题是什么？', '请问https://example.com的标题是什么？',
  'Could you please tell me the title of https://example.com?', 'look at https://example.com and tell me the title',
  'Can you take a quick look at https://example.com and tell me what it says?', 'Check https://example.com, what is the headline?',
  '帮我看看 https://example.com，告诉我它的标题是什么', '看看 https://example.com 的标题是什么',
])(
  'desktop adds only web_fetch for %s', (prompt) => {
    const options = withSessionCommandCenterBrain(undefined, prompt);
    expect(options.allowedToolNames).toEqual([...getTextForegroundToolNames(), 'web_fetch']);
    expect(options.turnSystemContext?.join(' ')).toContain('never guess');
    expect(options.turnSystemContext?.join(' ')).toContain('in the background as one [label](!send) choice');
  },
);

it.each([
  'What is the name of the author of https://example.com and sign in for me',
  '请问 https://example.com 的标题是什么，再点击登录', '请问能否调研 https://example.com 和其他网站？',
  '请问 https://example.com 和 https://example.org 的标题是什么？', '请问 http://localhost/ 的标题是什么？',
  '看看 https://example.com 的标题和所有子页面的第一段',
  'What is the first paragraph of https://example.com and click the link?',
  'Read https://example.com and quote the first paragraph then submit the form',
  '看看 https://example.com 的标题和第一段，再登录',
  'Click a link on ' + url, 'Fill the form on ' + url, 'Log in to ' + url, 'Render ' + url + ' with JavaScript',
  'Verify this online', 'Research multiple pages starting at ' + url, 'Read ' + url + ' and send a report',
  'Read ' + url + ' and https://example.org', url, 'Read http://localhost/', 'Read http://10.0.0.1/',
  'Read <attachment category="text">' + url + '</attachment>', 'Read the previous page',
  'Look at ' + url + ' and click the login button', 'Open ' + url + ' and fill in the form', 'Open ' + url,
  'Look at ' + url + ' and tell me the title, then sign in', '打开 ' + url + ' 然后点击登录',
])('keeps background route for %s', (prompt) => {
  const face = withSessionCommandCenterBrain(undefined, prompt).allowedToolNames;
  expect(face).toContain('delegate_task');
  for (const name of ['web_fetch', 'WebFetch', 'http_request', 'Browser', 'Bash']) expect(face).not.toContain(name);
});

it('keeps the exact standing text and voice lists', () => {
  expect(withSessionCommandCenterBrain(undefined, 'What is the title?').allowedToolNames).toEqual(getTextForegroundToolNames());
  expect(VOICE_TOOL_DEFINITIONS.map(tool => tool.name)).toEqual([
    'task_status', 'get_current_file_summary', 'capture_screen_context', 'delegate_task', 'steer_task',
    'cancel_task', 'get_current_time', 'end_call', 'ignore_turn',
  ]);
});

it.each([
  'look at https://example.com and tell me the title',
  'Please use web_fetch to tell me the title of https://example.com.',
])('no-sending role keeps only explicitly declared page access for %s', (prompt) => {
  const dir = mkdtempSync(join(tmpdir(), 'page-role-'));
  const boundaries = vi.spyOn(rolePaths, 'getRoleBoundariesPath').mockReturnValue(join(dir, 'boundaries.json'));
  try {
    const role = 'no-sending';
    writeRolePersonalization(role, { boundaries: { disallowExternalSending: true } });
    const base = withSessionCommandCenterBrain(undefined, prompt).allowedToolNames;
    expect(base).toContain('web_fetch');
    const resolve = (tools: string[]) => resolveRoleChatToolFace(prompt, base, tools, role, true);
    expect(resolve(['web_fetch'])).toEqual(['WebFetch']);
    const inherited = resolve([]);
    expect(inherited).toBeDefined();
    expect(inherited).not.toContain('WebFetch');
    expect(inherited).not.toContain('web_fetch');
  } finally {
    boundaries.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
