// ============================================================================
// System Commands - /help, /config
// ============================================================================

import { commandCopy, getCommandCopy } from '../../i18n/registryCommands';
import type { CommandDefinition } from '../types';
import { getCommandRegistry } from '../commandRegistry';

export const helpCommand: CommandDefinition = {
  id: 'help',
  name: commandCopy.help.zh.name,
  description: commandCopy.help.zh.description,
  category: 'system',
  surfaces: ['cli', 'gui'],
  aliases: ['h'],
  handler: async (ctx) => {
    const registry = getCommandRegistry();
    const commands = registry.list(ctx.surface);

    const language = ctx.getLocale?.() ?? 'zh';
    const lines: string[] = ['Commands'];
    for (const cmd of commands) {
      const aliases = cmd.aliases?.length ? `, /${cmd.aliases.join(', /')}` : '';
      lines.push(`  /${cmd.id}${aliases}  ${getCommandCopy(cmd, language).description}`);
    }

    ctx.output.info(lines.join('\n'));
    return { success: true };
  },
};

export const configCommand: CommandDefinition = {
  id: 'config',
  name: commandCopy.config.zh.name,
  description: commandCopy.config.zh.description,
  category: 'system',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const text = commandCopy.config[ctx.getLocale?.() ?? 'zh'];
    const agent = ctx.agent as {
      getConfig?: () => {
        workingDirectory: string;
        modelConfig: { model: string; provider: string };
        debug: boolean;
      };
      getSessionId?: () => string | null;
    } | undefined;

    if (!agent?.getConfig) {
      ctx.output.error('Agent not available');
      return { success: false };
    }

    const config = agent.getConfig();
    const sessionId = agent.getSessionId?.();

    ctx.output.info(
      `${text.title}\n` +
      `  ${text.directory} ${config.workingDirectory}\n` +
      `  ${text.model} ${config.modelConfig.model}\n` +
      `  ${text.provider} ${config.modelConfig.provider}\n` +
      `  ${text.debug} ${config.debug}\n` +
      `  ${text.session} ${sessionId || text.missing}`
    );

    return {
      success: true,
      data: {
        workingDirectory: config.workingDirectory,
        model: config.modelConfig.model,
        provider: config.modelConfig.provider,
        sessionId: sessionId || commandCopy.config.zh.missing,
      },
    };
  },
};

export const systemCommands: CommandDefinition[] = [
  helpCommand,
  configCommand,
];
