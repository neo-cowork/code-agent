// ============================================================================
// ExcelAutomate (Wave 2 — excel: native ToolModule)
//
// 旧版: src/host/tools/excel/excelAutomate.ts (legacy Tool dispatcher)
// 改造点：
// - 4 参数签名 (args, ctx, canUseTool, onProgress)
// - inline canUseTool 闸门 + abort 检查 + onProgress 事件
// - 错误码规范化：INVALID_ARGS / PERMISSION_DENIED / ABORTED / EXCEL_ERROR
// - 行为保真：7 个 action（read / generate / edit / automate / list_sheets /
//   get_range / validate_formulas）输出格式（中文文案、表情符号、表头）1:1 复刻
// - 直接调下游：
//   * read     → executeReadXlsx (native, modules/network/readXlsx)
//   * generate → executeExcelGenerate (native, modules/network/excelGenerate) — Wave 4 D2b 升级
//   * edit     → executeExcelEdit (legacy helper，需 legacy ctx)
//   * automate / list_sheets / get_range → executeXlwingsExecute (native,
//     modules/network/xlwingsExecute) — Wave 4 D2b 升级
//   * validate_formulas → executePythonScript('excel_recalc.py', ...)
// ============================================================================

import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { executeReadXlsx } from '../network/readXlsx';
import { executeExcelGenerate } from '../network/excelGenerate';
import { executeNumbers } from './numbers';
import { executeXlwingsExecute } from '../network/xlwingsExecute';
import { executeExcelEdit, type ExcelEditParams } from '../../excel/excelEdit';
import { executePythonScript } from '../../utils/pythonBridge';
import { buildLegacyCtxFromProtocol, adaptLegacyResult } from '../_helpers/legacyAdapter';
import { excelAutomateSchema as schema } from './excelAutomate.schema';
import { createFileArtifact } from '../../artifacts/artifactMeta';
import { materializeExcelGenerateOutput, resolveExcelWriteTargets } from './resolveExcelWriteTargets';
import { describeWorkbookCharts } from './workbookCharts';
import { describeEmptyHeaders } from './workbookHeaders';
import { resolveInputPath } from '../../utils/resolveInputPath';
import { getResourceLockManager } from '../../../services/infra/resourceLockManager';
import { getFileMutationActorId } from '../file/fileMutationIdentity';

const LOCK_HOLD_TIMEOUT_MS = 60_000;
const LOCK_WAIT_TIMEOUT_MS = 10_000;

type ExcelAction = 'read' | 'generate' | 'edit' | 'automate' | 'list_sheets' | 'get_range' | 'validate_formulas';

const VALID_ACTIONS: ExcelAction[] = [
  'read',
  'generate',
  'edit',
  'automate',
  'list_sheets',
  'get_range',
  'validate_formulas',
];

interface FormulaErrorRow {
  cell: string;
  sheet: string;
  error_type: string;
  formula: string;
}

interface FormulaValueRow {
  sheet: string;
  cell: string;
  formula: string;
  value: unknown;
  /** 这一行公式左侧的文字（如“华北”），模型据此把数值和名称对上。 */
  row_label?: string | null;
}

interface FormulaValidateResult {
  total_formulas?: number;
  total_errors?: number;
  status?: string;
  error_summary?: FormulaErrorRow[];
  recalc_requested?: boolean;
  recalculated?: boolean;
  recalc_skipped_reason?: string | null;
  formula_values?: FormulaValueRow[];
  omitted_formula_values?: number;
}

const MAX_DISPLAYED_FORMULA_VALUES = 50;
const MAX_DISPLAYED_RANGES = 6;

/** 公式里行号写死的多行区域（`销售明细!$F$2:$F$13`）；整列引用 `F:F` 和单行区域不算。 */
function fixedRowRanges(values: readonly FormulaValueRow[]): string[] {
  const ranges = new Set<string>();
  for (const { formula } of values) {
    for (const match of String(formula).matchAll(/(?:(?:'[^']+'|[^\s'"(),;:=+\-*/&<>^]+)!)?\$?[A-Z]{1,3}\$?(\d+):\$?[A-Z]{1,3}\$?(\d+)/g)) {
      if (match[1] !== match[2]) ranges.add(match[0].replaceAll('$', ''));
    }
  }
  return [...ranges];
}

const allowAllChild: CanUseToolFn = async () => ({ allow: true });

export async function executeExcelAutomate(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const action = args.action;
  if (typeof action !== 'string') {
    return { ok: false, error: 'action must be a string', code: 'INVALID_ARGS' };
  }
  if (!VALID_ACTIONS.includes(action as ExcelAction)) {
    return {
      ok: false,
      error: `Unknown action: "${action}". Valid actions: read, generate, edit, automate, list_sheets, get_range, validate_formulas`,
      code: 'INVALID_ARGS',
    };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: `excel ${action}` });

  switch (action as ExcelAction) {
    case 'read': {
      // Delegate to native read_xlsx (modules/network/readXlsx.ts)
      if (!args.file_path) {
        return { ok: false, error: 'action "read" requires file_path parameter', code: 'INVALID_ARGS' };
      }
      const result = await executeReadXlsx(
        {
          file_path: args.file_path,
          sheet: args.sheet,
          format: args.format,
          max_rows: args.max_rows,
        },
        ctx,
        allowAllChild,
      );
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('ExcelAutomate done', { action, ok: result.ok });
      return result;
    }

    case 'generate': {
      // Delegate to native excel_generate (modules/network/excelGenerate.ts)
      if (!args.title || !args.data) {
        return {
          ok: false,
          error: 'action "generate" requires title and data parameters',
          code: 'INVALID_ARGS',
        };
      }
      materializeExcelGenerateOutput(args);
      if (!resolveExcelWriteTargets(args, ctx.workingDir).length) {
        return { ok: false, error: 'Invalid Excel write target', code: 'INVALID_ARGS' };
      }
      const result = await executeExcelGenerate(
        {
          title: args.title,
          data: args.data,
          theme: args.theme,
          output_path: resolveExcelWriteTargets(args, ctx.workingDir)[0],
          overwrite: args.overwrite,
          sheet_name: args.sheet_name,
        },
        ctx,
        allowAllChild,
      );
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('ExcelAutomate done', { action, ok: result.ok });
      return result;
    }

    case 'edit': {
      // Delegate to executeExcelEdit (legacy helper, takes legacy ctx)
      if (!args.file_path) {
        return {
          ok: false,
          error: 'action "edit" requires file_path parameter',
          code: 'INVALID_ARGS',
        };
      }
      if (!args.operations) {
        return {
          ok: false,
          error: 'action "edit" requires operations parameter',
          code: 'INVALID_ARGS',
        };
      }
      const [resolvedPath] = resolveExcelWriteTargets(args, ctx.workingDir);
      if (!resolvedPath) return { ok: false, error: 'Invalid Excel write target', code: 'INVALID_ARGS' };
      const actorId = getFileMutationActorId(ctx);
      if (!actorId) {
        return {
          ok: false,
          error: 'ExcelAutomate edit requires a non-empty agentId to isolate concurrent file mutations.',
          code: 'MISSING_AGENT_IDENTITY',
        };
      }
      const lockManager = getResourceLockManager();
      const holderId = actorId;
      const lockResult = await lockManager.acquire(holderId, resolvedPath, 'exclusive', {
        type: 'file',
        timeout: LOCK_HOLD_TIMEOUT_MS,
        wait: true,
        waitTimeout: LOCK_WAIT_TIMEOUT_MS,
      });
      if (!lockResult.acquired) {
        return {
          ok: false,
          error: `Cannot acquire lock for ${resolvedPath}: ${lockResult.reason}. File may be in use by another operation.`,
          code: 'EXCEL_ERROR',
        };
      }
      try {
        const legacyCtx = buildLegacyCtxFromProtocol(ctx, canUseTool);
        const legacyResult = await executeExcelEdit(
          {
            file_path: resolvedPath,
            operations: args.operations as ExcelEditParams['operations'],
            dry_run: args.dry_run as boolean | undefined,
          },
          legacyCtx,
        );
        onProgress?.({ stage: 'completing', percent: 100 });
        ctx.logger.debug('ExcelAutomate done', { action, ok: legacyResult.success });
        const result = adaptLegacyResult(legacyResult);
        if (!result.ok && legacyResult.userMessage) {
          return { ...result, code: legacyResult.code, userMessage: legacyResult.userMessage };
        }
        if (!result.ok) return result;
        const artifact = args.dry_run
          ? undefined
          : await createFileArtifact(resolvedPath, schema.name, ctx, {
            kind: 'spreadsheet',
            metadata: {
              action: 'edit',
              operation: 'excel_edit',
              path: resolvedPath,
              operationCount: Array.isArray(args.operations) ? args.operations.length : undefined,
            },
          }).catch(() => undefined);
        return {
          ...result,
          meta: {
            ...(result.meta ?? {}),
            action: 'edit',
            operation: 'excel_edit',
            path: resolvedPath,
            outputPath: resolvedPath,
            operationCount: Array.isArray(args.operations) ? args.operations.length : undefined,
            dryRun: Boolean(args.dry_run),
            changedFiles: args.dry_run ? [] : [resolvedPath],
            ...(artifact ? { artifact } : {}),
          },
        };
      } finally {
        lockManager.release(holderId, resolvedPath);
      }
    }

    case 'automate': {
      // Delegate to native xlwings_execute (modules/network/xlwingsExecute.ts)
      if (!args.operation) {
        return {
          ok: false,
          error: 'action "automate" requires operation parameter',
          code: 'INVALID_ARGS',
        };
      }
      if (args.app === 'numbers') {
        const result = await executeNumbers(args, ctx);
        onProgress?.({ stage: 'completing', percent: 100 });
        return result;
      }
      const automateArgs = {
        operation: args.operation,
        file_path: args.file_path,
        sheet: args.sheet,
        range: args.range,
        data: args.data,
        macro_name: args.macro_name,
        macro_args: args.macro_args,
        chart_type: args.chart_type,
        chart_title: args.chart_title,
        chart_position: args.chart_position,
        save: args.save,
      };
      const mutatesWorkbook = ['write', 'run_macro', 'create_chart'].includes(String(args.operation));
      if (!mutatesWorkbook) {
        const result = await executeXlwingsExecute(automateArgs, ctx, allowAllChild);
        onProgress?.({ stage: 'completing', percent: 100 });
        ctx.logger.debug('ExcelAutomate done', { action, ok: result.ok });
        return result;
      }
      if (typeof args.file_path !== 'string' || args.file_path.length === 0) {
        return {
          ok: false,
          error: 'Mutating Excel automation requires file_path so concurrent writes can be isolated.',
          code: 'INVALID_ARGS',
        };
      }
      const resolvedPath = resolveInputPath(args.file_path, ctx.workingDir);
      const actorId = getFileMutationActorId(ctx);
      if (!actorId) {
        return {
          ok: false,
          error: 'ExcelAutomate automate requires a non-empty agentId to isolate concurrent file mutations.',
          code: 'MISSING_AGENT_IDENTITY',
        };
      }
      const lockManager = getResourceLockManager();
      const holderId = actorId;
      const lockResult = await lockManager.acquire(holderId, resolvedPath, 'exclusive', {
        type: 'file',
        timeout: LOCK_HOLD_TIMEOUT_MS,
        wait: true,
        waitTimeout: LOCK_WAIT_TIMEOUT_MS,
      });
      if (!lockResult.acquired) {
        return {
          ok: false,
          error: `Cannot acquire lock for ${resolvedPath}: ${lockResult.reason}. File may be in use by another operation.`,
          code: 'EXCEL_ERROR',
        };
      }
      try {
        const result = await executeXlwingsExecute(
          { ...automateArgs, file_path: resolvedPath },
          ctx,
          allowAllChild,
        );
        onProgress?.({ stage: 'completing', percent: 100 });
        ctx.logger.debug('ExcelAutomate done', { action, ok: result.ok });
        return result;
      } finally {
        lockManager.release(holderId, resolvedPath);
      }
    }

    case 'list_sheets': {
      // Shortcut: try xlwings first (open workbook), fallback to read_xlsx metadata
      if (!args.file_path) {
        return {
          ok: false,
          error: 'action "list_sheets" requires file_path parameter',
          code: 'INVALID_ARGS',
        };
      }
      const workbookPath = resolveInputPath(String(args.file_path), ctx.workingDir);
      const chartFacts = async (): Promise<string> => {
        const charts = await describeWorkbookCharts(workbookPath);
        return charts && `\n\n${charts}`;
      };
      const xlResult = await executeXlwingsExecute(
        { operation: 'list_sheets', file_path: args.file_path },
        ctx,
        allowAllChild,
      );
      if (xlResult.ok) {
        onProgress?.({ stage: 'completing', percent: 100 });
        ctx.logger.debug('ExcelAutomate done', { action, ok: true });
        return { ...xlResult, output: `${xlResult.output}${await chartFacts()}` };
      }
      // Fallback: use read_xlsx to derive sheet names from metadata
      const readResult = await executeReadXlsx(
        { file_path: args.file_path, max_rows: 1 },
        ctx,
        allowAllChild,
      );
      if (readResult.ok && readResult.meta && Array.isArray(readResult.meta.availableSheets)) {
        const sheets = readResult.meta.availableSheets as string[];
        onProgress?.({ stage: 'completing', percent: 100 });
        ctx.logger.debug('ExcelAutomate done', { action, ok: true });
        return {
          ok: true,
          output: `📋 工作表列表 (${sheets.length}):\n${sheets.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}${await chartFacts()}`,
          meta: { sheets },
        };
      }
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('ExcelAutomate done', { action, ok: readResult.ok });
      return readResult;
    }

    case 'get_range': {
      // Shortcut for reading a specific range via xlwings
      if (!args.range) {
        return {
          ok: false,
          error: 'action "get_range" requires range parameter',
          code: 'INVALID_ARGS',
        };
      }
      const result = await executeXlwingsExecute(
        {
          operation: 'read',
          file_path: args.file_path,
          sheet: args.sheet,
          range: args.range,
        },
        ctx,
        allowAllChild,
      );
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('ExcelAutomate done', { action, ok: result.ok });
      return result;
    }

    case 'validate_formulas': {
      if (!args.file_path) {
        return {
          ok: false,
          error: 'action "validate_formulas" requires file_path parameter',
          code: 'INVALID_ARGS',
        };
      }
      const filePathArg = args.file_path as string;
      const filePath = resolveInputPath(filePathArg, ctx.workingDir);

      const pyArgs = ['--file', filePath];
      if (args.recalc) pyArgs.push('--recalc');

      const result = (await executePythonScript('excel_recalc.py', pyArgs)) as FormulaValidateResult & {
        success: boolean;
        error?: string;
        code?: string;
      };
      if (!result.success) {
        onProgress?.({ stage: 'completing', percent: 100 });
        return {
          ok: false,
          error: result.error || 'Formula validation failed',
          code: result.code ?? 'EXCEL_ERROR',
        };
      }

      const errors = result.error_summary || [];
      const recalcRequested = Boolean(args.recalc) || result.recalc_requested === true;
      const recalcNotRun = recalcRequested && (result.recalculated !== true || result.status === 'not_recalculated');
      const hasErrors = errors.length > 0 || (result.total_errors ?? 0) > 0 || (result.status !== 'clean' && !recalcNotRun);

      let output = `📊 公式验证完成\n\n`;
      output += `公式总数: ${result.total_formulas}\n`;
      output += `错误数量: ${result.total_errors}\n`;
      if (hasErrors) {
        output += `状态: ⚠️ 发现错误\n`;
      } else if (recalcNotRun) {
        output += `状态: ⚠️ 未重算（未执行公式重算，未确认计算结果）\n`;
      } else {
        output += `状态: ✅ 无错误\n`;
      }

      if (recalcNotRun) {
        const reason = result.recalc_skipped_reason
          || 'No recalculation was performed (LibreOffice unavailable or recalculation failed).';
        output += `重算说明: ${reason}\n`;
      }

      const allValues = Array.isArray(result.formula_values) ? result.formula_values : [];
      if (allValues.length > 0) {
        const shownValues = allValues.slice(0, MAX_DISPLAYED_FORMULA_VALUES);
        const omittedCount = (result.omitted_formula_values ?? 0) + Math.max(0, allValues.length - shownValues.length);
        output += `\n公式计算值:\n`;
        for (const item of shownValues) {
          const displayVal = item.value === null || item.value === undefined
            ? '(not calculated yet)'
            : String(item.value);
          const label = item.row_label ? ` [本行: ${item.row_label}]` : '';
          output += `  - ${item.sheet}!${item.cell}: ${displayVal} (${item.formula})${label}\n`;
        }
        if (omittedCount > 0) {
          output += `  ... (${omittedCount} more omitted)\n`;
        }
        const ranges = fixedRowRanges(allValues);
        if (ranges.length > 0) {
          const more = ranges.length > MAX_DISPLAYED_RANGES ? ` 等 ${ranges.length} 处` : '';
          output += `\n公式引用的行是固定的: ${ranges.slice(0, MAX_DISPLAYED_RANGES).join('、')}${more}。改动这些行里的数会更新结果，在最后一行下面新增的行不会计入。回复和工作表里的说明都要这样写；工作表里已经写了“新增会自动更新”或别的范围的，改掉再保存。\n`;
        }
      }

      const charts = await describeWorkbookCharts(filePath);
      if (charts) output += `\n${charts}\n`;
      const emptyHeaders = await describeEmptyHeaders(filePath);
      if (emptyHeaders) output += `\n${emptyHeaders}\n`;

      if (errors.length > 0) {
        output += `\n错误详情:\n`;
        for (const err of errors) {
          output += `  - ${err.sheet}!${err.cell}: ${err.error_type} (${err.formula})\n`;
        }
      }

      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('ExcelAutomate done', { action, ok: true });
      return {
        ok: true,
        output,
        meta: result as unknown as Record<string, unknown>,
      };
    }
  }
}

class ExcelAutomateHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeExcelAutomate(args, ctx, canUseTool, onProgress);
  }
}

export const excelAutomateModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ExcelAutomateHandler();
  },
};
