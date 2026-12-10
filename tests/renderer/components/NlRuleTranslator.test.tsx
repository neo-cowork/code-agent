// ============================================================================
// NlRuleTranslator 组件测试（N-PERM-NL-RULES-K1 验收 ①⑤ renderer 侧）
// ----------------------------------------------------------------------------
// 复述卡形状、确认/取消的保存语义（确认 → 现有 settings set 路径；取消 → 零写入）、
// unrecognized 的固定话术与「没有确认按钮」、protected 只给「先问我/永不」。
// 路由返回一律用共享类型 PermissionTranslateResult 构造（真实形状，不手搓假形状）。
// ============================================================================

// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import {
  NL_RULE_TEXT,
  type PermissionTranslateResult,
} from '../../../src/shared/permissionRuleTranslate';

const invokeDomain = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: vi.fn(), off: vi.fn() },
}));

import { NlRuleTranslator } from '../../../src/renderer/components/features/settings/permissions/NlRuleTranslator';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const SAVED = {
  permissions: {
    deny: ['Bash(rm -rf /)'],
    ask: ['Bash(git push *)'],
    allow: ['Read'],
  },
};

function okResult(overrides: Partial<PermissionTranslateResult> = {}): PermissionTranslateResult {
  return {
    status: 'ok',
    draft: {
      tool: 'Bash',
      pattern: 'rm *',
      behavior: 'ask',
      examples: { hit: ['rm -rf ./build', 'rm notes.txt'], miss: ['ls -la', 'cat a.txt'] },
    },
    rule: 'Bash(rm *)',
    behavior: 'ask',
    restatement: '用终端运行 rm 开头的命令时 → 先问你',
    examples: { hit: ['rm -rf ./build', 'rm notes.txt'], miss: ['ls -la', 'cat a.txt'] },
    ...overrides,
  };
}

function setCalls(): unknown[][] {
  return invokeDomain.mock.calls.filter((call) => call[1] === 'set');
}

async function translateWith(sentence: string, result: PermissionTranslateResult | { reject: Error }) {
  invokeDomain.mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(SAVED);
    if (domain === IPC_DOMAINS.PERMISSION_TRANSLATE && action === 'translate') {
      return 'reject' in result ? Promise.reject(result.reject) : Promise.resolve(result);
    }
    return Promise.resolve(undefined);
  });
  render(<NlRuleTranslator />);
  fireEvent.change(screen.getByTestId('nl-rule-input'), { target: { value: sentence } });
  fireEvent.click(screen.getByTestId('nl-rule-translate'));
  await waitFor(() => {
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.PERMISSION_TRANSLATE, 'translate', { sentence });
  });
}

beforeEach(() => {
  invokeDomain.mockReset();
  invokeDomain.mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(SAVED);
    return Promise.resolve(undefined);
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
});

describe('已保存规则的白话对照', () => {
  it('挂载即列出已存规则 + describeRule 白话', async () => {
    render(<NlRuleTranslator />);
    await waitFor(() => {
      expect(screen.getByTestId('nl-saved-rules').textContent).toContain('Bash(rm -rf /)');
    });
    expect(screen.getByTestId('nl-saved-rules').textContent).toContain('用终端运行 rm -rf / 这条命令时 → 一律禁止');
    expect(screen.getByTestId('nl-saved-rules').textContent).toContain('用终端运行 git push 开头的命令时 → 先问你');
    expect(screen.getByTestId('nl-saved-rules').textContent).toContain('读取任何文件时 → 直接执行，不再询问');
  });
});

describe('验收①：确认保存 / 取消零写入', () => {
  it('确认 → 经现有 settings set 路径把规则并入对应列表', async () => {
    await translateWith('删文件之前先问我', okResult());
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-card')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('nl-rule-confirm'));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
        permissions: { ask: ['Bash(git push *)', 'Bash(rm *)'] },
      });
    });
    expect(setCalls()).toHaveLength(1);
  });

  it('同一规则已在列表里 → 不重复追加', async () => {
    await translateWith('强制推送先问我', okResult({ rule: 'Bash(git push *)' }));
    fireEvent.click(await screen.findByTestId('nl-rule-confirm'));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
        permissions: { ask: ['Bash(git push *)'] },
      });
    });
  });

  it('切行为档后确认 → 按所选档位列表保存', async () => {
    await translateWith('删文件之前先问我', okResult());
    fireEvent.change(screen.getByTestId('nl-rule-behavior'), { target: { value: 'deny' } });
    // 换档后复述即时跟随
    expect(screen.getByTestId('nl-rule-restatement').textContent).toContain('一律禁止');
    fireEvent.click(screen.getByTestId('nl-rule-confirm'));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
        permissions: { deny: ['Bash(rm -rf /)', 'Bash(rm *)'] },
      });
    });
  });

  it('取消 → 卡片关闭，零 set 调用', async () => {
    await translateWith('删文件之前先问我', okResult());
    fireEvent.click(screen.getByTestId('nl-rule-cancel'));
    expect(screen.queryByTestId('nl-rule-card')).toBeNull();
    expect(setCalls()).toEqual([]);
  });
});

describe('验收⑤：识别不了 / 受保护的用户话术', () => {
  it('unrecognized：固定话术逐字出现，且没有确认按钮', async () => {
    const unrecognized: PermissionTranslateResult = {
      status: 'unrecognized',
      reasonText: NL_RULE_TEXT.unrecognizedReason,
    };
    await translateWith('涉及客户隐私的事先问我', unrecognized);
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-unrecognized-reason').textContent).toBe(NL_RULE_TEXT.unrecognizedReason);
    });
    expect(screen.getByTestId('nl-rule-unrecognized-reason').textContent).toContain('这条我没法可靠识别');
    expect(screen.queryByTestId('nl-rule-confirm')).toBeNull();
    expect(screen.queryByTestId('nl-rule-cancel')).toBeNull();
    expect(setCalls()).toEqual([]);
  });

  it('protected：固定话术出现，行为档只剩「先问我 / 永不」，确认按所选档保存', async () => {
    const protectedResult: PermissionTranslateResult = {
      status: 'protected',
      draft: { tool: 'Bash', pattern: 'sudo *', behavior: 'allow', examples: { hit: ['sudo x'], miss: ['ls'] } },
      rule: 'Bash(sudo *)',
      reasonText: NL_RULE_TEXT.protectedReason,
    };
    await translateWith('sudo 命令直接放行', protectedResult);
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-reason').textContent).toBe(NL_RULE_TEXT.protectedReason);
    });
    expect(screen.getByTestId('nl-rule-reason').textContent).toContain('不会帮你设成自动放行');
    const behaviorSelect = screen.getByTestId('nl-rule-behavior') as HTMLSelectElement;
    const optionValues = [...behaviorSelect.querySelectorAll('option')].map((option) => option.value);
    expect(optionValues).toEqual(['ask', 'deny', 'handback']);
    expect(behaviorSelect.value).toBe('ask');

    fireEvent.click(screen.getByTestId('nl-rule-confirm'));
    await waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
        permissions: { ask: ['Bash(git push *)', 'Bash(sudo *)'] },
      });
    });
  });

  it('冲突：话术说明更严的生效，行为档默认已上调', async () => {
    const conflicted = okResult({
      behavior: 'deny',
      restatement: '用终端运行 rm 开头的命令时 → 一律禁止',
      conflict: { existingRule: 'Bash(rm -rf *)', existingBehavior: 'deny', effectiveBehavior: 'deny' },
      reasonText: NL_RULE_TEXT.conflictNote('Bash(rm -rf *)', 'deny'),
    });
    await translateWith('删文件之前先问我', conflicted);
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-reason').textContent).toContain('更严的那条会生效');
    });
    expect((screen.getByTestId('nl-rule-behavior') as HTMLSelectElement).value).toBe('deny');
  });
});

// 返修 r6（PR #2911 Important 3 的界面侧同类）：规则「是不是同一条」只看 档位+规则+角色，
// 短语不在里面——同一条「我说了才做」换了触发短语再确认，旧实现当成已存在原样写回，
// 提示「已保存」但新短语被悄悄丢掉，旧短语继续生效。
describe('K2：同一条 preapprove 规则换短语再确认 → 保存的是卡上这组短语', () => {
  it('已存旧短语，卡上是新短语 → set 写入新短语，不重复追加', async () => {
    const saved = {
      permissions: {
        deny: [], ask: [], allow: [],
        nlRules: [
          { behavior: 'handback', rule: 'Bash(npm publish *)' },
          { behavior: 'preapprove', rule: 'Bash(npm publish *)', phrases: ['旧口令'] },
        ],
      },
    };
    const result = okResult({
      draft: {
        tool: 'Bash', pattern: 'npm publish *', behavior: 'preapprove', phrases: ['新口令'],
        examples: { hit: ['npm publish --tag next'], miss: ['npm test'] },
      },
      rule: 'Bash(npm publish *)',
      behavior: 'preapprove',
      phrases: ['新口令'],
      examples: { hit: ['npm publish --tag next'], miss: ['npm test'] },
    });
    invokeDomain.mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(saved);
      if (domain === IPC_DOMAINS.PERMISSION_TRANSLATE && action === 'translate') return Promise.resolve(result);
      return Promise.resolve(undefined);
    });
    render(<NlRuleTranslator />);
    fireEvent.change(screen.getByTestId('nl-rule-input'), { target: { value: '说新口令才发包' } });
    fireEvent.click(screen.getByTestId('nl-rule-translate'));
    fireEvent.click(await screen.findByTestId('nl-rule-confirm'));
    await waitFor(() => {
      expect(setCalls()).toHaveLength(1);
    });
    expect(setCalls()[0][2]).toEqual({
      permissions: {
        nlRules: [
          { behavior: 'handback', rule: 'Bash(npm publish *)' },
          { behavior: 'preapprove', rule: 'Bash(npm publish *)', phrases: ['新口令'] },
        ],
      },
    });
  });
});

// N-PERM-NL-RULES-K2-FU1：终端命令的「我说了才做」在后台运行里仍会先问，白话对照与确认卡都要说出来。
const BACKGROUND_NOTE = '后台运行（定时任务、角色自己做事）时，终端命令仍会先问你，说了约定的话也一样';

describe('K2-FU1：preapprove 终端规则的白话对照 / 确认卡附后台提示', () => {
  it('已存 preapprove Bash 规则的白话含提示；preapprove 非终端与 handback Bash 不含', async () => {
    const saved = {
      permissions: {
        deny: [], ask: [], allow: [],
        nlRules: [
          { behavior: 'preapprove', rule: 'Bash(echo *)', phrases: ['确认回显'] },
          { behavior: 'preapprove', rule: 'Read(docs/**)', phrases: ['确认查阅'] },
          { behavior: 'handback', rule: 'Bash(rm *)' },
        ],
      },
    };
    invokeDomain.mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(saved);
      return Promise.resolve(undefined);
    });
    render(<NlRuleTranslator />);
    const rows = await screen.findAllByTestId('nl-saved-structured-rule');
    expect(rows).toHaveLength(3);
    const [bashRow, readRow, handbackRow] = rows.map((row) => row.textContent ?? '');
    expect(bashRow).toContain('「确认回显」');
    expect(bashRow).toContain(BACKGROUND_NOTE);
    expect(readRow).toContain('「确认查阅」');
    expect(readRow).not.toContain(BACKGROUND_NOTE);
    expect(handbackRow).not.toContain(BACKGROUND_NOTE);
  });

  it('确认卡：preapprove Bash 草稿的复述含提示，切到「先问我」后提示消失', async () => {
    await translateWith('我说「确认报时」的时候，date 命令直接跑，不用问', okResult({
      draft: {
        tool: 'Bash', pattern: 'date *', behavior: 'preapprove', phrases: ['确认报时'],
        examples: { hit: ['date +%H:%M'], miss: ['ls -la'] },
      },
      rule: 'Bash(date *)',
      behavior: 'preapprove',
      phrases: ['确认报时'],
      examples: { hit: ['date +%H:%M'], miss: ['ls -la'] },
    }));
    const restatement = await screen.findByTestId('nl-rule-restatement');
    expect(restatement.textContent).toContain(BACKGROUND_NOTE);
    fireEvent.change(screen.getByTestId('nl-rule-behavior'), { target: { value: 'ask' } });
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-restatement').textContent).not.toContain(BACKGROUND_NOTE);
    });
  });
});

describe('通道故障呈现', () => {
  it('路由错误（模型不可用）→ 错误行展示 message，输入保留', async () => {
    await translateWith('删文件之前先问我', { reject: new Error(NL_RULE_TEXT.modelUnavailable) });
    await waitFor(() => {
      expect(screen.getByTestId('nl-rule-error').textContent).toBe(NL_RULE_TEXT.modelUnavailable);
    });
    expect(screen.queryByTestId('nl-rule-card')).toBeNull();
    expect(setCalls()).toEqual([]);
  });
});

// The rule preview follows the UI language: fixed words, quote style and behaviour names come from the
// language pack; the phrase the user typed and the rule's own command text are shown exactly as written.
const CJK_TEXT = /[\p{Script=Han}「」『』（）：，。、；！？“”‘’]/u;

function publishPreview(): PermissionTranslateResult {
  return okResult({
    draft: {
      tool: 'Bash', pattern: 'npm publish *', behavior: 'preapprove', phrases: ['ship it', 'go ahead and publish'],
      examples: { hit: ['npm publish --tag next'], miss: ['npm test'] },
    },
    rule: 'Bash(npm publish *)',
    behavior: 'preapprove',
    phrases: ['ship it', 'go ahead and publish'],
    restatement: undefined,
    examples: { hit: ['npm publish --tag next'], miss: ['npm test'] },
  });
}

const SAVED_MIXED = {
  permissions: {
    deny: ['Bash(rm -rf /)'], ask: ['Edit(src/**)'], allow: ['Read'],
    nlRules: [
      { behavior: 'preapprove', rule: 'Bash(npm publish *)', phrases: ['ship it'] },
      { behavior: 'handback', rule: 'mail_send', roleId: 'release-manager' },
    ],
  },
};

async function previewIn(language: 'en' | 'zh') {
  useAppStore.setState({ language });
  invokeDomain.mockImplementation((domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return Promise.resolve(SAVED_MIXED);
    if (domain === IPC_DOMAINS.PERMISSION_TRANSLATE && action === 'translate') return Promise.resolve(publishPreview());
    return Promise.resolve(undefined);
  });
  render(<NlRuleTranslator />);
  fireEvent.change(screen.getByTestId('nl-rule-input'), { target: { value: 'Only publish to npm when I say ship it' } });
  fireEvent.click(screen.getByTestId('nl-rule-translate'));
  await screen.findByTestId('nl-rule-card');
  await screen.findAllByTestId('nl-saved-structured-rule');
}

describe('rule preview follows the UI language', () => {
  it('en: restated rule, phrase list, behaviour names and saved rules have no Chinese', async () => {
    await previewIn('en');
    expect(screen.getByTestId('nl-rule-restatement').textContent).toBe(
      'When running commands that start with npm publish in the terminal → do it without asking only when your message opens with '
      + '"ship it" / "go ahead and publish"; otherwise ask you first. In background runs (scheduled tasks, roles working on their own), '
      + 'terminal commands still ask you first, even after the agreed phraseBash(npm publish *)',
    );
    expect(screen.getByTestId('nl-rule-phrases').textContent).toBe(
      'Agreed phrases (acts without asking only when one opens your message)"ship it" / "go ahead and publish"',
    );
    const options = Array.from(screen.getByTestId('nl-rule-behavior').querySelectorAll('option')).map((option) => option.textContent);
    expect(options).toEqual(['Do it', 'Ask me first', 'Never', 'Only when I say so', 'Hand back to me']);
    const saved = screen.getByTestId('nl-saved-rules').textContent ?? '';
    expect(saved).toContain('When running the command rm -rf / in the terminal → never allowed');
    expect(saved).toContain('When changing files under src → ask you first');
    expect(saved).toContain('When reading any file → do it without asking');
    expect(saved).toContain('When sending email → stop and hand this step back for you to do yourself; this does not count as a failure (applies only to release-manager)');
    // Whole component: nothing Chinese is left, and the typed phrase is untouched.
    const all = screen.getByTestId('nl-rule-translator').textContent ?? '';
    expect(all).not.toMatch(CJK_TEXT);
    expect(all).toContain('"ship it"');
  });

  it('en: a Chinese phrase typed by the user is shown as typed, inside English quotes', async () => {
    useAppStore.setState({ language: 'en' });
    await translateWith('说新口令才发包', okResult({
      draft: { tool: 'Read', pattern: 'docs/**', behavior: 'preapprove', phrases: ['新口令'], examples: { hit: ['docs/a.md'], miss: ['src/a.ts'] } },
      rule: 'Read(docs/**)', behavior: 'preapprove', phrases: ['新口令'], restatement: undefined,
      examples: { hit: ['docs/a.md'], miss: ['src/a.ts'] },
    }));
    const restatement = (await screen.findByTestId('nl-rule-restatement')).textContent ?? '';
    expect(restatement).toContain('opens with "新口令"; otherwise ask you first');
    expect(restatement.replace('新口令', '')).not.toMatch(CJK_TEXT);
    expect(screen.getByTestId('nl-rule-phrases').textContent).toContain('"新口令"');
  });

  it('zh: the same preview keeps the current Chinese output', async () => {
    await previewIn('zh');
    expect(screen.getByTestId('nl-rule-restatement').textContent).toBe(
      '用终端运行 npm publish 开头的命令时 → 只有你在这轮开头说了 「ship it」 / 「go ahead and publish」 才直接做；没说就先问你。'
      + '后台运行（定时任务、角色自己做事）时，终端命令仍会先问你，说了约定的话也一样Bash(npm publish *)',
    );
    expect(screen.getByTestId('nl-rule-phrases').textContent).toBe(
      '约定的话（出现在你那轮开头才直接做）「ship it」 / 「go ahead and publish」',
    );
    const options = Array.from(screen.getByTestId('nl-rule-behavior').querySelectorAll('option')).map((option) => option.textContent);
    expect(options).toEqual(['直接做', '先问我', '永不', '我说了才做', '交回我亲手做']);
    const saved = screen.getByTestId('nl-saved-rules').textContent ?? '';
    expect(saved).toContain('用终端运行 rm -rf / 这条命令时 → 一律禁止');
    expect(saved).toContain('改动 src 下的文件时 → 先问你');
    expect(saved).toContain('读取任何文件时 → 直接执行，不再询问');
    expect(saved).toContain('发邮件时 → 停下来交回给你亲自做，这一步不算失败（只对「release-manager」生效）');
  });
});
