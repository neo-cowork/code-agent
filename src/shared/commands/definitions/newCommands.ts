// ============================================================================
// New Commands - /agents, /status, /plugins, /hooks, /cost, /context
// ============================================================================

import { commandCopy } from '../../i18n/registryCommands';
import type { CommandDefinition } from '../types';
import { MODEL_PRICING_PER_1M } from '../../constants';
import type { ExtensionInfo, ExtensionValidationResult } from '../../contract/extension';
import type { SkillCautionConfirmationRequired } from '../../contract/skillInstallCaution';
import { loadCommandPort } from '../loadCommandPort';
import { formatPermissionsBlock, type PermissionsBlockData } from '../../i18n/permissionsCommand';
import { formatPermissionDecision } from '../formatPermissionDecision';

interface ExtensionOpsCommandService {
  list(): Promise<ExtensionInfo[]>;
  install(spec: string, options?: { cautionConfirmationToken?: string }): Promise<void | SkillCautionConfirmationRequired>;
  uninstall(id: string): Promise<void>;
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  reload(id?: string): Promise<void>;
  validate(id: string): Promise<ExtensionValidationResult>;
}

function isExtensionOpsCommandService(value: unknown): value is ExtensionOpsCommandService {
  if (!value || typeof value !== 'object') return false;
  const maybe = value as Partial<Record<keyof ExtensionOpsCommandService, unknown>>;
  return (
    typeof maybe.list === 'function' &&
    typeof maybe.install === 'function' &&
    typeof maybe.uninstall === 'function' &&
    typeof maybe.enable === 'function' &&
    typeof maybe.disable === 'function' &&
    typeof maybe.reload === 'function' &&
    typeof maybe.validate === 'function'
  );
}

function resolveExtensionOpsService(ctx: Record<string, unknown>): ExtensionOpsCommandService {
  if (isExtensionOpsCommandService(ctx.extensionOps)) {
    return ctx.extensionOps;
  }

  if (ctx.surface === 'gui') {
    throw new Error('Extension operations are not wired for GUI commands');
  }

  throw new Error('getExtensionOpsService is not available');
}

interface SessionStateModule {
  getSessionStateManager: () => {
    getRunning: () => Array<{ sessionId: string; status: string }>;
    getActiveAgentCount: (sessionId: string) => number;
  };
}

interface AgentHistoryModule {
  getRecentAgentHistory: (limit: number) => Promise<Array<{
    name: string;
    role: string;
    status: string;
    durationMs: number;
    tokenUsage: { input: number; output: number };
    resultPreview?: string;
  }>>;
}

interface ContextHealthModule {
  getContextHealthService: () => {
    getLatest: () => {
      lastUpdated: number;
      currentTokens: number;
      maxTokens: number;
      usagePercent: number;
      estimatedTurnsRemaining: number;
      breakdown: { systemPrompt: number; messages: number; toolResults: number };
    };
  };
}

interface BudgetModule {
  getBudgetService: () => {
    checkBudget: () => { maxBudget: number; currentCost: number; usagePercentage: number };
  };
}

interface AutoCompressorModule {
  getAutoCompressor: () => {
    getStats: () => { compressionCount: number; totalSavedTokens: number };
  };
}

interface PermissionModeModule {
  getPermissionModeManager: () => {
    getMode: () => string;
    getModeConfig: () => { description: string };
  };
}

interface ExecPolicyModule {
  getExecPolicyStore: () => {
    getRules: () => Array<{ pattern: string[]; createdAt: number; source: string; decision: string }>;
  };
}

interface DecisionHistoryModule {
  getDecisionHistory: () => {
    getRecent: (count: number) => Array<{
      timestamp: number;
      toolName: string;
      summary: string;
      outcome: string;
      reason: string;
      durationMs: number;
      decisionTrace?: { finalOutcome: string; steps: unknown[] };
    }>;
    getAll: () => unknown[];
  };
}

interface BackgroundTaskSnapshot {
  taskId: string;
  status: string;
  command: string;
  startTime: number;
  duration: number;
  exitCode?: number;
}

interface BackgroundTasksModule {
  getAllBackgroundTasks: () => BackgroundTaskSnapshot[];
  killBackgroundTask: (taskId: string) => Promise<{ success: boolean; error?: string }>;
}

function missingPortResult(ctx: { output: { error(msg: string): void } }, err: unknown): { success: false; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  ctx.output.error(message);
  return { success: false, message };
}

// Formatting helpers
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
function fmtCost(n: number): string {
  return `$${n.toFixed(3)}`;
}
function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

export const agentsCommand: CommandDefinition = {
  id: 'agents',
  name: commandCopy.agents.zh.name,
  description: commandCopy.agents.zh.description,
  category: 'status',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const text = commandCopy.agents[ctx.getLocale?.() ?? 'zh'];
    const lines: string[] = [];

    // --- 运行中 ---
    try {
      const { getSessionStateManager } = await loadCommandPort<SessionStateModule>(ctx, 'loadSessionStateManager');
      const manager = getSessionStateManager();
      const running = manager.getRunning();

      lines.push(text.running);
      if (running.length === 0) {
        lines.push(text.none);
      } else {
        for (const session of running) {
          const agentCount = manager.getActiveAgentCount(session.sessionId);
          lines.push(`  ● ${session.sessionId}  agents: ${agentCount}  status: ${session.status}`);
        }
      }
    } catch {
      lines.push(text.running);
      lines.push(text.unavailable);
    }

    lines.push('');

    // --- 最近完成 ---
    try {
      const { getRecentAgentHistory } = await loadCommandPort<AgentHistoryModule>(ctx, 'loadAgentHistory');
      const history = await getRecentAgentHistory(10);

      lines.push(text.recent);
      if (history.length === 0) {
        lines.push(text.noHistory);
      } else {
        for (const run of history) {
          const icon = run.status === 'completed' ? '✓' : run.status === 'failed' ? '✗' : '○';
          const duration = run.durationMs < 1000
            ? `${run.durationMs}ms`
            : `${(run.durationMs / 1000).toFixed(1)}s`;
          const tokens = run.tokenUsage.input + run.tokenUsage.output;
          const tokenStr = tokens > 0 ? `${fmtTokens(tokens)} tok` : '';
          const defaultPricing = MODEL_PRICING_PER_1M['default'];
          const cost = (run.tokenUsage.input * defaultPricing.input + run.tokenUsage.output * defaultPricing.output) / 1_000_000;
          const costStr = cost > 0 ? ` (${fmtCost(cost)})` : '';
          const preview = run.resultPreview ? `  "${run.resultPreview.slice(0, 60)}${run.resultPreview.length > 60 ? '...' : ''}"` : '';

          lines.push(`  ${icon} ${run.name} (${run.role})  ${run.status}  ${duration}  ${tokenStr}${costStr}${preview}`);
        }
      }
    } catch {
      lines.push(text.recent);
      lines.push(text.unavailable);
    }

    ctx.output.info(lines.join('\n'));
    return { success: true };
  },
};

export const statusCommand: CommandDefinition = {
  id: 'status',
  name: commandCopy.status.zh.name,
  description: commandCopy.status.zh.description,
  category: 'status',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const agent = ctx.agent as {
      getConfig?: () => { modelConfig: { provider: string; model: string } };
      getHistory?: () => Array<unknown>;
      getSessionId?: () => string | null;
      getTokenUsage?: () => { inputTokens: number; outputTokens: number };
      getCostInfo?: () => { inputTokens: number; outputTokens: number; model: string; provider: string };
    } | undefined;

    if (!agent?.getConfig) {
      ctx.output.info('Agent not available');
      return { success: false };
    }

    const config = agent.getConfig();
    const history = agent.getHistory?.() ?? [];
    const sessionId = agent.getSessionId?.() ?? 'N/A';
    const usage = agent.getTokenUsage?.();

    const totalTokens = usage ? usage.inputTokens + usage.outputTokens : 0;
    const tokenStr = totalTokens > 0 ? fmtTokens(totalTokens) : 'N/A';

    // Cost info
    let costSuffix = '';
    if (agent.getCostInfo && totalTokens > 0) {
      const info = agent.getCostInfo();
      const pricing = MODEL_PRICING_PER_1M[info.model] || MODEL_PRICING_PER_1M['default'];
      const totalCost = (info.inputTokens * pricing.input + info.outputTokens * pricing.output) / 1_000_000;
      costSuffix = ` (${fmtCost(totalCost)})`;
    }

    // Context info
    let contextLine = '';
    try {
      const { getContextHealthService } = await loadCommandPort<ContextHealthModule>(ctx, 'loadContextHealth');
      const health = getContextHealthService().getLatest();
      if (health.lastUpdated > 0) {
        contextLine = `\n  Context:  ${health.usagePercent.toFixed(1)}% (~${health.estimatedTurnsRemaining} turns remaining)`;
      }
    } catch { /* context service not available */ }

    ctx.output.info(
      `Status\n` +
      `  Model:    ${config.modelConfig.provider}/${config.modelConfig.model}\n` +
      `  Session:  ${sessionId}\n` +
      `  Messages: ${history.length}\n` +
      `  Tokens:   ${tokenStr}${costSuffix}${contextLine}`
    );

    return {
      success: true,
      data: {
        model: `${config.modelConfig.provider}/${config.modelConfig.model}`,
        sessionId,
        messageCount: history.length,
        totalTokens,
      },
    };
  },
};

export const pluginsCommand: CommandDefinition = {
  id: 'plugins',
  name: commandCopy.plugins.zh.name,
  description: commandCopy.plugins.zh.description,
  category: 'tools',
  surfaces: ['cli', 'gui'],
  args: [
    { name: 'subcommand', description: 'list | install <spec> | uninstall <id> | enable <id> | disable <id> | reload [id] | validate <id>', required: false },
  ],
  handler: async (ctx, args) => {
    try {
      const svc = await resolveExtensionOpsService(ctx);

      const sub = args[0]?.toLowerCase() ?? 'list';

      // -- list ---------------------------------------------------------------
      if (sub === 'list' || args.length === 0) {
        const extensions = await svc.list();
        if (extensions.length === 0) {
          ctx.output.info('No extensions installed');
          return { success: true, data: { count: 0 } };
        }

        const lines: string[] = [`Extensions (${extensions.length})`];
        for (const ext of extensions) {
          const badge = ext.status === 'active' ? '+' : ext.status === 'error' ? '!' : '-';
          const ver = ext.version ? ` v${ext.version}` : '';
          const src = ext.source !== 'local' ? ` [${ext.source}]` : '';
          const err = ext.error ? ` (${ext.error})` : '';
          lines.push(`  ${badge} ${ext.id}  ${ext.type}  ${ext.status}${ver}${src}${err}`);
        }
        ctx.output.info(lines.join('\n'));
        return { success: true, data: { count: extensions.length } };
      }

      // -- enable / disable ---------------------------------------------------
      if (sub === 'enable' || sub === 'disable') {
        const id = args[1];
        if (!id) {
          ctx.output.error(`Usage: /plugins ${sub} <id>`);
          return { success: false };
        }
        if (sub === 'enable') {
          await svc.enable(id);
          ctx.output.success(`Enabled: ${id}`);
        } else {
          await svc.disable(id);
          ctx.output.success(`Disabled: ${id}`);
        }
        return { success: true };
      }

      // -- reload -------------------------------------------------------------
      if (sub === 'reload') {
        const id = args[1]; // optional
        await svc.reload(id);
        ctx.output.success(id ? `Reloaded: ${id}` : 'All extensions reloaded');
        return { success: true };
      }

      // -- install --------------------------------------------------------------
      if (sub === 'install') {
        // --confirm-caution <token> 是 skill caution 门的 CLI 确认面：host 拦下安装
        // 后打印的携 token 重发行。flag 可出现在 install 之后的任意位置，取值后剩余
        // 的第一个位置参数才是 spec；flag 缺值按用法错误收口，什么都不装。
        let cautionConfirmationToken: string | undefined;
        const positional: string[] = [];
        for (let i = 1; i < args.length; i++) {
          if (args[i] === '--confirm-caution') {
            const value = args[i + 1];
            if (!value) {
              ctx.output.error('Usage: /plugins install <spec> [--confirm-caution <token>]');
              return { success: false };
            }
            cautionConfirmationToken = value;
            i++;
          } else {
            positional.push(args[i]);
          }
        }
        const spec = positional[0];
        if (!spec) {
          ctx.output.error('Usage: /plugins install <spec>');
          return { success: false };
        }
        const result = await svc.install(spec, cautionConfirmationToken ? { cautionConfirmationToken } : undefined);
        if (result?.code === 'SKILL_CAUTION_CONFIRMATION_REQUIRED') {
          // 不带 message 返回——chat.ts 会把 message 原样再打一遍
          const lines = [
            `Skill install paused: ${result.pluginSpec} (${result.sourceTrust}) contains caution hits. Nothing was installed.`,
            ...result.cautionHits.map((hit) => `  ${hit.file} · ${hit.ruleId} · ${hit.snippet}`),
            'Review the hits above, then confirm by re-running:',
            `/plugins install ${result.pluginSpec} --confirm-caution ${result.confirmationToken}`,
          ];
          ctx.output.warn(lines.join('\n'));
          return { success: false };
        }
        ctx.output.success(`Installed: ${spec}`);
        return { success: true };
      }

      // -- uninstall ------------------------------------------------------------
      if (sub === 'uninstall') {
        const id = args[1];
        if (!id) {
          ctx.output.error('Usage: /plugins uninstall <id>');
          return { success: false };
        }
        await svc.uninstall(id);
        ctx.output.success(`Uninstalled: ${id}`);
        return { success: true };
      }

      // -- validate -------------------------------------------------------------
      if (sub === 'validate') {
        const id = args[1];
        if (!id) {
          ctx.output.error('Usage: /plugins validate <id>');
          return { success: false };
        }
        const result = await svc.validate(id);
        if (result.valid) {
          ctx.output.success(`Valid: ${id}`);
        } else {
          const lines = [`Invalid: ${id}`];
          for (const err of result.errors) {
            lines.push(`  [error] ${err.field}: ${err.message}`);
          }
          for (const warn of result.warnings) {
            lines.push(`  [warn]  ${warn.field}: ${warn.message}`);
          }
          ctx.output.error(lines.join('\n'));
        }
        return { success: result.valid };
      }

      ctx.output.error(`Unknown subcommand: ${sub}. Use list | install | uninstall | enable | disable | reload | validate`);
      return { success: false };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.output.error(`Plugin operation failed: ${message}`);
      return { success: false, message };
    }
  },
};

export const hooksCommand: CommandDefinition = {
  id: 'hooks',
  name: commandCopy.hooks.zh.name,
  description: commandCopy.hooks.zh.description,
  category: 'status',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const lines: string[] = [];

    try {
      const agent = ctx.agent as {
        getHookManager?: () => { getHookStats: () => Record<string, number>; getTriggerHistory: () => Array<{ timestamp: number; event: string; action: string; durationMs: number; hookCount: number; modified: boolean }> } | null;
      } | undefined;

      const hookManager = agent?.getHookManager?.();
      if (!hookManager) {
        ctx.output.info('Hook system not initialized');
        return { success: true };
      }

      // Hook Configurations
      const stats = hookManager.getHookStats();
      const eventEntries = Object.entries(stats).filter(([, count]) => count > 0);

      lines.push('Hook Configurations:');
      if (eventEntries.length === 0) {
        lines.push('  (no hooks configured)');
      } else {
        for (const [event, count] of eventEntries) {
          lines.push(`  ${event}: ${count} hook(s)`);
        }
      }

      lines.push('');

      // Recent Triggers
      const history = hookManager.getTriggerHistory();
      const recent = history.slice(-10);

      lines.push(`Recent Triggers (${history.length} total, showing last ${recent.length}):`);
      if (recent.length === 0) {
        lines.push('  (no triggers yet)');
      } else {
        for (const entry of recent) {
          const time = new Date(entry.timestamp).toLocaleTimeString('en-US', { hour12: false });
          const mod = entry.modified ? ' [modified]' : '';
          lines.push(`  ${time} ${entry.event} → ${entry.action} (${entry.durationMs}ms, ${entry.hookCount} hooks)${mod}`);
        }
      }

      ctx.output.info(lines.join('\n'));
      return { success: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.output.error(`Hooks command failed: ${message}`);
      return { success: false, message };
    }
  },
};

export const costCommand: CommandDefinition = {
  id: 'cost',
  name: commandCopy.cost.zh.name,
  description: commandCopy.cost.zh.description,
  category: 'status',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const agent = ctx.agent as {
      getCostInfo?: () => { inputTokens: number; outputTokens: number; model: string; provider: string };
    } | undefined;

    const info = agent?.getCostInfo?.();
    if (!info) {
      ctx.output.info('Cost data not available');
      return { success: true };
    }

    const pricing = MODEL_PRICING_PER_1M[info.model] || MODEL_PRICING_PER_1M['default'];
    const inputCost = (info.inputTokens * pricing.input) / 1_000_000;
    const outputCost = (info.outputTokens * pricing.output) / 1_000_000;
    const totalCost = inputCost + outputCost;

    const lines: string[] = [
      'Cost (session)',
      `  Model:    ${info.provider}/${info.model}`,
      `  Input:    ${fmtTokens(info.inputTokens)} tokens (${fmtCost(inputCost)})`,
      `  Output:   ${fmtTokens(info.outputTokens)} tokens (${fmtCost(outputCost)})`,
      `  Total:    ${fmtCost(totalCost)}`,
    ];

    // Budget info (optional)
    try {
      const { getBudgetService } = await loadCommandPort<BudgetModule>(ctx, 'loadBudgetService');
      const budget = getBudgetService();
      const status = budget.checkBudget();
      if (status.maxBudget > 0) {
        lines.push(`  Budget:   ${fmtCost(status.currentCost)} / ${fmtCost(status.maxBudget)} (${status.usagePercentage.toFixed(1)}%)`);
      }
    } catch { /* budget service not available */ }

    ctx.output.info(lines.join('\n'));
    return { success: true };
  },
};

export const contextCommand: CommandDefinition = {
  id: 'context',
  name: commandCopy.context.zh.name,
  description: commandCopy.context.zh.description,
  category: 'context',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    try {
      const { getContextHealthService } = await loadCommandPort<ContextHealthModule>(ctx, 'loadContextHealth');
      const health = getContextHealthService().getLatest();

      if (health.lastUpdated === 0 || health.currentTokens === 0) {
        ctx.output.info('Context data not yet available (send a message first)');
        return { success: true };
      }

      const total = health.currentTokens;
      const pctSys = total > 0 ? ((health.breakdown.systemPrompt / total) * 100).toFixed(1) : '0';
      const pctMsg = total > 0 ? ((health.breakdown.messages / total) * 100).toFixed(1) : '0';
      const pctTool = total > 0 ? ((health.breakdown.toolResults / total) * 100).toFixed(1) : '0';

      const lines: string[] = [
        'Context',
        `  Usage:    ${fmtNum(health.currentTokens)} / ${fmtNum(health.maxTokens)} tokens (${health.usagePercent.toFixed(1)}%)`,
        `  System:   ${fmtNum(health.breakdown.systemPrompt)} tokens (${pctSys}%)`,
        `  Messages: ${fmtNum(health.breakdown.messages)} tokens (${pctMsg}%)`,
        `  Tools:    ${fmtNum(health.breakdown.toolResults)} tokens (${pctTool}%)`,
        `  Turns:    ~${health.estimatedTurnsRemaining} remaining`,
      ];

      // Compression stats
      try {
        const { getAutoCompressor } = await loadCommandPort<AutoCompressorModule>(ctx, 'loadAutoCompressor');
        const stats = getAutoCompressor().getStats();
        if (stats.compressionCount > 0) {
          lines.push(`  Compressed: ${stats.compressionCount} times, saved ${fmtNum(stats.totalSavedTokens)} tokens`);
        }
      } catch { /* compressor not available */ }

      ctx.output.info(lines.join('\n'));
      return { success: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.output.error(`Context command failed: ${message}`);
      return { success: false, message };
    }
  },
};

export const permissionsCommand: CommandDefinition = {
  id: 'permissions',
  name: commandCopy.permissions.zh.name,
  description: commandCopy.permissions.zh.description,
  category: 'status',
  surfaces: ['cli', 'gui'],
  handler: async (ctx) => {
    const language = ctx.getLocale?.() ?? 'zh';
    let mode = 'default';
    try {
      const { getPermissionModeManager } = await loadCommandPort<PermissionModeModule>(ctx, 'loadPermissionModes');
      mode = getPermissionModeManager().getMode();
    } catch { /* 缺端口按默认档显示 */ }

    let rules: PermissionsBlockData['rules'] = null;
    try {
      const { getExecPolicyStore } = await loadCommandPort<ExecPolicyModule>(ctx, 'loadExecPolicy');
      rules = getExecPolicyStore().getRules();
    } catch { /* 留 null，由文案模块写「暂不可用」 */ }

    let decisions: PermissionsBlockData['decisions'] = null;
    try {
      const { getDecisionHistory } = await loadCommandPort<DecisionHistoryModule>(ctx, 'loadDecisionHistory');
      const recent = getDecisionHistory().getRecent(10);
      decisions = {
        total: getDecisionHistory().getAll().length,
        lines: recent.map((entry) => {
          const time = new Date(entry.timestamp).toLocaleTimeString('en-US', { hour12: false });
          const trace = entry.decisionTrace
            ? { finalOutcome: entry.decisionTrace.finalOutcome, steps: entry.decisionTrace.steps.length }
            : undefined;
          return `${time} ${formatPermissionDecision(entry, language, trace)}`;
        }),
      };
    } catch { /* 留 null */ }

    const lines = formatPermissionsBlock(language, { mode, rules, decisions });
    ctx.output.info(lines.join('\n'));
    return { success: true };
  },
};

// ---------------------------------------------------------------------------
// /ps /stop — 后台任务 UX（机制在 host/tools/shell/backgroundTasks，
// CLI 只做呈现与控制）
// ---------------------------------------------------------------------------

function fmtTaskDuration(ms: number): string {
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}m${seconds}s`;
}

function truncateCommand(command: string, max = 50): string {
  const oneLine = command.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 3)}...` : oneLine;
}

const psCommand: CommandDefinition = {
  id: 'ps',
  name: commandCopy.ps.zh.name,
  description: commandCopy.ps.zh.description,
  category: 'status',
  surfaces: ['cli'],
  handler: async (ctx) => {
    const text = commandCopy.ps[ctx.getLocale?.() ?? 'zh'];
    let getAllBackgroundTasks: BackgroundTasksModule['getAllBackgroundTasks'];
    try {
      ({ getAllBackgroundTasks } = await loadCommandPort<BackgroundTasksModule>(ctx, 'loadBackgroundTasks'));
    } catch (err: unknown) {
      return missingPortResult(ctx, err);
    }
    const tasks = getAllBackgroundTasks().sort((a, b) => b.startTime - a.startTime);
    if (tasks.length === 0) {
      ctx.output.info(text.empty);
      return { success: true };
    }
    const lines = [text.title];
    for (const task of tasks) {
      const icon = task.status === 'running' ? '▶' : task.status === 'completed' ? '✓' : '✗';
      const exit = task.exitCode !== undefined ? ` exit=${task.exitCode}` : '';
      lines.push(
        `  ${icon} ${task.taskId.slice(0, 8)}  ${task.status.padEnd(9)} ${fmtTaskDuration(task.duration).padStart(6)}${exit}  ${truncateCommand(task.command)}`,
      );
    }
    lines.push(text.hint);
    ctx.output.info(lines.join('\n'));
    return { success: true };
  },
};

const stopCommand: CommandDefinition = {
  id: 'stop',
  name: commandCopy.stop.zh.name,
  description: commandCopy.stop.zh.description,
  category: 'tools',
  surfaces: ['cli'],
  args: [{ name: 'taskId', description: commandCopy.stop.zh.arg, required: true }],
  handler: async (ctx, args) => {
    const text = commandCopy.stop[ctx.getLocale?.() ?? 'zh'];
    const query = (args[0] ?? '').trim();
    if (!query) {
      return { success: false, message: text.usage };
    }
    let getAllBackgroundTasks: BackgroundTasksModule['getAllBackgroundTasks'];
    let killBackgroundTask: BackgroundTasksModule['killBackgroundTask'];
    try {
      ({ getAllBackgroundTasks, killBackgroundTask } = await loadCommandPort<BackgroundTasksModule>(ctx, 'loadBackgroundTasks'));
    } catch (err: unknown) {
      return missingPortResult(ctx, err);
    }
    const matches = getAllBackgroundTasks().filter((t) => t.taskId.startsWith(query));
    if (matches.length === 0) {
      return { success: false, message: `${text.missing}${query}` };
    }
    if (matches.length > 1) {
      return { success: false, message: text.ambiguous(matches.length) };
    }
    const task = matches[0];
    const short = task.taskId.slice(0, 8);
    if (task.status !== 'running') {
      ctx.output.info(text.ended(short, task.status));
      return { success: true };
    }
    const result = await killBackgroundTask(task.taskId);
    if (!result.success) {
      return { success: false, message: result.error ?? text.failed(short) };
    }
    ctx.output.success(text.stopped(short, truncateCommand(task.command)));
    return { success: true };
  },
};

export const newCommands: CommandDefinition[] = [
  agentsCommand,
  statusCommand,
  pluginsCommand,
  hooksCommand,
  costCommand,
  contextCommand,
  permissionsCommand,
  psCommand,
  stopCommand,
];
