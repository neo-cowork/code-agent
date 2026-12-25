// ExcelAutomate 审批卡的标题 / 问句 / 后果行：按操作说清楚对哪个工作簿做什么。
// 通用卡会把参数原样列出（「操作: automate」「详情: run_macro」），内部动作名不能上卡。
import { EXCEL_READ_ACTIONS } from '@shared/constants/excelActions';
import { redactCredentialText } from '@shared/security/secretPatterns';
import type { Translations } from '../../hooks/useI18n';
import type { PermissionRequest } from './types';

type ExcelCopy = Translations['decisionCard']['permission']['excelWorkbook'];

interface ExcelApprovalCopy {
  title: string;
  question: string;
  consequence: string | undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function isExcelWorkbookApproval(request: PermissionRequest): boolean {
  return request.tool.trim() === 'ExcelAutomate';
}

/** The workbook the call touches: generate writes output_path, every other action works on file_path. */
export function excelApprovalFilePath(request: PermissionRequest): string | undefined {
  const { details } = request;
  return text(text(details.action) === 'generate' ? details.output_path : details.file_path) || undefined;
}

export function describeExcelWorkbookApproval(request: PermissionRequest, t: Translations): ExcelApprovalCopy {
  const c: ExcelCopy = t.decisionCard.permission.excelWorkbook;
  const { details } = request;
  const path = excelApprovalFilePath(request);
  const file = path ? redactCredentialText(path.split(/[\\/]/u).filter(Boolean).pop() ?? path) : c.fileFallback;
  const macro = redactCredentialText(text(details.macro_name));
  // 中文句里文件名两侧留空格；没有文件名时补的是中文短语，空格要收掉（「读取当前打开的工作簿」）。
  const tight = !path && /[\u3400-\u9fff]/u.test(c.fileFallback);
  const fill = (template: string): string => (tight ? template.replace(/ ?\{file\} ?/u, '{file}') : template)
    .replace('{file}', () => file).replace('{macro}', () => macro);
  const action = text(details.action);
  if (EXCEL_READ_ACTIONS.has(action)) {
    const template = t.decisionCard.permission.questionReadObject;
    const label = path && /[\u3400-\u9fff]\{label\}[\u3400-\u9fff]/u.test(template) ? ` ${file} ` : file;
    return {
      title: c.titleRead,
      question: template.replace('{label}', () => label),
      consequence: undefined,
    };
  }
  if (action === 'edit') return { title: c.titleEdit, question: fill(c.questionEdit), consequence: c.consequenceChange };
  if (action === 'generate') return { title: c.titleGenerate, question: fill(c.questionGenerate), consequence: c.consequenceChange };
  if (action !== 'automate') return { title: c.titleOther, question: fill(c.questionOther), consequence: c.consequenceAutomation };
  if (details.app === 'numbers') {
    const n = c.numbers;
    const title = n.title;
    const name = (value: unknown) => redactCredentialText(text(value)) || n.unique;
    const fields: Record<string, string> = {
      document: name(details.document), sheet: name(details.sheet), table: name(details.table),
      range: redactCredentialText(text(details.range)), index: String(details.index ?? ''),
      count: String(details.count ?? 1),
    };
    const format = (template: string) => template.replace(/\{(\w+)\}/gu, (_, key: string) => fields[key]);
    const consequence = format(n.target);
    const describe = (template: string) => ({ title, question: format(template), consequence });
    switch (details.operation) {
      case 'list_documents': return { title, question: n.list, consequence: undefined };
      case 'read': return describe(n.read);
      case 'write': return describe(n.write);
      case 'set_formula': return describe(n.formula);
      case 'insert_rows': return describe(n.insertRows);
      case 'insert_columns': return describe(n.insertColumns);
      case 'delete_rows': return describe(n.deleteRows);
      case 'delete_columns': return describe(n.deleteColumns);
      default: return describe(t.decisionCard.permission.genericApprovalQuestion);
    }
  }
  switch (text(details.operation)) {
    case 'run_macro':
      return {
        title: c.titleRunMacro,
        question: fill(macro ? c.questionRunMacro : c.questionRunMacroUnnamed),
        consequence: c.consequenceRunMacro,
      };
    case 'write':
      return { title: c.titleWrite, question: fill(c.questionWrite), consequence: c.consequenceAutomation };
    case 'create_chart':
      return { title: c.titleChart, question: fill(c.questionChart), consequence: c.consequenceAutomation };
    case 'check':
      return { title: c.titleCheck, question: c.questionCheck, consequence: undefined };
    case 'get_active':
    case 'read':
      return { title: c.titleRead, question: fill(c.questionRead), consequence: undefined };
    default:
      return { title: c.titleOther, question: fill(c.questionOther), consequence: c.consequenceAutomation };
  }
}
