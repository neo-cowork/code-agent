// ============================================================================
// ConversationReview Tests — 运行时 skill 自沉淀的 LLM 复盘链
// 测试：skill 名规整、复盘 JSON 解析、prompt 组装、优雅降级（模型失败/超时/太短）
// ============================================================================

import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks ──

// The shared Electron alias mock uses a fixed userData path. Use real platform
// paths so the config service reads this suite's isolated directory.
vi.unmock('electron');

const configDir = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'conversation-review-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  // Clear any cached app paths from the shared setup before loading ConfigService.
  vi.resetModules();
  return dir;
});

const quickModelMocks = vi.hoisted(() => ({
  memoryTask: vi.fn<(prompt: string, maxTokens?: number) => Promise<{ success: boolean; content?: string; error?: string }>>(),
}));

vi.mock('../../../src/host/model/quickModel', () => ({
  memoryTask: quickModelMocks.memoryTask,
}));

import {
  toSkillName,
  isLowValueSkillName,
  parseReviewedSkill,
  buildReviewSnippet,
  buildReviewPrompt,
  reviewConversationForSkill,
} from '../../../src/host/lightMemory/conversationReview';
import { SKILL_REVIEW, SESSION_JUDGE } from '../../../src/shared/constants';
import { getConfigService } from '../../../src/host/services/core/configService';

const englishRule = 'write "description" and "applicability.semantic" in English';
const LEGACY_NOTICE =
  '【历史恢复提示】原始 user 消息缺失；以下内容由脱敏后的 telemetry 重建，不是用户原话。路径、标识符、数字和敏感值可能已被缩写或替换，不要将它们当作可直接执行的精确文件或命令目标。';
const chineseConversation = {
  userMessages: ['怎么准备采购比价表？', '记住要对齐含税价。'],
  lastAssistant: '收到。',
};

const CONTAINS_CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;

const outlineArtifactCase = {
  inputName: 'generating-ai-agent-architecture-ppt',
  canonicalName: 'generating-presentation-from-outline',
  description: 'Create an AI Agent architecture presentation with a specific theme.',
  body: [
    '## Steps',
    '1. Convert the outline into slide titles and bullets.',
    '2. Generate slides.json and page prompts.',
    '3. Generate background images.',
    '4. Merge text and images into PPTX/PDF.',
    '## Verification',
    '- Render the deck in a browser and capture screenshots.',
  ].join('\n'),
  zhDescription: '按结构化大纲制作演示稿的通用方法，含每页内容、配图提示、合成和成稿检查。',
  enDescription: 'Create a reusable presentation workflow from a structured outline, including slide data, visual prompts, synthesis, and verification.',
} as const;

const briefArtifactCase = {
  inputName: 'generating-ai-agent-architecture-ppt',
  canonicalName: 'generating-presentation-from-brief',
  description: 'Create an AI Agent architecture presentation with a specific theme.',
  body: [
    '## Steps',
    '1. Turn the brief into slide titles and bullets.',
    '2. Generate slides.json and page prompts.',
    '3. Generate background images.',
    '4. Merge text and images into PPTX/PDF.',
    '## Verification',
    '- Render the deck in a browser and capture screenshots.',
  ].join('\n'),
  zhDescription: '按需求说明或主题制作演示稿的通用方法，含结构、视觉方向、合成和成稿检查。',
  enDescription: 'Create a reusable presentation workflow from a brief or topic, including structure, visual direction, synthesis, and verification.',
} as const;

const posterArtifactCase = {
  inputName: 'creating-ai-agent-poster',
  canonicalName: 'generating-poster-from-brief',
  description: 'Create an AI Agent poster with a specific theme.',
  body: [
    '## Steps',
    '1. Draft the layout direction.',
    '2. Generate image assets.',
    '3. Export PDF and render the result.',
    '## Verification',
    '- Capture a browser screenshot for visual review.',
  ].join('\n'),
  zhDescription: '按需求说明制作海报或信息图的通用方法，含版式、素材生成、导出和成稿检查。',
  enDescription: 'Create a reusable poster or infographic workflow from a brief, including layout direction, asset generation, export, and verification.',
} as const;

const htmlArtifactCase = {
  inputName: 'creating-ai-agent-html-presentation',
  canonicalName: 'creating-interactive-html-presentation',
  description: 'Create an AI Agent interactive HTML presentation with a specific theme.',
  body: [
    '## Steps',
    '1. Build the page structure in HTML and CSS.',
    '2. Use responsive layout for each slide.',
    '3. Deliver the result in a browser.',
    '## Verification',
    '- Capture browser screenshots for visual review.',
  ].join('\n'),
  zhDescription: '制作可交互网页演示稿的通用方法，含页面结构、自适应排版、浏览器展示和成稿检查。',
  enDescription: 'Create a reusable interactive HTML presentation workflow, including page structure, responsive layout, browser delivery, and verification.',
} as const;

const artifactCanonicalCases = [outlineArtifactCase, briefArtifactCase, posterArtifactCase, htmlArtifactCase] as const;

function artifactReviewJson(inputName: string, description: string, body: string): string {
  return JSON.stringify({
    shouldCreate: true,
    signal: 'reusable_workflow',
    name: inputName,
    description,
    applicability: {
      semantic: '当前任务需要制作可复用的视觉产物',
      requires_tools: [],
      platforms: [],
      required_env: [],
      requires_paths: [],
    },
    body,
  });
}

beforeAll(async () => {
  await writeFile(join(configDir, 'config.json'), JSON.stringify({ ui: { language: 'en' } }));
  expect(await getConfigService().reloadFromDisk()).toBe(true);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(configDir, { recursive: true, force: true });
});

beforeEach(() => {
  quickModelMocks.memoryTask.mockReset();
});

// ── toSkillName ──

describe('toSkillName', () => {
  it('规整为 kebab-case', () => {
    expect(toSkillName('Deploy Tauri macOS')).toBe('deploy-tauri-macos');
    expect(toSkillName('部署 Tauri / macOS!!')).toBe('tauri-macos');
    expect(toSkillName('  --foo__bar--  ')).toBe('foo-bar');
  });

  it('超长截断且不留尾部连字符', () => {
    const name = toSkillName('a'.repeat(80));
    expect(name.length).toBeLessThanOrEqual(48);
    expect(name.endsWith('-')).toBe(false);
  });
});

// ── isLowValueSkillName ──

describe('isLowValueSkillName', () => {
  it('泛词 → 低价值', () => {
    for (const n of ['helper', 'utils', 'tools', 'workflow', 'data', 'files', 'general', 'skill']) {
      expect(isLowValueSkillName(n)).toBe(true);
    }
  });

  it('纯工具名拼接 → 低价值', () => {
    for (const n of ['bash-bash-bash', 'grep-read-edit', 'run-bash', 'read-write-edit', 'BASH-BASH-BASH-BASH']) {
      expect(isLowValueSkillName(n)).toBe(true);
    }
  });

  it('空名 → 低价值', () => {
    expect(isLowValueSkillName('')).toBe(true);
    expect(isLowValueSkillName('  !!  ')).toBe(true);
  });

  it('有意义的意图名 → 放行', () => {
    for (const n of ['deploying-tauri-macos', 'extracting-pdf-tables', 'migrating-database-schema', 'read-pdf-tables', 'run-eval-suite']) {
      expect(isLowValueSkillName(n)).toBe(false);
    }
  });
});

// ── parseReviewedSkill ──

describe('parseReviewedSkill', () => {
  const valid = {
    shouldCreate: true,
    signal: 'user_correction',
    name: 'deploy-tauri-macos',
    description: '在 macOS 上打包并安装 Tauri 应用的标准流程',
    applicability: {
      semantic: '当前任务需要在 macOS 上部署 Tauri 桌面应用',
      requires_tools: ['Bash'],
      platforms: ['darwin'],
      required_env: [],
      requires_paths: ['package.json'],
    },
    body: '## 步骤\n1. typecheck\n2. cargo tauri build\n3. 用安装脚本而非手动 cp',
  };

  it('解析合法 JSON', () => {
    const r = parseReviewedSkill(JSON.stringify(valid));
    expect(r).not.toBeNull();
    expect(r!.name).toBe('deploy-tauri-macos');
    expect(r!.signal).toBe('user_correction');
    expect(r!.body).toContain('[IF 当前任务需要在 macOS 上部署 Tauri 桌面应用]');
    expect(r!.applicability).toEqual({
      semantic: '当前任务需要在 macOS 上部署 Tauri 桌面应用',
      requiresTools: ['Bash'],
      platforms: ['darwin'],
      requiredEnv: [],
      requiresPaths: ['package.json'],
    });
    expect(r!.body).toContain('cargo tauri build');
  });

  it('缺少有效适用条件 → null，生成侧不得产出无边界草稿', () => {
    const withoutApplicability = { ...valid } as Record<string, unknown>;
    delete withoutApplicability.applicability;
    expect(parseReviewedSkill(JSON.stringify(withoutApplicability))).toBeNull();
    expect(parseReviewedSkill(JSON.stringify({
      ...valid,
      applicability: { semantic: '   ' },
    }))).toBeNull();
  });

  it('容忍 JSON 前后有多余文字 / 代码块包裹', () => {
    const wrapped = '好的，结论如下：\n```json\n' + JSON.stringify(valid) + '\n```\n以上。';
    expect(parseReviewedSkill(wrapped)).not.toBeNull();
  });

  it('shouldCreate=false → null（本轮不沉淀）', () => {
    expect(parseReviewedSkill(JSON.stringify({ ...valid, shouldCreate: false }))).toBeNull();
  });

  it('缺 name / description / body 任一 → null', () => {
    expect(parseReviewedSkill(JSON.stringify({ ...valid, name: '' }))).toBeNull();
    expect(parseReviewedSkill(JSON.stringify({ ...valid, description: '' }))).toBeNull();
    expect(parseReviewedSkill(JSON.stringify({ ...valid, body: '   ' }))).toBeNull();
  });

  it('非法 / 缺失 signal → 兜底为 reusable_workflow', () => {
    expect(parseReviewedSkill(JSON.stringify({ ...valid, signal: 'garbage' }))!.signal).toBe('reusable_workflow');
    const noSig = { ...valid } as Record<string, unknown>;
    delete noSig.signal;
    expect(parseReviewedSkill(JSON.stringify(noSig))!.signal).toBe('reusable_workflow');
  });

  it('无 JSON / 坏 JSON → null', () => {
    expect(parseReviewedSkill('完全没有 JSON')).toBeNull();
    expect(parseReviewedSkill('{ 坏的: }')).toBeNull();
  });

  it('name 会被规整为 kebab-case', () => {
    expect(parseReviewedSkill(JSON.stringify({ ...valid, name: 'Deploy Tauri macOS' }))!.name).toBe('deploy-tauri-macos');
  });

  it('低价值名（泛词 / 纯工具名拼接）→ null', () => {
    expect(parseReviewedSkill(JSON.stringify({ ...valid, name: 'bash-bash-bash' }))).toBeNull();
    expect(parseReviewedSkill(JSON.stringify({ ...valid, name: 'helper' }))).toBeNull();
    expect(parseReviewedSkill(JSON.stringify({ ...valid, name: 'tools' }))).toBeNull();
  });

  it('主题级 PPT 草稿且只有空泛方法 → null', () => {
    const r = parseReviewedSkill(JSON.stringify({
      ...valid,
      signal: 'reusable_workflow',
      name: 'creating-ai-product-manager-presentation',
      description: 'Create a professional AI product manager transformation presentation.',
      body: [
        '## When to use',
        'Create a presentation on AI product manager transformation.',
        '## Steps',
        '1. Define content structure with market trends and core competencies.',
        '2. Choose a professional style.',
        '3. Deliver it to the user.',
        '## Verification',
        '- Check content accuracy and style consistency.',
      ].join('\n'),
    }));
    expect(r).toBeNull();
  });

  it('跨主题 PPT 工作流名 → 放行', () => {
    const r = parseReviewedSkill(JSON.stringify({
      ...valid,
      signal: 'reusable_workflow',
      name: 'generating-ppt-from-outline',
      description: 'Generate a presentation from a structured outline.',
      body: [
        '## Steps',
        '1. Convert the outline into slide titles and bullets.',
        '2. Generate slides.json and page prompts.',
        '3. Synthesize PPTX/PDF and review the browser export.',
      ].join('\n'),
    }));
    expect(r).not.toBeNull();
    expect(r!.name).toBe('generating-ppt-from-outline');
  });

  it('主题级 PPT 但有可迁移方法 → 归并成通用工作流名', () => {
    const r = parseReviewedSkill(JSON.stringify({
      ...valid,
      signal: 'reusable_workflow',
      name: 'generating-ai-agent-architecture-ppt',
      description: 'Create an AI Agent architecture PPT with a specific theme.',
      body: [
        '## Steps',
        '1. Convert the brief into a slide outline.',
        '2. Generate slides.json and page prompts.',
        '3. Generate background images.',
        '4. Merge text and images into PPTX/PDF.',
        '## Verification',
        '- Render the deck in a browser and capture screenshots.',
      ].join('\n'),
    }), 'en');
    expect(r).not.toBeNull();
    expect(r!.name).toBe('generating-presentation-from-outline');
    expect(r!.description).toContain('structured outline');
  });

  for (const artifactCase of artifactCanonicalCases) {
    it(`zh：主题级名称归并为 ${artifactCase.canonicalName} 且描述为中文`, () => {
      const r = parseReviewedSkill(
        artifactReviewJson(artifactCase.inputName, artifactCase.description, artifactCase.body),
        'zh',
      );
      expect(r).not.toBeNull();
      expect(r!.name).toBe(artifactCase.canonicalName);
      expect(r!.description).toBe(artifactCase.zhDescription);
      expect(r!.description).toMatch(CONTAINS_CJK);
    });

    it(`en：主题级名称归并为 ${artifactCase.canonicalName} 且描述为英文`, () => {
      const r = parseReviewedSkill(
        artifactReviewJson(artifactCase.inputName, artifactCase.description, artifactCase.body),
        'en',
      );
      expect(r).not.toBeNull();
      expect(r!.name).toBe(artifactCase.canonicalName);
      expect(r!.description).toBe(artifactCase.enDescription);
      expect(r!.description).not.toMatch(CONTAINS_CJK);
    });
  }

  it('省略 language 时按基础中文 prompt 使用中文描述', () => {
    const r = parseReviewedSkill(artifactReviewJson(
      outlineArtifactCase.inputName,
      outlineArtifactCase.description,
      outlineArtifactCase.body,
    ));
    expect(r).not.toBeNull();
    expect(r!.name).toBe(outlineArtifactCase.canonicalName);
    expect(r!.description).toBe(outlineArtifactCase.zhDescription);
  });
});

// ── buildReviewSnippet / buildReviewPrompt ──

describe('buildReviewSnippet', () => {
  it('只取最近 N 轮用户消息并附最后助手回复', () => {
    const userMessages = Array.from({ length: 15 }, (_, i) => `msg ${i}`);
    const snippet = buildReviewSnippet({ userMessages, lastAssistant: '助手回复内容' });
    expect(snippet).toContain('msg 14');
    expect(snippet).not.toContain('msg 0'); // 超出 RECENT_USER_TURNS(10) 被裁掉
    expect(snippet).toContain('助手最后回复：助手回复内容');
  });

  it('过滤空消息', () => {
    const snippet = buildReviewSnippet({ userMessages: ['', '  ', '有效内容'] });
    expect(snippet).toContain('有效内容');
    expect(snippet.match(/用户消息/g)?.length).toBe(1);
  });

  it('剥掉旧恢复提示前缀，只剩提示的消息整条丢弃', () => {
    const snippet = buildReviewSnippet({
      userMessages: [`${LEGACY_NOTICE}\n\n`, `${LEGACY_NOTICE}\n\n帮我把三页纪要整理成周报`, '第二轮补充要求'],
    });
    expect(snippet).toContain('用户消息1：帮我把三页纪要整理成周报');
    expect(snippet).toContain('用户消息2：第二轮补充要求');
    expect(snippet).not.toMatch(/历史恢复提示|telemetry|重建|脱敏/);
  });
});

describe('buildReviewPrompt', () => {
  it('preserves the original Chinese prompt byte for byte', () => {
    const prompt = buildReviewPrompt({ ...chineseConversation, language: 'zh' });
    expect(prompt).toMatchSnapshot();
  });

  it('appends the English field and title rules before the conversation', () => {
    const prompt = buildReviewPrompt({ userMessages: ['Prepare a comparison table'], language: 'en' });
    expect(prompt).toContain(englishRule);
    expect(prompt).toContain('short noun phrase (at most 6 words) naming the task type, followed by a period');
    expect(prompt).toContain(`within ${SKILL_REVIEW.MAX_DESCRIPTION_CHARS} characters, including spaces and punctuation`);
    expect(prompt).toContain('Keep "name" in kebab-case.\n\n会话内容：');
  });

  it('包含决策指令与会话内容', () => {
    const prompt = buildReviewPrompt({ userMessages: ['帮我部署'] });
    expect(prompt).toContain('shouldCreate');
    expect(prompt).toContain('CLASS-LEVEL');
    expect(prompt).toContain('不要把具体主题写进 skill 名');
    expect(prompt).toContain('applicability');
    expect(prompt).toContain('semantic');
    expect(prompt).toContain('requires_tools');
    expect(prompt).toContain('帮我部署');
  });
});

// ── reviewConversationForSkill（编排 + 降级）──

describe('reviewConversationForSkill', () => {
  const turns = ['第一轮提问', '第二轮纠正：应该用脚本安装'];

  it('uses the cleaned recent English user turns for the initial prompt and truncation retry', async () => {
    quickModelMocks.memoryTask
      .mockResolvedValueOnce({ success: true, content: '{"shouldCreate": true,' })
      .mockResolvedValueOnce({ success: true, content: '{"shouldCreate": false}' });
    const oldTurns = Array.from({ length: SKILL_REVIEW.RECENT_USER_TURNS }, () => '请用中文回复。');
    const recentTurns = Array.from({ length: SKILL_REVIEW.RECENT_USER_TURNS }, (_, index) =>
      `${LEGACY_NOTICE}\n\nPrepare the procurement comparison table for finance review (${index}).`);
    await reviewConversationForSkill({ userMessages: [...oldTurns, ...recentTurns], lastAssistant: '请用中文回复。' });

    expect(quickModelMocks.memoryTask).toHaveBeenCalledTimes(2);
    for (const [prompt] of quickModelMocks.memoryTask.mock.calls) {
      expect(prompt).toContain(englishRule);
      expect(prompt).toContain('用户消息1：Prepare the procurement comparison table');
    }
  });

  it('uses the original Chinese prompt for Chinese chat in an English UI', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({ success: true, content: '{"shouldCreate": false}' });
    await reviewConversationForSkill(chineseConversation);
    expect(quickModelMocks.memoryTask).toHaveBeenCalledWith(
      buildReviewPrompt({ ...chineseConversation, language: 'zh' }),
      SKILL_REVIEW.MAX_TOKENS,
    );
  });

  it('uses the English UI setting when user turns have no detectable language', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({ success: true, content: '{"shouldCreate": false}' });
    await reviewConversationForSkill({ userMessages: ['123', '456'] });
    expect(quickModelMocks.memoryTask).toHaveBeenCalledWith(
      expect.stringContaining(englishRule),
      SKILL_REVIEW.MAX_TOKENS,
    );
  });

  it('skill 复盘要给足生成正文的真实 provider 超时预算', () => {
    expect(SKILL_REVIEW.TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
    expect(SKILL_REVIEW.TIMEOUT_MS).toBeGreaterThan(SESSION_JUDGE.TIMEOUT_MS);
  });

  it('用户轮数不足 MIN_USER_TURNS → 直接 null，不调用模型', async () => {
    const r = await reviewConversationForSkill({ userMessages: ['只有一轮'] });
    expect(r).toBeNull();
    expect(quickModelMocks.memoryTask).not.toHaveBeenCalled();
  });

  it('只剩恢复提示的消息按空消息处理：清洗后不足门槛 → null，不调用模型', async () => {
    const r = await reviewConversationForSkill({ userMessages: [`${LEGACY_NOTICE}\n\n`, '帮我把三页纪要整理成周报'] });
    expect(r).toBeNull();
    expect(quickModelMocks.memoryTask).not.toHaveBeenCalled();
  });

  it('模型返回合法草稿 → 返回 ReviewedSkill', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({
      success: true,
      content: JSON.stringify({
        shouldCreate: true,
        signal: 'user_correction',
        name: 'install-via-script',
        description: '安装桌面应用时优先用安装脚本而非手动 cp',
        applicability: {
          semantic: '当前任务需要安装 Tauri 桌面应用',
        },
        body: '## 要点\n用 scripts/tauri-install.sh，手动 cp 会残留旧文件',
      }),
    });
    const r = await reviewConversationForSkill({ userMessages: turns });
    expect(r).not.toBeNull();
    expect(r!.name).toBe('install-via-script');
  });

  it('中文会话的产物工作流草稿使用中文 canonical 描述', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({
      success: true,
      content: artifactReviewJson(outlineArtifactCase.inputName, outlineArtifactCase.description, outlineArtifactCase.body),
    });
    const r = await reviewConversationForSkill({
      userMessages: [
        '帮我把《AI Agent 架构汇报》做成演示稿的流程定下来：先按大纲写每页标题要点，再生成 slides.json 和每页配图提示词，生成背景图，合成 PPTX 和 PDF，最后在浏览器里截图检查。',
        '记住：以后做这类汇报演示稿都按这个流程。',
      ],
      lastAssistant: '已经按这个流程整理好了。',
    });
    expect(r).not.toBeNull();
    expect(r!.name).toBe(outlineArtifactCase.canonicalName);
    expect(r!.description).toBe(outlineArtifactCase.zhDescription);
    expect(r!.description).toMatch(CONTAINS_CJK);
  });

  it('英文会话的产物工作流草稿使用英文 canonical 描述', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({
      success: true,
      content: artifactReviewJson(outlineArtifactCase.inputName, outlineArtifactCase.description, outlineArtifactCase.body),
    });
    const r = await reviewConversationForSkill({
      userMessages: [
        "Lock in the workflow for turning the 'AI Agent architecture review' into slides: outline titles per slide, slides.json and per-slide image prompts, background images, merge into PPTX and PDF, then screenshot-check in a browser.",
        'Remember: always use this workflow for review decks.',
      ],
      lastAssistant: 'The workflow is ready.',
    });
    expect(r).not.toBeNull();
    expect(r!.name).toBe(outlineArtifactCase.canonicalName);
    expect(r!.description).toBe(outlineArtifactCase.enDescription);
    expect(r!.description).not.toMatch(CONTAINS_CJK);
  });

  it('模型不可用 → null（不抛错）', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({ success: false, error: 'not configured' });
    expect(await reviewConversationForSkill({ userMessages: turns })).toBeNull();
  });

  it('模型抛错 / 超时 → null（静默降级）', async () => {
    quickModelMocks.memoryTask.mockRejectedValue(new Error('timeout'));
    expect(await reviewConversationForSkill({ userMessages: turns })).toBeNull();
  });

  it('模型返回 shouldCreate=false → null', async () => {
    quickModelMocks.memoryTask.mockResolvedValue({
      success: true,
      content: JSON.stringify({ shouldCreate: false, signal: 'none', name: '', description: '', body: '' }),
    });
    expect(await reviewConversationForSkill({ userMessages: turns })).toBeNull();
  });
});
