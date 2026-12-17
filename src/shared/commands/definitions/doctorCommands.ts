// ============================================================================
// Doctor Commands - /doctor
// 跨 CLI + GUI 的统一健康检查入口。
//
// CLI surface: ctx.loadDoctorRunner 注入 runDoctor()，按表格分段打印。
// GUI surface: 通过 IPC（provider:run_doctor）调用，输出文本结果到对话流。
//   GUI 用户也可通过设置面板的"诊断"按钮调起 ProviderDoctorDialog（旧路径）。
// ============================================================================

import { commandCopy } from '../../i18n/registryCommands';
import { formatDoctorMessage } from '../formatDoctorMessage';
import type {
  CommandContext,
  CommandDefinition,
  CommandResult,
} from '../types';
import { loadCommandPort } from '../loadCommandPort';

// 与 src/host/diagnostics/types.ts 对齐的轻量副本，避免 shared 引用 main
type DoctorCategory =
  | 'environment'
  | 'database'
  | 'config'
  | 'disk'
  | 'network'
  | 'provider_health'
  | 'mcp'
  | 'hooks'
  | 'version';

type DoctorStatus = 'pass' | 'warn' | 'fail' | 'skip';

interface DoctorItem {
  category: DoctorCategory;
  name: string;
  status: DoctorStatus;
  message: string;
  details?: string;
  /** Text-only reports need the cause that was moved out of the row summary. */
  includeDetailsInText?: boolean;
  suggestion?: string;
  durationMs?: number;
}

interface DoctorReport {
  timestamp: number;
  durationMs: number;
  items: DoctorItem[];
  summary: { pass: number; warn: number; fail: number; skip: number };
}

// ----------------------------------------------------------------------------
// Rendering helpers
// ----------------------------------------------------------------------------

const CATEGORY_LABELS: Record<DoctorCategory, string> = {
  environment: 'Environment',
  database: 'Database',
  config: 'Config',
  disk: 'Disk',
  network: 'Network',
  provider_health: 'Provider Health',
  mcp: 'MCP',
  hooks: 'Hooks',
  version: 'Version',
};

const CATEGORY_ORDER: DoctorCategory[] = [
  'environment',
  'database',
  'config',
  'disk',
  'network',
  'provider_health',
  'mcp',
  'hooks',
  'version',
];

const STATUS_GLYPH: Record<DoctorStatus, string> = {
  pass: '✓',
  warn: '⚠',
  fail: '✗',
  skip: '-',
};

function formatReport(report: DoctorReport): string {
  const lines: string[] = [];
  const grouped = new Map<DoctorCategory, DoctorItem[]>();
  for (const item of report.items) {
    const group = grouped.get(item.category);
    if (group) group.push(item);
    else grouped.set(item.category, [item]);
  }

  for (const cat of CATEGORY_ORDER) {
    const items = grouped.get(cat);
    if (!items || items.length === 0) continue;
    lines.push('');
    lines.push(`── ${CATEGORY_LABELS[cat]} ──`);
    for (const item of items) {
      const glyph = STATUS_GLYPH[item.status];
      const main = `  ${glyph} ${item.name.padEnd(28)} ${formatDoctorMessage(item)}`;
      lines.push(main);
      if (item.suggestion) {
        lines.push(`      → ${item.suggestion}`);
      }
    }
  }

  const { pass, warn, fail, skip } = report.summary;
  lines.push('');
  lines.push(
    `Summary: ${pass} pass / ${warn} warn / ${fail} fail / ${skip} skip   ⏱ ${(report.durationMs / 1000).toFixed(1)}s`,
  );

  return lines.join('\n');
}

// ----------------------------------------------------------------------------
// Surface-specific dispatchers
// ----------------------------------------------------------------------------

async function runViaCliSurface(ctx: CommandContext): Promise<DoctorReport> {
  const { runDoctor } = await loadCommandPort<{ runDoctor: () => Promise<DoctorReport> }>(ctx, 'loadDoctorRunner');
  return runDoctor();
}

async function runViaGuiSurface(): Promise<DoctorReport> {
  // 通过 renderer-only 包装模块走 IPC，避免把 ipcService 作为无效 dynamic import 打进主包。
  const { runDoctorViaGuiSurface } = await import('../../../renderer/services/doctorGuiSurface');
  return runDoctorViaGuiSurface<DoctorReport>();
}

// ----------------------------------------------------------------------------
// Command definition
// ----------------------------------------------------------------------------

export const doctorCommand: CommandDefinition = {
  id: 'doctor',
  name: commandCopy.doctor.zh.name,
  description: commandCopy.doctor.zh.description,
  category: 'system',
  surfaces: ['cli', 'gui'],
  aliases: ['diagnose'],
  handler: async (ctx: CommandContext): Promise<CommandResult> => {
    const text = commandCopy.doctor[ctx.getLocale?.() ?? 'zh'];
    ctx.output.info(text.running);
    try {
      const report =
        ctx.surface === 'cli' ? await runViaCliSurface(ctx) : await runViaGuiSurface();
      ctx.output.info(formatReport(report));

      if (report.summary.fail > 0) {
        ctx.output.error(text.failures(report.summary.fail));
        return { success: false, data: report };
      }
      if (report.summary.warn > 0) {
        ctx.output.warn(text.warnings(report.summary.warn));
      } else {
        ctx.output.success(text.passed);
      }
      return { success: true, data: report };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.output.error(`${text.failed}${msg}`);
      return { success: false, message: msg };
    }
  },
};

export const doctorCommands: CommandDefinition[] = [doctorCommand];
