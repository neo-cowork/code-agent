import { describe, expect, it } from 'vitest';
import { feishuCliDescriptor } from '../../../src/shared/constants/cliConnectorDescriptors';
import { TEAM_RECIPES } from '../../../src/shared/constants/teamRecipeCatalog';

describe('teamRecipeCatalog', () => {
  it('每个出厂专家团至少带 1 条非空快捷句，用户才知道能开口问什么', () => {
    for (const recipe of TEAM_RECIPES) {
      const prompts = recipe.quickPrompts ?? [];
      expect(
        prompts.length,
        `${recipe.id}: quickPrompts 为空`,
      ).toBeGreaterThanOrEqual(1);
      for (const prompt of prompts) {
        expect(prompt.trim().length, `${recipe.id}: 快捷句是空白串`).toBeGreaterThan(0);
      }
    }
  });

  it('快捷句是自然整句，不暴露 {topic} 占位符给用户', () => {
    for (const recipe of TEAM_RECIPES) {
      for (const prompt of recipe.quickPrompts ?? []) {
        expect(prompt, `${recipe.id}: 快捷句含 {topic} 占位符`).not.toContain('{topic}');
      }
    }
  });

  it('pins identity roleIds, model-visible templates, and the Feishu admin-required error message byte-for-byte', () => {
    expect(TEAM_RECIPES.map((recipe) => ({
      id: recipe.id,
      lead: recipe.lead,
      members: recipe.members,
    }))).toEqual([
      {
        id: 'product-spec',
        lead: {
          roleId: '牧之',
          briefTemplate: '围绕「{topic}」，统筹溯真的竞品与市场调研、青禾的对外表达稿，定稿一份产品规格：目标用户、核心场景、功能范围、优先级、风险与待决问题。',
        },
        members: [
          { roleId: '溯真', taskTemplate: '为「{topic}」做竞品与市场调研，给出差异化机会与风险。' },
          { roleId: '青禾', taskTemplate: '把「{topic}」的规格提炼成一段对外可讲的清晰说明。' },
        ],
      },
      {
        id: 'deep-research',
        lead: {
          roleId: '溯真',
          briefTemplate: '围绕「{topic}」，整合两名证据成员的并行结论，定稿一份结构化综述：核心发现、证据分级、分歧与不确定性、结论及后续研究建议。',
        },
        members: [
          {
            id: 'evidence-a',
            roleId: '溯真',
            taskTemplate: '就「{topic}」收集并核验权威机构、法规、官方公告等一手资料，提取可直接引用的事实、时间点与证据强度。',
          },
          {
            id: 'evidence-b',
            roleId: '溯真',
            taskTemplate: '就「{topic}」梳理行业研究、学术论文与可信案例，比较不同观点、样本或方法的局限，标出相互印证或冲突之处。',
          },
        ],
      },
      {
        id: 'content-campaign',
        lead: {
          roleId: '青禾',
          briefTemplate: '围绕「{topic}」，整合溯真的数据支撑与明镜的风险复盘，定稿一套内容战役方案：目标受众、核心信息、渠道与节奏、内容资产、风险应对和效果衡量。',
        },
        members: [
          { roleId: '溯真', taskTemplate: '为「{topic}」补充事实与数据支撑，标注引用。' },
          { roleId: '明镜', taskTemplate: '对「{topic}」战役方案做复盘与风险审视，给改进建议。' },
        ],
      },
    ]);

    expect(feishuCliDescriptor.errorMappings[0]?.message).toBe('需联系企业应用管理员安装');
  });
});
