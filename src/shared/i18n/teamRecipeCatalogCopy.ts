import type { CatalogTextPair } from './mcpCatalogToolsCopy';

interface TeamRecipeCopy {
  readonly name: CatalogTextPair;
  readonly description: CatalogTextPair;
  readonly lead: {
    readonly roleId: string;
    readonly briefTemplate: CatalogTextPair;
  };
  readonly members: ReadonlyArray<{
    readonly id?: string;
    readonly roleId: string;
    readonly taskTemplate: CatalogTextPair;
  }>;
  readonly tags: ReadonlyArray<CatalogTextPair>;
  readonly quickPrompts: ReadonlyArray<CatalogTextPair>;
}

export const TEAM_RECIPE_CATALOG_COPY = {
  productSpec: {
    name: { zh: '产品规格', en: 'Product spec' },
    description: {
      zh: '产品/调研/内容三方协作，把一个想法拆成可落地的产品规格。',
      en: 'Product, research and content work together to turn an idea into a buildable product spec.',
    },
    lead: {
      roleId: '牧之',
      briefTemplate: {
        zh: '围绕「{topic}」，统筹溯真的竞品与市场调研、青禾的对外表达稿，定稿一份产品规格：目标用户、核心场景、功能范围、优先级、风险与待决问题。',
        en: 'Around "{topic}", coordinate Suzhen\'s competitor and market research with Qinghe\'s outward-facing draft and finalize a product spec: target users, core scenarios, scope, priorities, risks and open questions.',
      },
    },
    members: [
      {
        roleId: '溯真',
        taskTemplate: {
          zh: '为「{topic}」做竞品与市场调研，给出差异化机会与风险。',
          en: 'Research the competitors and market for "{topic}" and report differentiation opportunities and risks.',
        },
      },
      {
        roleId: '青禾',
        taskTemplate: {
          zh: '把「{topic}」的规格提炼成一段对外可讲的清晰说明。',
          en: 'Distill the "{topic}" spec into a clear explanation you can present to others.',
        },
      },
    ],
    tags: [
      { zh: '产品', en: 'Product' },
      { zh: '协作', en: 'Collaboration' },
    ],
    quickPrompts: [
      {
        zh: '帮我把这个想法拆成一份可落地的产品规格，说清目标用户和功能优先级',
        en: 'Help me turn this idea into a buildable product spec, with clear target users and feature priorities',
      },
    ],
  },
  deepResearch: {
    name: { zh: '深度调研', en: 'Deep research' },
    description: {
      zh: '主理人整合两名研究员并行收集的不同证据面，形成结构化综述。',
      en: 'The lead combines evidence gathered in parallel by two researchers into a structured review.',
    },
    lead: {
      roleId: '溯真',
      briefTemplate: {
        zh: '围绕「{topic}」，整合两名证据成员的并行结论，定稿一份结构化综述：核心发现、证据分级、分歧与不确定性、结论及后续研究建议。',
        en: 'Around "{topic}", combine the parallel findings of the two evidence members into a structured review: key findings, evidence grading, disagreements and uncertainties, conclusions and suggested follow-up research.',
      },
    },
    members: [
      {
        id: 'evidence-a',
        roleId: '溯真',
        taskTemplate: {
          zh: '就「{topic}」收集并核验权威机构、法规、官方公告等一手资料，提取可直接引用的事实、时间点与证据强度。',
          en: 'For "{topic}", collect and verify primary sources such as authorities, regulations and official announcements, and extract citable facts, dates and evidence strength.',
        },
      },
      {
        id: 'evidence-b',
        roleId: '溯真',
        taskTemplate: {
          zh: '就「{topic}」梳理行业研究、学术论文与可信案例，比较不同观点、样本或方法的局限，标出相互印证或冲突之处。',
          en: 'For "{topic}", review industry research, academic papers and credible cases, compare the limits of differing views, samples or methods, and flag where they agree or conflict.',
        },
      },
    ],
    tags: [
      { zh: '调研', en: 'Research' },
    ],
    quickPrompts: [
      {
        zh: '帮我深度调研这个主题，交叉核验来源后给出一份结构化综述',
        en: 'Research this topic in depth for me, cross-check the sources and give me a structured review',
      },
    ],
  },
  contentCampaign: {
    name: { zh: '内容战役', en: 'Content campaign' },
    description: {
      zh: '内容主理人主导、研究员补数据、复盘顾问审风险，产出一套内容战役方案。',
      en: 'The content lead drives, a researcher adds data and a retrospective advisor reviews the risks, producing a content campaign plan.',
    },
    lead: {
      roleId: '青禾',
      briefTemplate: {
        zh: '围绕「{topic}」，整合溯真的数据支撑与明镜的风险复盘，定稿一套内容战役方案：目标受众、核心信息、渠道与节奏、内容资产、风险应对和效果衡量。',
        en: 'Around "{topic}", combine Suzhen\'s data support with Mingjing\'s risk review and finalize a content campaign plan: audience, core message, channels and pacing, content assets, risk responses and measurement.',
      },
    },
    members: [
      {
        roleId: '溯真',
        taskTemplate: {
          zh: '为「{topic}」补充事实与数据支撑，标注引用。',
          en: 'Add supporting facts and data for "{topic}", with citations.',
        },
      },
      {
        roleId: '明镜',
        taskTemplate: {
          zh: '对「{topic}」战役方案做复盘与风险审视，给改进建议。',
          en: 'Review the "{topic}" campaign plan for lessons and risks, and suggest improvements.',
        },
      },
    ],
    tags: [
      { zh: '内容', en: 'Content' },
      { zh: '营销', en: 'Marketing' },
    ],
    quickPrompts: [
      {
        zh: '帮我围绕这个主题定一套内容战役方案，从核心信息排到渠道节奏',
        en: 'Plan a content campaign around this topic for me, from the core message through to channel pacing',
      },
    ],
  },
} as const satisfies Record<string, TeamRecipeCopy>;

const pairEntry = (pair: CatalogTextPair): readonly [string, string] => [pair.zh, pair.en];

export const TEAM_RECIPE_CATALOG_EN_ENTRIES: ReadonlyArray<readonly [string, string]> = Object.values(
  TEAM_RECIPE_CATALOG_COPY,
).flatMap((recipe) => [
  pairEntry(recipe.name),
  pairEntry(recipe.description),
  ...recipe.tags.map(pairEntry),
  ...recipe.quickPrompts.map(pairEntry),
  pairEntry(recipe.lead.briefTemplate),
  ...recipe.members.map((member) => pairEntry(member.taskTemplate)),
]);
