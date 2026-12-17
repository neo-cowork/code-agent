// ============================================================================
// Model Commands - /model
// （/cost 由 newCommands.ts 的 costCommand 提供，此处不再重复定义）
// ============================================================================

import { commandCopy } from '../../i18n/registryCommands';
import type { CommandDefinition } from '../types';

export const modelCommand: CommandDefinition = {
  id: 'model',
  name: commandCopy.model.zh.name,
  description: commandCopy.model.zh.description,
  category: 'model',
  surfaces: ['cli', 'gui'],
  aliases: ['m'],
  args: [
    { name: 'provider/model', description: commandCopy.model.zh.arg, required: false },
  ],
  handler: async (ctx) => {
    const text = commandCopy.model[ctx.getLocale?.() ?? 'zh'];
    // 简化版：仅输出当前模型信息
    // 完整的交互式切换逻辑保留在 CLI surface 端
    const agent = ctx.agent as {
      getConfig?: () => { modelConfig: { provider: string; model: string } };
    } | undefined;

    if (!agent?.getConfig) {
      ctx.output.error('Agent not available');
      return { success: false };
    }

    const config = agent.getConfig();
    ctx.output.info(`${text.current}${config.modelConfig.provider}/${config.modelConfig.model}`);
    return {
      success: true,
      data: {
        provider: config.modelConfig.provider,
        model: config.modelConfig.model,
      },
    };
  },
};

export const modelCommands: CommandDefinition[] = [
  modelCommand,
];
