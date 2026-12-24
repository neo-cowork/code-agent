import type { TeamRecipe } from '../contract/teamRecipe';
import { TEAM_RECIPE_CATALOG_COPY } from '../i18n/teamRecipeCatalogCopy';

const { productSpec, deepResearch, contentCampaign } = TEAM_RECIPE_CATALOG_COPY;

/** 首发 3 配方（从 E1 内置专家长出，成员为内置角色目录 id）。E5 云下发时整表迁 control plane。 */
export const TEAM_RECIPES: TeamRecipe[] = [
  {
    id: 'product-spec',
    name: productSpec.name.zh,
    description: productSpec.description.zh,
    category: 'product',
    lead: {
      roleId: productSpec.lead.roleId,
      briefTemplate: productSpec.lead.briefTemplate.zh,
    },
    members: productSpec.members.map((member) => ({
      roleId: member.roleId,
      taskTemplate: member.taskTemplate.zh,
    })),
    tags: productSpec.tags.map((tag) => tag.zh),
    quickPrompts: productSpec.quickPrompts.map((prompt) => prompt.zh),
  },
  {
    id: 'deep-research',
    name: deepResearch.name.zh,
    description: deepResearch.description.zh,
    category: 'research',
    lead: {
      roleId: deepResearch.lead.roleId,
      briefTemplate: deepResearch.lead.briefTemplate.zh,
    },
    members: deepResearch.members.map((member) => ({
      id: member.id,
      roleId: member.roleId,
      taskTemplate: member.taskTemplate.zh,
    })),
    tags: deepResearch.tags.map((tag) => tag.zh),
    quickPrompts: deepResearch.quickPrompts.map((prompt) => prompt.zh),
  },
  {
    id: 'content-campaign',
    name: contentCampaign.name.zh,
    description: contentCampaign.description.zh,
    category: 'content-marketing',
    lead: {
      roleId: contentCampaign.lead.roleId,
      briefTemplate: contentCampaign.lead.briefTemplate.zh,
    },
    members: contentCampaign.members.map((member) => ({
      roleId: member.roleId,
      taskTemplate: member.taskTemplate.zh,
    })),
    tags: contentCampaign.tags.map((tag) => tag.zh),
    quickPrompts: contentCampaign.quickPrompts.map((prompt) => prompt.zh),
  },
];
