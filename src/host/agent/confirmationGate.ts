// ============================================================================
// Confirmation Gate - 细粒度确认门控
// ============================================================================
//
// 写操作前展示 before/after 预览 + 确认对话框，策略可配置。
// 复用现有 requestPermission 回调，扩展 PermissionRequest 类型。

import { parse, tokTypes } from 'acorn';
import { commandEffects } from '../../shared/security/commandEffects';
import { catalogConnectorParamLabel, catalogConnectorToolPhrase } from '../../shared/utils/catalogConnectorToolLabel';
import * as Diff from 'diff';
import type {
  ConfirmationPreview,
  ConfirmationContext,
  ToolConfirmationConfig,
} from '../../shared/contract/confirmation';
import { toolUserLabel } from '../../shared/utils/toolUserLabel';
import { aggregateEditArgsText } from '../../shared/utils/editToolArgs';
import { getHostConnectorCopy } from '../../shared/i18n/hostConnectorCopy';
import { getDelegateSessionPreviewMessages } from '../../shared/i18n/delegateSessionPreview';
import { getSpawnAgentPreviewMessages } from '../../shared/i18n/spawnAgentPreview';
import { CALENDAR_PREVIEW_LABELS, findToolParamLabel, isHiddenParamEntry, isPathLikeParamKey } from '../../shared/i18n/toolParamLabels';
import { PARAM_PREVIEW } from '../../shared/constants';
import { PARAM_PREVIEW_COPY } from '../../shared/i18n/approvalPreview';
import { isWebActionInput, WEB_ACTION_FIELDS } from '../../shared/utils/webActionPreviewFields';
import { humanizeToolPath } from '../../shared/utils/humanizeToolPath';
import { classifyToolPath } from '../tools/utils/toolPathKind';
import { buildMemoryDraftPreview } from './memoryDraftPreview';
import { capParamText, describeParamValue, isHostOnlyDetail, namesSecret } from './genericParamPreview';
import { getHostUiLocale, type HostUiLocale } from '../config/hostUiLocale';
import { canonicalizeCommand } from '../security/canonicalizeCommand';
import { hasRmRecursiveOrForce } from '../../shared/rmDangerFlags';
import { isSensitiveLogKey, redactCommandSecrets } from '../security/secretRedaction';
import { isBashToolName } from '../tools/toolNames';
import { resolveSubagentUserLabel } from './resolveSubagentUserLabel';
import { resolveAgent } from './agentRegistry';
import { relativizeWorkspacePaths } from './workspacePathDisplay';
import { getTask } from '../services/planning/taskStore';
import { createLogger } from '../services/infra/logger';
import { getDatabase } from '../services/core/databaseService';

const logger = createLogger('ConfirmationGate');

// 子代理审批：角色是否带写/执行能力，按角色真实工具表判断；未知角色按“有写权限”展示（宁多勿少）。
const SPAWN_WRITE_TOOL_PATTERN = /^(bash|write|edit|multiedit|append|notebookedit|write_file|edit_file|append_file)$/i;

function describeSpawnPermission(role: unknown, messages: ReturnType<typeof getSpawnAgentPreviewMessages>): string {
  const roleId = typeof role === 'string' ? role.trim() : '';
  const agent = roleId ? resolveAgent(roleId) : undefined;
  const readOnly = agent?.readonly === true
    && !(agent.tools ?? []).some(tool => SPAWN_WRITE_TOOL_PATTERN.test(tool));
  return readOnly ? messages.readOnlyPermission : messages.writePermission;
}

// 绝对路径的展示侧改写共用 workspacePathDisplay（工作区内 → ./相对路径，
// 工作区外确认门保留原样：不得隐藏真实目标；代理树则只留最后两段）。

// 危险工具列表
const DANGEROUS_TOOLS = new Set([
  'bash', 'Bash',
  'write_file', 'Write',
  'append_file', 'Append',
  'edit_file', 'Edit',
  'mail_send',
  'calendar_delete_event',
  'reminders_delete',
]);

// The shell cannot expand a single quoted argument. Ignore only closing
// delimiters confirmed by the JS parser, never redirects in strings or templates.
function redirectSource(original: string, canonical: string): string {
  if (!canonical.includes('>/')) return canonical;
  const script = /^\s*node\s+(?:-e|--eval)\s+'([^']*)'\s*$/u.exec(original)?.[1];
  if (!script) return canonical;
  const characters = script.split('');
  try {
    parse(script, {
      ecmaVersion: 'latest',
      onToken(token) {
        if (token.type !== tokTypes.regexp) return;
        const end = script.lastIndexOf('/', token.end - 1);
        if (characters[end - 1] === '>') characters[end] = ' ';
      },
    });
  } catch {
    return canonical;
  }
  const filtered = canonicalizeCommand("node -e '" + characters.join('') + "'");
  return filtered.parsingFailed ? canonical : filtered.command;
}

function stripNullDeviceRedirects(source: string): string {
  return source.replace(/>\s*\/dev\/null(?=\s|$|[;&|)])/g, ' ');
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[,\n;]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function formatTimestamp(value: unknown, locale: HostUiLocale): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return new Date(value).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN');
}

function pushDetail(lines: string[], label: string, value: string | null | undefined): void {
  if (!value) return;
  lines.push(`${label}: ${value}`);
}

/** wake_on 审批卡要写等的是哪个自动化：按 job_id 只读查名字；查不到或库不可用就不给名字（卡片说「这个自动化」）。 */
function automationNameForApproval(jobId: unknown): string | undefined {
  if (typeof jobId !== 'string' || !jobId.trim()) return undefined;
  try {
    const row = getDatabase().getDb()?.prepare('SELECT name FROM cron_jobs WHERE id = ?').get(jobId.trim()) as { name?: unknown } | undefined;
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    if (!name) logger.info('Self-wake approval: automation name not found', { jobId: jobId.trim() });
    return name || undefined;
  } catch (error) {
    logger.warn('Self-wake approval: automation name lookup failed', { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

const DEFAULT_CONFIG: ToolConfirmationConfig = {
  policy: 'ask_if_dangerous',
  overrides: {},
};

const TASK_STATUS_LABELS: Record<HostUiLocale, Record<string, string>> = {
  zh: {
    pending: '待开始',
    in_progress: '进行中',
    completed: '已完成',
    blocked: '受阻',
    cancelled: '已取消',
    deleted: '已删除',
    needs_decision: '待你决定',
    user_action: '需要你操作',
  },
  en: {
    pending: 'Pending',
    in_progress: 'In progress',
    completed: 'Completed',
    blocked: 'Blocked',
    cancelled: 'Cancelled',
    deleted: 'Deleted',
    needs_decision: 'Needs decision',
    user_action: 'Needs your action',
  },
};

function formatTaskStatusLabel(status: unknown, locale: HostUiLocale): string | undefined {
  if (typeof status !== 'string' || !status.trim()) return undefined;
  return TASK_STATUS_LABELS[locale][status.trim()] ?? status.trim();
}

function summarizeValidationSteps(steps: unknown, locale: HostUiLocale): { count: number; detail?: string } {
  if (!Array.isArray(steps) || steps.length === 0) return { count: 0 };
  const descriptions: string[] = [];
  for (const rawStep of steps.slice(0, 3)) {
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as { label?: unknown; action?: { type?: unknown } };
    const label = typeof step.label === 'string' && step.label.trim() ? step.label.trim() : undefined;
    if (label) {
      descriptions.push(label);
      continue;
    }
    const actionType = typeof step.action?.type === 'string' ? step.action.type : '';
    const mapZh: Record<string, string> = {
      click: '点击页面元素',
      'click-selector': '点击控件',
      hover: '悬停检查',
      type: '输入内容',
      press: '按键交互',
      wait: '等待渲染',
    };
    const mapEn: Record<string, string> = {
      click: 'Click element',
      'click-selector': 'Click control',
      hover: 'Hover element',
      type: 'Type text',
      press: 'Press key',
      wait: 'Wait for render',
    };
    const base = (locale === 'en' ? mapEn[actionType] : mapZh[actionType]) || actionType;
    if (base) descriptions.push(base);
  }
  const suffix = steps.length > 3
    ? (locale === 'en' ? ` (+${steps.length - 3} more)` : ` 等共 ${steps.length} 步`)
    : '';
  return {
    count: steps.length,
    detail: descriptions.length > 0 ? `${descriptions.join(locale === 'en' ? ', ' : '、')}${suffix}` : undefined,
  };
}

export class ConfirmationGate {
  private config: ToolConfirmationConfig;
  /** sessionId -> (toolNameOrPattern -> 批准时刻)。台账（N-PERM-GRANT-LEDGER）要显示日期。 */
  private sessionApprovals = new Map<string, Map<string, number>>();

  constructor(config?: Partial<ToolConfirmationConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * 判断是否需要确认
   */
  shouldConfirm(context: ConfirmationContext, sessionId: string): boolean {
    const { toolName } = context;

    // 获取该工具的策略
    const policy = this.config.overrides?.[toolName] || this.config.policy;

    switch (policy) {
      case 'always_approve':
        return false;

      case 'always_ask':
        return true;

      case 'session_approve': {
        const approved = this.sessionApprovals.get(sessionId);
        if (approved?.has(toolName)) {
          return false;
        }
        return true;
      }

      case 'ask_if_dangerous':
      default:
        return context.riskLevel === 'high';
    }
  }

  /**
   * 为工具调用构建预览信息
   */
  buildPreview(
    toolName: string,
    params: Record<string, unknown>,
    options: { workspaceRoot?: string; delegationTargetTitle?: string; sessionId?: string } = {},
  ): ConfirmationPreview | undefined {
    switch (toolName) {
      case 'edit_file':
      case 'Edit': {
        // 注册的 Edit 形状是 edits[]（multiEdit.schema.ts），归一后聚合取文；
        // legacy 平铺形状输出不变。
        const editText = aggregateEditArgsText(params);
        const oldStr = editText.oldText;
        const newStr = editText.newText;
        const filePath = (params.file_path || params.path) as string | undefined;

        const summary = `${toolUserLabel(toolName, getHostUiLocale())} ${filePath || '(unknown)'}`;
        if (oldStr && newStr) {
          const diff = Diff.createPatch(
            filePath || 'file',
            oldStr,
            newStr,
            'before',
            'after'
          );
          return {
            type: 'diff',
            before: oldStr.substring(0, 500),
            after: newStr.substring(0, 500),
            diff,
            summary,
          };
        }
        return {
          type: 'generic',
          summary,
        };
      }

      case 'write_file':
      case 'Write': {
        const filePath = (params.file_path || params.path) as string | undefined;
        const content = params.content as string | undefined;
        return {
          type: 'diff',
          after: content?.substring(0, 500),
          summary: `写入文件 ${filePath || '(unknown)'} (${content?.length || 0} 字符)`,
        };
      }

      case 'append_file':
      case 'Append': {
        const filePath = (params.file_path || params.path) as string | undefined;
        const content = params.content as string | undefined;
        return {
          type: 'diff',
          after: content?.substring(0, 500),
          summary: `追加文件 ${filePath || '(unknown)'} (${content?.length || 0} 字符)`,
        };
      }

      case 'bash':
      case 'Bash': {
        const command = params.command as string | undefined;
        return {
          type: 'command',
          summary: command?.substring(0, 200) || '(empty command)',
        };
      }

      case 'mail_draft':
      case 'mail_send': {
        const to = normalizeStringList(params.to).join(', ');
        const cc = normalizeStringList(params.cc).join(', ');
        const bcc = normalizeStringList(params.bcc).join(', ');
        const attachments = normalizeStringList(params.attachments).join(', ');
        const copy = getHostConnectorCopy(getHostUiLocale());
        const summary = [
          copy.approvals[toolName],
          normalizeString(params.subject) || copy.noSubject,
        ].join(copy.separator);
        const details = [summary];
        pushDetail(details, 'To', to);
        pushDetail(details, 'CC', cc);
        pushDetail(details, 'BCC', bcc);
        pushDetail(details, 'Attachments', attachments);
        return {
          type: 'generic',
          summary,
          diff: details.join('\n'),
        };
      }

      case 'calendar_create_event':
      case 'calendar_update_event':
      case 'calendar_delete_event': {
        const locale = getHostUiLocale();
        const summary = getHostConnectorCopy(locale).approvals[toolName];
        const fieldLabels = CALENDAR_PREVIEW_LABELS[locale];
        const details = [summary];
        pushDetail(details, fieldLabels.calendar, normalizeString(params.calendar));
        const title = normalizeString(params.title);
        pushDetail(details, fieldLabels.title, title);
        if (!title && toolName !== 'calendar_create_event') {
          pushDetail(details, fieldLabels.uid, normalizeString(params.event_uid));
        }
        pushDetail(details, fieldLabels.start, formatTimestamp(params.start_ms, locale));
        pushDetail(details, fieldLabels.end, formatTimestamp(params.end_ms, locale));
        pushDetail(details, fieldLabels.location, normalizeString(params.location));
        pushDetail(details, fieldLabels.notes, normalizeString(params.notes));
        return {
          type: 'generic',
          summary,
          diff: details.join('\n'),
        };
      }

      case 'reminders_create':
      case 'reminders_update':
      case 'reminders_delete': {
        const locale = getHostUiLocale();
        const summary = getHostConnectorCopy(locale).approvals[toolName];
        const details = [summary];
        pushDetail(details, 'List', normalizeString(params.list));
        if (toolName !== 'reminders_delete') pushDetail(details, 'Title', normalizeString(params.title));
        if (typeof params.completed === 'boolean') {
          pushDetail(details, 'Completed', params.completed ? 'true' : 'false');
        }
        if (toolName !== 'reminders_delete') pushDetail(details, 'Remind At', formatTimestamp(params.remind_at_ms, locale));
        return {
          type: 'generic',
          summary,
          diff: details.join('\n'),
        };
      }

      case 'delegate_session': {
        const toUserText = (text: string) =>
          redactCommandSecrets(relativizeWorkspacePaths(text, options.workspaceRoot)).slice(0, 200);
        const messages = getDelegateSessionPreviewMessages(getHostUiLocale());
        const title = toUserText(normalizeString(options.delegationTargetTitle));
        const target = title ? messages.target(title) : messages.fallbackTarget;
        let summary: string;
        switch (params.action) {
          case 'delegate_existing': summary = messages.delegateExisting(target); break;
          case 'create_new': summary = messages.createNew; break;
          case 'correct': summary = messages.correct(target); break;
          case 'stop': summary = messages.stop(target); break;
          case 'resume': summary = messages.resume(target); break;
          default: summary = messages.update(target);
        }
        const text = toUserText(normalizeString(params.text));
        return {
          type: 'generic', summary,
          ...(text ? { diff: messages.detail(text.replace(/\r?\n/g, '\n  ')) } : {}),
        };
      }

      case 'ProposeProjectMemory': {
        const content = redactCommandSecrets(
          relativizeWorkspacePaths(normalizeString(params.content), options.workspaceRoot),
        );
        return { type: 'generic', ...buildMemoryDraftPreview(params, content, getHostUiLocale()) };
      }

      case 'spawn_agent':
      case 'AgentSpawn': {
        const messages = getSpawnAgentPreviewMessages(getHostUiLocale());
        const toUserText = (text: string) =>
          redactCommandSecrets(relativizeWorkspacePaths(text, options.workspaceRoot)).slice(0, 200);
        const taskText = (task: unknown, field: string) => {
          const text = toUserText(normalizeString(task));
          if (text) return text;
          logger.warn('Spawn approval task not stated', { field });
          return messages.unspecifiedTask;
        };
        if (params.parallel === true && Array.isArray(params.agents) && params.agents.length > 0) {
          const blocks = params.agents.map((agent: { name?: unknown; task?: unknown; role?: unknown }, index) => {
            const task = taskText(agent.task, `params.agents[${index}].task`);
            const label = toUserText(resolveSubagentUserLabel({ name: agent.name, task: agent.task })) || task;
            return [label, messages.taskLine(task.replace(/\r?\n/g, '\n  ')), messages.permissionLine(describeSpawnPermission(agent.role, messages))].join('\n');
          });
          return {
            type: 'generic',
            summary: messages.parallelSummary(params.agents.length),
            diff: blocks.join('\n\n'),
          };
        }
        const task = taskText(params.task, 'params.task');
        const label = toUserText(resolveSubagentUserLabel(params)) || task;
        // 审批必须独立于名字披露真实任务与权限，且不打印内部角色 id。
        const details = [
          messages.taskLine(task.replace(/\r?\n/g, '\n  ')),
          messages.permissionLine(describeSpawnPermission(params.role, messages)),
        ];
        return {
          type: 'generic',
          summary: `派出子代理：${label}`,
          diff: details.join('\n'),
        };
      }

      // 自唤醒专卡（renderer describeApproval 的 self_wake）由入参直接说何时回来，不画通用逐参数预览：
      // summary 是工具名，通用渲染路径也会把它藏起来；wake_on 的 summary 换成查到的自动化名。
      case 'sleep_until':
      case 'wake_on_event':
        return { type: 'generic', summary: toolName };

      case 'wake_on':
        return { type: 'generic', summary: automationNameForApproval(params.job_id) ?? toolName };

      case 'library_add': {
        const rawTitle = typeof params.title === 'string' ? params.title : '';
        const rawPath = typeof params.file_path === 'string' ? params.file_path : '';
        const name = [rawTitle, rawPath]
          .map((value) => value.trim().split(/[\\/]/u).filter(Boolean).pop() ?? '')
          .find((value) => value.length > 0);
        // Summary repeats the tool id so the card hides it; the visible line is only the file name.
        return {
          type: 'generic',
          summary: toolName,
          ...(name ? { diff: name } : {}),
        };
      }

      case 'task_create':
      case 'task_update':
      case 'TaskManager': {
        const locale = getHostUiLocale();
        const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : '';
        const existing = taskId && options.sessionId ? getTask(options.sessionId, taskId) : undefined;
        const subject = normalizeString(params.subject) || existing?.subject || '';
        const statusLabel = formatTaskStatusLabel(params.status, locale);
        const description = normalizeString(params.description);
        const lines: string[] = [];
        if (subject) pushDetail(lines, locale === 'en' ? 'Task' : '任务事项', subject);
        if (statusLabel) pushDetail(lines, locale === 'en' ? 'Status' : '更新状态', statusLabel);
        if (description) pushDetail(lines, locale === 'en' ? 'Details' : '说明', description.slice(0, 120));
        const isCreate = toolName === 'task_create' || params.action === 'create';
        const summary = locale === 'en'
          ? (isCreate
            ? (subject ? `Create task "${subject}"` : 'Create task item')
            : (subject && statusLabel ? `Update task "${subject}" → ${statusLabel}` : subject ? `Update task "${subject}"` : 'Update task list'))
          : (isCreate
            ? (subject ? `创建任务「${subject}」` : '创建会话任务')
            : (subject && statusLabel ? `更新任务「${subject}」为「${statusLabel}」` : subject ? `更新任务「${subject}」` : '更新会话任务清单'));
        return {
          type: 'generic',
          summary,
          ...(lines.length > 0 ? { diff: lines.join('\n') } : {}),
        };
      }

      case 'validate_html_in_app': {
        const locale = getHostUiLocale();
        const rawHtmlPath = typeof params.htmlPath === 'string' ? params.htmlPath.trim() : '';
        const displayFile = rawHtmlPath
          ? relativizeWorkspacePaths(redactCommandSecrets(rawHtmlPath), options.workspaceRoot)
          : (locale === 'en' ? 'inline HTML' : '内联网页');
        const stepSummary = summarizeValidationSteps(params.steps, locale);
        const lines: string[] = [];
        pushDetail(lines, locale === 'en' ? 'Target file' : '验证文件', displayFile);
        pushDetail(
          lines,
          locale === 'en' ? 'Purpose' : '验证操作',
          locale === 'en'
            ? `Run ${stepSummary.count || 1} isolated in-app preview check(s) without accessing your browser tabs`
            : `在应用内隔离预览框执行 ${stepSummary.count || 1} 步页面交互检查（不访问你的浏览器标签页）`,
        );
        if (stepSummary.detail) {
          pushDetail(lines, locale === 'en' ? 'Steps' : '检查步骤', stepSummary.detail.slice(0, 140));
        }
        return {
          type: 'generic',
          summary: locale === 'en'
            ? `Validate ${displayFile} in isolated preview`
            : `在隔离预览中验证 ${displayFile}`,
          diff: lines.join('\n'),
        };
      }

      default: {
        const locale = getHostUiLocale();
        // 浏览器网页操作卡与目录连接器卡的渲染端按原始键名解析逐行预览，保持原格式。
        const browser = /^browser(?:$|[_.])/iu.test(toolName);
        const isCatalogConnector = catalogConnectorToolPhrase(toolName) !== undefined;
        const keepRawKeys = browser || isCatalogConnector;

        // 目录连接器（如 lark-mcp 的 im.v1.message.create）常把业务字段包在 data / params 子对象里：
        // 在过滤和 3 行预算前先解包 1 层（顶层优先），避免嵌套外发正文被丢弃或未知字段先占满预算。
        const redactAssociatedObjectEntries = (record: Record<string, unknown>): Array<[string, unknown]> => {
          const hasNamedSecret = namesSecret(record);
          return Object.entries(record).map(([k, v]) => [
            k,
            hasNamedSecret && k === 'value' && v !== undefined && v !== null && v !== ''
              ? '***REDACTED***'
              : v,
          ]);
        };
        const effectiveParams: Array<[string, unknown]> = [];
        if (isCatalogConnector) {
          const seenKeys = new Set<string>();
          const pushEntry = (k: string, v: unknown) => {
            if (seenKeys.has(k)) return;
            seenKeys.add(k);
            effectiveParams.push([k, v]);
          };
          for (const [k, v] of redactAssociatedObjectEntries(params)) {
            if ((k === 'data' || k === 'params') && v && typeof v === 'object' && !Array.isArray(v)) continue;
            pushEntry(k, v);
          }
          for (const wrapperKey of ['data', 'params'] as const) {
            const nested = params[wrapperKey];
            if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
              for (const [k, v] of redactAssociatedObjectEntries(nested as Record<string, unknown>)) {
                pushEntry(k, v);
              }
            }
          }
        } else {
          effectiveParams.push(...redactAssociatedObjectEntries(params));
        }

        const isCalendarCatalog = isCatalogConnector && /calendar/iu.test(toolName);
        const hasCatalogTitle = isCatalogConnector && effectiveParams.some(
          ([k, v]) => (k === 'title' || k === 'summary') && typeof v === 'string' && v.trim().length > 0,
        );

        const entries: Array<{ key: string; rank: number; line: string }> = [];
        for (const [key, rawValue] of effectiveParams) {
          if (browser ? typeof rawValue !== 'string' || key === 'tabId' : rawValue === undefined || isHostOnlyDetail(key)) continue;
          const lowerKey = key.toLowerCase();
          const isUid = isCalendarCatalog && (lowerKey === 'uid' || lowerKey === 'event_uid' || lowerKey === 'eventuid');
          if (isCatalogConnector) {
            if (isUid && hasCatalogTitle) continue;
            const hasCatalogLabel = isUid
              || catalogConnectorParamLabel(key, locale) !== undefined
              || findToolParamLabel(key, locale) !== undefined;
            if (!hasCatalogLabel) continue;
          }
          // 通用工具默认分支硬白名单：原始 canonical key 未登记的不进通用预览，严禁靠兜底「详情 / Details」洗白上卡。
          const registeredLabel = keepRawKeys ? key : findToolParamLabel(key, locale);
          if (!registeredLabel) continue;
          if (typeof rawValue !== 'string') {
            const text = describeParamValue(key, rawValue, locale, options.workspaceRoot);
            if (!text) continue;
            entries.push({
              key, rank: typeof rawValue === 'object' ? 2 : 3,
              line: `${registeredLabel}: ${text}`,
            });
            continue;
          }
          const literal = browser && isWebActionInput(key);
          const content = literal ? rawValue : rawValue.trim();
          if (!content || (!literal && !isUid && isHiddenParamEntry(key, content))) continue;
          const pathLike = isPathLikeParamKey(key);
          let value = redactCommandSecrets(content);
          if (pathLike) {
            const display = value === content ? classifyToolPath(content) : undefined;
            // 非上传/临时单路径保留已脱敏的权威完整路径，由渲染层按请求所属工作区简写并提供无失真点击展开。
            value = display ? humanizeToolPath(content, locale, display) : value;
          }
          // 路径参数不按 120 字符硬截断，保证渲染层简写后点击「查看完整路径」能核实完整文件名。
          const safeVal = isSensitiveLogKey(key) ? '***REDACTED***'
            : pathLike ? value.slice(0, 2048)
              : browser ? value.slice(0, PARAM_PREVIEW.TEXT_MAX_CHARS)
                : capParamText(value, PARAM_PREVIEW.TEXT_MAX_CHARS, locale);
          entries.push({
            key,
            rank: pathLike ? 0 : /^[{[]/.test(content) ? 2 : 1,
            line: `${registeredLabel}: ${safeVal.replace(/\r?\n/g, '\n  ')}`,
          });
        }
        const lines = entries
          .map((e, i) => ({ e, i }))
          .sort((a, b) => a.e.rank - b.e.rank || a.i - b.i)
          // Keep the usual three lines, plus any input, task or target displaced by browser metadata.
          .filter(({ e }, index) => index < PARAM_PREVIEW.MAX_LINES || (browser && Object.hasOwn(WEB_ACTION_FIELDS, e.key)))
          .map(x => x.e.line);
        if (!browser && entries.length > lines.length) {
          const copy = PARAM_PREVIEW_COPY[locale];
          lines.push(`${copy.moreLabel}: ${copy.moreItems(entries.length - lines.length)}`);
        }
        return {
          type: 'generic',
          summary: toolUserLabel(toolName, locale),
          ...(lines.length > 0 ? { diff: lines.join('\n') } : {}),
        };
      }
    }
  }

  /**
   * 评估工具调用的风险级别
   */
  assessRiskLevel(toolName: string, params: Record<string, unknown>): 'low' | 'medium' | 'high' {
    if (!DANGEROUS_TOOLS.has(toolName)) {
      return 'low';
    }

    if (isBashToolName(toolName)) {
      const command = (params.command as string) || '';
      const canonical = canonicalizeCommand(command);
      const filteredRedirectSource = stripNullDeviceRedirects(redirectSource(command, canonical.command));
      if (
        canonical.parsingFailed
        || hasRmRecursiveOrForce(canonical.command)
        || commandEffects(canonical.command, filteredRedirectSource).length > 0
      ) {
        return 'high';
      }
      return 'medium';
    }

    if (toolName === 'mail_send' || toolName === 'calendar_delete_event' || toolName === 'reminders_delete') {
      return 'high';
    }

    if (
      toolName === 'mail_draft' ||
      toolName === 'calendar_create_event' ||
      toolName === 'calendar_update_event' ||
      toolName === 'reminders_create' ||
      toolName === 'reminders_update'
    ) {
      return 'medium';
    }

    if (
      toolName === 'write_file' ||
      toolName === 'Write' ||
      toolName === 'append_file' ||
      toolName === 'Append'
    ) {
      return 'medium';
    }

    if (toolName === 'edit_file' || toolName === 'Edit') {
      return 'low';
    }

    return 'low';
  }

  /**
   * 记录用户批准。approvedAt 可注入（时间戳纪律：缺省才落 Date.now()）。
   */
  recordApproval(sessionId: string, toolName: string, approvedAt: number = Date.now()): void {
    let approvals = this.sessionApprovals.get(sessionId);
    if (!approvals) {
      approvals = new Map();
      this.sessionApprovals.set(sessionId, approvals);
    }
    approvals.set(toolName, approvedAt);
  }

  /** 台账消费（N-PERM-GRANT-LEDGER）：摊平列出所有会话内工具放行。 */
  listSessionApprovals(): Array<{ sessionId: string; tool: string; grantedAt: number }> {
    const items: Array<{ sessionId: string; tool: string; grantedAt: number }> = [];
    for (const [sessionId, tools] of this.sessionApprovals) {
      for (const [tool, grantedAt] of tools) {
        items.push({ sessionId, tool, grantedAt });
      }
    }
    return items;
  }

  /** 台账撤权（N-PERM-GRANT-LEDGER）：撤掉一条会话内放行，下一次同类操作重新询问。 */
  revokeSessionApproval(sessionId: string, tool: string): boolean {
    return this.sessionApprovals.get(sessionId)?.delete(tool) ?? false;
  }

  /**
   * 清除 session 的批准记录
   */
  clearSessionApprovals(sessionId: string): void {
    this.sessionApprovals.delete(sessionId);
  }

  /**
   * 更新配置
   */
  updateConfig(config: Partial<ToolConfirmationConfig>): void {
    Object.assign(this.config, config);
  }
}

// ----------------------------------------------------------------------------
// Singleton
// ----------------------------------------------------------------------------

let instance: ConfirmationGate | null = null;

export function getConfirmationGate(config?: Partial<ToolConfirmationConfig>): ConfirmationGate {
  if (!instance) {
    instance = new ConfirmationGate(config);
  }
  return instance;
}

export function resetConfirmationGate(): void {
  instance = null;
}
