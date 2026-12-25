import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedSkill } from '../../../../src/shared/contract/agentSkill';
import { getBuiltinSkillCatalogPayload } from '../../../../src/shared/constants/skillCatalog';

const skills: ParsedSkill[] = [];

vi.mock('../../../../src/host/services/skills/skillDiscoveryService', () => ({
  getSkillDiscoveryService: () => ({
    getAllSkills: () => skills,
    getUserInvocableSkills: () => skills.filter((skill) => skill.userInvocable),
    getSkill: (name: string) => skills.find((skill) => skill.name === name),
  }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/context/tokenEstimator', () => ({
  estimateTokens: () => 1,
}));

vi.mock('../../../../src/host/services/skills/skillLoader', () => ({
  loadSkillContent: vi.fn(),
}));

// 推荐目录用真实内置数据（与生产兜底一致），让"未安装可获取"推荐可被测试
vi.mock('../../../../src/host/services/cloud', async () => {
  const { getBuiltinSkillCatalogPayload } = await import('../../../../src/shared/constants/skillCatalog');
  return {
    getCloudConfigService: () => ({
      getSkillCatalog: () => getBuiltinSkillCatalogPayload(),
    }),
  };
});

function skill(overrides: Partial<ParsedSkill> & Pick<ParsedSkill, 'name' | 'description'>): ParsedSkill {
  return {
    promptContent: '',
    basePath: `/tmp/${overrides.name}`,
    allowedTools: [],
    disableModelInvocation: false,
    userInvocable: true,
    executionContext: 'inline',
    source: 'user',
    ...overrides,
  };
}

describe('SessionSkillService recommendations', () => {
  beforeEach(async () => {
    skills.length = 0;
    const { resetSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    resetSessionSkillService();
  });

  it('recommends unmounted user-invocable skills by semantic aliases', async () => {
    skills.push(skill({
      name: 'docx',
      description: 'Word 文档 AI 助手。Use when user needs DOCX or Word document work.',
      aliases: ['Word 文档', 'DOCX'],
    }));

    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills('session-1', '帮我整理这个 Word 文档');

    expect(recommendations[0]).toMatchObject({
      skillName: 'docx',
      reason: expect.stringContaining('匹配语义'),
    });
  });

  it('does not recommend mounted skills again', async () => {
    skills.push(skill({
      name: 'docx',
      description: 'Word 文档 AI 助手。Use when user needs DOCX or Word document work.',
      aliases: ['Word 文档'],
    }));

    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const service = getSessionSkillService();
    service.mountSkill('session-1', 'docx', 'user', 'manual');

    expect(service.recommendSkills('session-1', '帮我整理这个 Word 文档')).toEqual([]);
  });

  it('recommends OpenCLI for complex social/search tasks', async () => {
    skills.push(skill({
      name: 'opencli-search',
      description: 'OpenCLI 复杂搜索 — 用本机 opencli 处理登录态网站、社交平台、反爬页面和站点专用 adapter 抓取。',
      aliases: ['opencli', '复杂搜索', '小红书搜索', '登录态抓取', '反爬抓取'],
      bins: ['opencli'],
      source: 'builtin',
    }));

    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills(
      'session-1',
      '帮我做一个小红书和知乎的复杂搜索，最好复用登录态抓取帖子'
    );

    expect(recommendations[0]).toMatchObject({
      skillName: 'opencli-search',
      libraryId: 'builtin',
    });
  });

  it('recommends builtin task-routing skills for research, implementation, and delivery intents', async () => {
    skills.push(
      skill({
        name: 'research-brief-and-split',
        description: '研究拆题：用于产品、竞品、版本、能力、模型、语音、工具链等对标研究。',
        aliases: ['研究拆题', '竞品对标', '版本对比'],
        source: 'builtin',
      }),
      skill({
        name: 'implementation-closure',
        description: '实现闭环：用于已进入代码实现、修 bug、迁移、收尾、测试补齐或回归验证的任务。',
        aliases: ['实现闭环', '修复并验证', '最小改动'],
        source: 'builtin',
      }),
      skill({
        name: 'reviewer-facing-delivery',
        description: '面向 reviewer 的交付材料：用于 Excel 审批表、PR 摘要、handoff、发布说明。',
        aliases: ['交付材料', '审批表', 'PR 摘要'],
        source: 'builtin',
      }),
    );

    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const service = getSessionSkillService();

    expect(service.recommendSkills('session-1', '帮我做一下竞品对标研究')[0]).toMatchObject({
      skillName: 'research-brief-and-split',
      libraryId: 'builtin',
    });
    expect(service.recommendSkills('session-2', '这个 bug 帮我修复并验证')[0]).toMatchObject({
      skillName: 'implementation-closure',
      libraryId: 'builtin',
    });
    expect(service.recommendSkills('session-3', '把这个审批表改得更可读')[0]).toMatchObject({
      skillName: 'reviewer-facing-delivery',
      libraryId: 'builtin',
    });
  });
});

describe('SessionSkillService install recommendations (catalog 导购)', () => {
  beforeEach(async () => {
    skills.length = 0;
    const { resetSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    resetSessionSkillService();
  });

  it('recommends installable catalog skills when not installed locally', async () => {
    // 本地没有任何 skill，用户输入命中 pptx 关键词
    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills('session-1', '帮我做个ppt汇报');

    const pptxRec = recommendations.find((rec) => rec.skillName === 'pptx');
    expect(pptxRec).toMatchObject({
      skillName: 'pptx',
      action: 'install',
      displayName: 'PPT 演示文稿',
      repoId: 'anthropic-skills',
    });
  });

  it('does not recommend installing builtin catalog entries missing locally', async () => {
    // xlsx 在目录中标记为 builtin，本地缺失说明环境异常，不应推荐安装
    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills('session-1', '帮我处理 excel 表格数据');

    const xlsxRec = recommendations.find((rec) => rec.skillName === 'xlsx');
    expect(xlsxRec).toBeUndefined();
  });

  it('recommends mount instead of install when skill is installed locally', async () => {
    // pptx 本地已安装（来自仓库下载），应走挂载推荐而不是安装推荐
    skills.push(skill({
      name: 'pptx',
      description: 'PPT 演示文稿生成。Use when user needs PowerPoint slides.',
      aliases: ['PPT', '演示文稿'],
    }));

    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills('session-1', '帮我做个PPT汇报');

    const pptxRecs = recommendations.filter((rec) => rec.skillName === 'pptx');
    expect(pptxRecs).toHaveLength(1);
    expect(pptxRecs[0].action).not.toBe('install');
  });

  it('caps install recommendation scores at 0.8', async () => {
    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills(
      'session-1',
      '帮我写个营销文案做个落地页文案'
    );

    const installRecs = recommendations.filter((rec) => rec.action === 'install');
    expect(installRecs.length).toBeGreaterThan(0);
    for (const rec of installRecs) {
      expect(rec.score).toBeLessThanOrEqual(0.8);
    }
  });

  it('preserves the exact catalog keyword arrays, including skills with no keywords', () => {
    const actual = Object.fromEntries(getBuiltinSkillCatalogPayload().skills.map(({ name, keywords }) => [
      name, keywords ?? null,
    ]));
    expect(actual).toEqual({
      pptx: ['ppt', 'powerpoint', '演示', '幻灯片', 'slides', '汇报'],
      docx: ['word', '文档', '报告', '合同模板'],
      pdf: ['pdf', '提取', '合并', '表单'],
      xlsx: null,
      'meeting-summary': null,
      'doc-coauthoring': ['提案', '技术规范', '决策文档', '共创'],
      'internal-comms': ['周报', '公告', '状态报告', 'faq', '内部沟通'],
      'reviewer-facing-delivery': ['审批', '申请表', '交付材料', 'PR 摘要', 'handoff', '可读性'],
      'data-cleaning': null,
      'data-analysis-helper': null,
      'chart-data-extractor': ['图表', '截图提取', '图片转表格'],
      'cohort-analysis': ['留存', '分群', 'cohort'],
      'sql-query-explainer': ['sql', '查询解释'],
      'dashboard-brief': null,
      'frontend-design': ['界面', '前端设计', 'ui', '网页设计', 'landing'],
      'canvas-design': ['海报', '封面', '视觉设计'],
      'theme-factory': null,
      'brand-voice-generator': ['品牌', 'vi', '品牌系统'],
      remotion: ['视频', '动画视频', '宣传片'],
      'slack-gif-creator': null,
      copywriting: ['文案', '营销文案', '广告语', '落地页文案'],
      'content-strategy': ['内容策略', '选题', '内容规划'],
      'seo-audit': ['seo', '搜索优化', '收录'],
      'social-media-strategy': ['社媒', '小红书', '抖音', '运营策略'],
      'notes-humanizer': ['去ai味', '人味', '改写', '降ai'],
      'competitor-profiling': ['竞品画像', '对手分析'],
      'topic-to-draft': null,
      'xhs-post-crafting': null,
      'deck-outline': null,
      'requirement-elicitation': null,
      'prd-authoring': null,
      'review-prep': null,
      'competitor-teardown': null,
      'multi-source-verification': null,
      'industry-scan': null,
      'literature-review': null,
      'paper-distillation': null,
      'research-monitor': ['研究监控', '追踪论文', '监控竞品', 'release notes', '定时调研'],
      'research-brief-and-split': ['研究', '调研', '竞品', '对标', '版本对比', 'release note', '借鉴'],
      'opencli-search': [
        'opencli', '复杂搜索', '社媒搜索', '登录态抓取', '反爬', '小红书', '知乎', '微博',
        'B站', 'bilibili', 'youtube', 'twitter', 'x.com', 'reddit', '站内搜索',
      ],
      'competitive-analysis': ['竞品分析', '竞品对比', '竞争分析'],
      'user-research-synthesis': ['用户研究', '访谈', '调研综合'],
      'customer-research': ['客户调研', '需求挖掘'],
      'weekly-report-synthesis': null,
      'project-retro': null,
      'monthly-review': null,
      'computer-housekeeper': null,
      'photo-archive': null,
      'image-ocr-search': null,
      'contract-review': null,
      'sop-creator': ['sop', '流程文档', '操作手册'],
      'project-status-report': ['项目报告', '进展汇报', '状态报告'],
      'task-brief-builder': ['任务简报', 'brief', '边界', '验收', 'scope', 'definition of done'],
      archify: ['架构图', '系统设计', '架构设计', '流程图', '时序图', '数据流图', 'architecture', 'architecture diagram', 'system design'],
      'systematic-debugging': null,
      'test-driven-development': null,
      'implementation-closure': ['实现', '修复', '验证', 'typecheck', '测试', 'build', '闭环'],
      brainstorming: null,
      'writing-plans': null,
      'webapp-testing': null,
      'mcp-builder': null,
      'skill-creator': null,
    });
  });

  it.each([
    {
      input: '帮我做个幻灯片汇报',
      expected: [['pptx', 0.69]],
    },
    {
      input: '帮我规划内容策略和营销文案',
      expected: [['copywriting', 0.8], ['content-strategy', 0.7200000000000001]],
    },
    {
      input: '给我一份竞品分析和用户研究的调研报告',
      expected: [['competitive-analysis', 0.7200000000000001], ['docx', 0.5700000000000001], ['user-research-synthesis', 0.5700000000000001]],
    },
    {
      input: '帮我设计品牌系统和视频宣传片',
      expected: [['brand-voice-generator', 0.69], ['remotion', 0.69]],
    },
    {
      input: '做个图表提取和留存分群分析',
      expected: [['cohort-analysis', 0.8], ['pdf', 0.5700000000000001], ['chart-data-extractor', 0.5700000000000001]],
    },
  ])('preserves suggestion order and scores for "$input"', async ({ input, expected }) => {
    const { getSessionSkillService } = await import('../../../../src/host/services/skills/sessionSkillService');
    const recommendations = getSessionSkillService().recommendSkills('session-1', input);
    expect(recommendations.map(({ skillName, score }) => [skillName, score])).toEqual(expected);
  });
});
