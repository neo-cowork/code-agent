import { describe, expect, it } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

// 中文设置里的技能 / 连接器 / 授权文案不许再混进这些英文词。
// 只扫字符串值：noMatchingSkill 这类 key 是代码标识符，不是用户看到的文案。
const FORBIDDEN = /\bSkills?\b|\bConnector\b|Canonical URL|\bScope\b|(?<![\w@/-])[Ss]ervers?(?![\w-])/;

// 模型思考 / 系统诊断 / 搜索分享 / 自定义人格里的中文文案不许混入未豁免英文词。
// Max 与 UPLOAD_TOKEN 保持大小写敏感校验，token / hooks / agent / AI coworker 及英文状态徽标忽略大小写。
const MODELS_CASE_SENSITIVE_FORBIDDEN = /\bMax\b|\bUPLOAD_TOKEN\b/;
const MODELS_CASE_INSENSITIVE_FORBIDDEN = /\btokens?\b|\bhooks?\b|\bagents?\b|\bAI coworker\b|\b(?:pass|warn|fail|skip)\b/i;

const MODELS_EXEMPTIONS: Readonly<Record<string, readonly string[]>> = {
  'settings.search.externalSources.minimax-search.placeholder': ['MiniMax Token Plan'],
  'settings.soul.placeholder': ['Agent Neo'],
};

function collectForbidden(
  node: unknown,
  keyPath: string,
  hits: string[],
  matchers: readonly RegExp[] = [FORBIDDEN],
  exemptionsByPath?: Readonly<Record<string, readonly string[]>>,
): void {
  if (typeof node === 'string') {
    let candidate = node;
    const exemptions = exemptionsByPath?.[keyPath];
    if (exemptions) {
      for (const phrase of exemptions) {
        candidate = candidate.replaceAll(phrase, '');
      }
    }
    if (matchers.some((pattern) => pattern.test(candidate))) {
      hits.push(`${keyPath}: ${JSON.stringify(node)}`);
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) =>
      collectForbidden(item, `${keyPath}[${index}]`, hits, matchers, exemptionsByPath),
    );
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      collectForbidden(value, `${keyPath}.${key}`, hits, matchers, exemptionsByPath);
    }
  }
}

describe('zh settings skills / mcp / plugins copy', () => {
  it('string values do not mix Skill, Connector, Canonical URL, Scope, or server into Chinese', () => {
    const hits: string[] = [];
    collectForbidden(zh.settings.skills, 'settings.skills', hits);
    collectForbidden(zh.settings.mcp, 'settings.mcp', hits);
    collectForbidden(zh.settings.plugins, 'settings.plugins', hits);
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('model thinking / providerDoctor / search / soul Chinese copy avoids unexempted English mixing', () => {
    const hits: string[] = [];
    const matchers = [MODELS_CASE_SENSITIVE_FORBIDDEN, MODELS_CASE_INSENSITIVE_FORBIDDEN];
    collectForbidden(zh.settings.model.models.thinking, 'settings.model.models.thinking', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.providerDoctor.categoryLabels, 'settings.providerDoctor.categoryLabels', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.providerDoctor.statusLabels, 'settings.providerDoctor.statusLabels', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.providerDoctor.fixLabels, 'settings.providerDoctor.fixLabels', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.search.externalSources, 'settings.search.externalSources', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.search.shareService, 'settings.search.shareService', hits, matchers, MODELS_EXEMPTIONS);
    collectForbidden(zh.settings.soul, 'settings.soul', hits, matchers, MODELS_EXEMPTIONS);
    expect(hits, hits.join('\n')).toEqual([]);
  });
});

describe('composer skill copy', () => {
  it('uses Chinese terms for skills in drafts, slash commands and ZIP installation', () => {
    const hits: string[] = [];
    collectForbidden(zh.skillDraft, 'zh.skillDraft', hits);
    collectForbidden(zh.slashSelect, 'zh.slashSelect', hits);
    collectForbidden(zh.confirmPrompts.installSkill, 'zh.confirmPrompts.installSkill', hits);
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('describes draft origins without internal terminology in either language', () => {
    const hits: string[] = [];
    const jargon = [/沉淀|蒸馏|distill/i];
    collectForbidden(zh.skillDraft, 'zh.skillDraft', hits, jargon);
    collectForbidden(en.skillDraft, 'en.skillDraft', hits, jargon);
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
