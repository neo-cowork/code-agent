// 派后台任务时，判断用户有没有要求过「执行前先问我」，决定任务要不要逐步等批准。
// 前台模型一边派活一边标 confirm_before_run 靠不住：实测真要求漏标过半，没要求时又会自己加。
// 说法也列不完（「命令要我拍板」「我认可后执行」），所以交快模型专门读原话判断；它答不上来才用前台模型标的。
// 这不是安全边界：删除、外发、付款、读取凭据由权限规则决定，照常逐次问。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Message } from '../../shared/contract';
import { isRelayedInputMessage } from '../../shared/contract/message';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../shared/constants/tools';
import { APPROVAL_REQUEST_JUDGE } from '../../shared/constants/sessionCommandCenter';
import { getProjectConfigDir, getUserConfigDir } from '../config/configPaths';
import { discoverAgentFilesCached } from '../context/agentsDiscovery';
import { MAX_AGENT_FILES_TO_INJECT } from '../hooks/builtins/agentsHooks';
import { loadAllHooksConfig } from '../hooks/configParser';
import { hasHooksForEvent, mergeHooks } from '../hooks/merger';
import { loadMemoryIndexForSession } from '../lightMemory/indexLoader';
import { quickTask } from '../model/quickModel';
import { loadProjectSystemPrompt } from '../prompts/projectSystemPrompt';
import { isProjectConfigTrustedSync } from '../security/folderTrustService';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';
import { buildPackedManualPreferences, buildPackedSeedMemory, buildPackedUserDirectives } from '../utils/seedMemoryInjector';
import { buildApprovalRequestPrompt, parseApprovalAnswer } from './approvalRequestPrompt';

const logger = createLogger('UserApprovalRequest');

/** 任务的工作目录，和项目主目录（说明文件、提示词都在主目录里，会话可能开在项目的另一个文件夹）。 */
export interface ApprovalRequestDirs { working: string; project: string }

/** 用户写在对话以外、前台模型也看得到的长期要求。偏好、规则和人格文件读取失败就抛错，不当成没有；其余沿用前台的读取函数，它读不到的前台也看不到。本任务关了记忆就不读记忆类内容，单独排除的条目也不读。 */
async function loadStandingRequests(dirs: ApprovalRequestDirs, sessionId: string, query: string): Promise<{ standing: string[]; memoryHit: boolean }> {
  const session = await getSessionManager().getSession(sessionId);
  if (!session) throw new Error('session memory settings unavailable');
  const useMemory = session.memoryMode !== 'off';
  const scope = { projectPath: dirs.working, sessionId, excludeEntryIds: session.suppressedMemoryEntryIds, throwOnError: true };
  const [preferences, directives, instructions, memoryIndex] = await Promise.all([
    useMemory ? buildPackedManualPreferences(scope) : null, useMemory ? buildPackedUserDirectives(scope) : null,
    discoverAgentFilesCached(dirs.project, { maxDepth: 3, includeParents: true, maxFiles: MAX_AGENT_FILES_TO_INJECT }), useMemory ? loadMemoryIndexForSession(sessionId) : null,
  ]);
  // 按问题命中的记忆多是 Neo 自己记的，不当成用户的要求，只记下「有」。null 是读取失败或回落到最近记忆，也算有。
  const hits = useMemory ? await buildPackedSeedMemory({
    projectPath: dirs.working, sessionId, query,
    excludeEntryIds: [...(session.suppressedMemoryEntryIds ?? []), ...(preferences?.packed.items.map((item) => item.entryId) ?? [])],
  }) : undefined;
  const { custom, append, fullReplace } = loadProjectSystemPrompt(dirs.project);
  const personaPaths = [path.join(getUserConfigDir(), 'SOUL.md')];
  if (isProjectConfigTrustedSync(dirs.project, 'project-profile')) personaPaths.push(path.join(getProjectConfigDir(dirs.project), 'PROFILE.md'));
  const persona = await Promise.all(personaPaths.map((file) => readFile(file, 'utf-8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  })));
  return {
    standing: [
      ...[preferences, directives].flatMap((pack) => pack?.packed.items.map((item) => item.content) ?? []),
      ...instructions.files.map((file) => file.content),
      ...[memoryIndex, custom, append, fullReplace, ...persona].flatMap((text) => text || []),
    ],
    memoryHit: hits === null || Boolean(hits?.packed.items.length),
  };
}

/**
 * true = 要求过或拿不准，false = 没要求过，undefined = 判断不了（看不全、没配快模型、调用失败），由调用方沿用前台模型标的。
 * 前台模型看到的材料这里没有全给：用过工具（读过的文件等）、有命中的记忆、用户配了会附加文字的 hook 时，「没要求过」不可信，只采信「要求过」。
 */
export async function userWantsApproval(history: readonly Message[], task: string, dirs: ApprovalRequestDirs, sessionId: string, abortSignal: AbortSignal): Promise<boolean | undefined> {
  const visible = history.filter((message) => !message.isMeta && message.visibility !== 'rewound' && !isRelayedInputMessage(message) && (message.role === 'user' || (message.role === 'assistant' && message.content.trim())));
  // 看不全就不判：没有用户原话、对话压缩过、带附件、回答过提问卡（答案不在消息正文里）。
  if (!visible.some((message) => message.role === 'user')
    || history.some((message) => message.compaction || message.attachments?.length
      || message.toolCalls?.some((call) => ASK_USER_QUESTION_TOOL_NAMES.some((name) => name === call.name)))) return undefined;
  const query = visible.findLast((message) => message.role === 'user')?.content ?? '';
  const { standing, memoryHit } = await loadStandingRequests(dirs, sessionId, query);
  const hooks = mergeHooks(await loadAllHooksConfig(dirs.project));
  const hookText = hasHooksForEvent(hooks, 'UserPromptSubmit') || hasHooksForEvent(hooks, 'SessionStart');
  const sawEverything = !memoryHit && !hookText && !history.some((message) => message.toolCalls?.some((call) => call.name !== 'delegate_task'));
  const prompt = buildApprovalRequestPrompt(visible, standing, task);
  if (prompt.length > APPROVAL_REQUEST_JUDGE.MAX_PROMPT_CHARS) return undefined;
  const answer = await quickTask(prompt, APPROVAL_REQUEST_JUDGE.MAX_TOKENS,
    AbortSignal.any([abortSignal, AbortSignal.timeout(APPROVAL_REQUEST_JUDGE.TIMEOUT_MS)]));
  const wanted = answer.success ? parseApprovalAnswer(answer.content) : undefined;
  if (wanted === undefined) logger.warn('approval request judge gave no answer; using the foreground model flag', { sessionId, reason: answer.failureReason });
  return wanted === false && !sawEverything ? undefined : wanted;
}
