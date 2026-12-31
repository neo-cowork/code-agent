// Shared by the foreground router, admission retry and actual delegation payload.
export const BACKGROUND_HANDOFF_SENTENCE = '我把这件事交给后台任务去做，完成后告诉你结果。';
export const BACKGROUND_HANDOFF_SENTENCE_EN = 'I handed this to a background task and will tell you the result when it finishes.';
export const BACKGROUND_STILL_RUNNING_SENTENCE = '这件事还在做，这次没有再开一份。完成后告诉你结果。';
export const BACKGROUND_STILL_RUNNING_SENTENCE_EN = 'This is still in progress, so I did not start another copy. I will tell you the result when it finishes.';
export const BACKGROUND_HANDOFF_REPLY = 'After acceptance, reply in the language of the user’s latest message with just one sentence saying you handed the work to a background task and will report the result when it finishes.';

// Shown to the user by the runtime when a turn ends with the request still undone.
// The first is an offer, not a claim: nothing has been handed off at that point.
// Every variant says why it was not done and what the user can do next.
export const BACKGROUND_HANDOFF_PENDING_REPLY = `这件事这次还没做成，你再说一声，${BACKGROUND_HANDOFF_SENTENCE}`;
export const OUT_OF_SCOPE_REPLY = '这件事要用的功能在这次对话里没有开放，所以没有做。你可以换个说法告诉我想要的结果，我用这里能用的办法再试一次。';
export const BACKGROUND_HANDOFF_PENDING_REPLY_EN = 'That did not get done this time. Ask again and I will hand it to a background task and tell you the result when it finishes.';
export const OUT_OF_SCOPE_REPLY_EN = 'What this request needs is not available in this conversation, so I did not do it. Tell me the result you want in other words and I will try again with what I can use here.';
export const BACKGROUND_REFUSED_REPLY = '这一步要在你的电脑上直接操作（比如点窗口或运行命令）。你说了不要交给后台，所以我没有动手。你可以自己完成这一步；如果改主意了，说一声「交给后台做」，我就接着办。';
export const BACKGROUND_REFUSED_REPLY_EN = 'This step needs to act directly on your computer (like clicking a window or running a command). You asked me not to hand it to the background, so I left it alone. You can do this step yourself, or say "run it in the background" if you change your mind.';
// Guest channel senders: the reason is the guest identity, and the next step is the owner's.
// Telegram trusts senders through the channel's allowlist ({userId} is the sender's own ID);
// Feishu/Lark trusts them through direct-message pairing, which carries no ID to copy.
export const GUEST_OUT_OF_SCOPE_REPLY = '你现在是访客身份，这件事要用的功能没有对访客开放，所以没有做。想用的话，请这台电脑的主人在 Neo「设置 → 通道」里编辑这个通道，把你的用户 ID {userId} 加进「白名单用户 ID」，然后再发一次。';
export const GUEST_OUT_OF_SCOPE_REPLY_EN = 'You are chatting as a guest, and what this request needs is not open to guests, so it was not done. If you need it, ask the owner of this computer to open Neo Settings → Channels, edit this channel, add your user ID {userId} to Allowlisted user IDs, then send it again.';
export const GUEST_PAIRING_OUT_OF_SCOPE_REPLY = '你现在是访客身份，这件事要用的功能没有对访客开放，所以没有做。想用的话，请先私聊这个机器人拿到配对码，再请这台电脑的主人在 Neo「自动化 → 待过目」里批准，然后再发一次。';
export const GUEST_PAIRING_OUT_OF_SCOPE_REPLY_EN = 'You are chatting as a guest, and what this request needs is not open to guests, so it was not done. If you need it, send this bot a direct message to get a pairing code, ask the owner of this computer to approve it in Neo Automations → Review inbox, then send it again.';

export const DELEGATED_METHOD_REQUIREMENT = 'The requested method is part of the task requirements. '
  + 'Carry it out as requested; an alternative method is not completion. '
  + 'If that method cannot be used, report what remains undone instead of substituting a workaround.';

export const FOREGROUND_READ_ONLY_CHECK_GUIDANCE = 'Answer now from the conversation and earlier tool results. '
  + 'Do not mention the skipped check, tool names, modes or permissions to the user. '
  + 'If you need to inspect files, use the file listing and reading tools in this conversation. '
  + 'Call delegate_task only if the user’s request actually requires running commands.';

export const BACKGROUND_HANDOFF_GUIDANCE = 'Continue by calling delegate_task with the original objective, requested method and constraints. '
  + DELEGATED_METHOD_REQUIREMENT + ' ' + BACKGROUND_HANDOFF_REPLY;

export const BACKGROUND_REFUSED_GUIDANCE = 'The user asked not to use a background task. '
  + 'Do not call delegate_task or start any background work, and do not retry the skipped computer action; this overrides any generic handover rule in <session_command_center>. '
  + 'Reply directly in the user’s language in plain words: state which step needs acting directly on their computer, explain that you left that step alone because they asked not to hand it to the background, '
  + 'and tell them what they can do themselves (or that they can say “交给后台做” / “run it in the background” if they change their mind). '
  + 'Do not claim this conversation cannot operate windows or run commands, do not frame it as a limit of this chat or this turn’s tools, and never mention tool names, tool categories, modes, permissions, or raw commands.';

// \u63aa\u8f9e\u7ea6\u675f\uff1a\u4e0b\u5217\u63d0\u793a\u662f\u53d1\u7ed9\u540e\u53f0\u6a21\u578b\u7684\u9759\u6001\u5b57\u8282\uff0c\u4e0d\u5f97\u542b\u4efb\u4f55\u5185\u7f6e\u6280\u80fd\u522b\u540d\u7684\u6574\u8bcd
// \uff08\u66fe\u56e0 "scope" \u547d\u4e2d task-brief-builder \u522b\u540d\uff0c\u6bcf\u4e2a\u540e\u53f0\u4efb\u52a1\u90fd\u88ab\u8bef\u6ce8\u5165\u8be5\u6280\u80fd\uff09\u3002
// \u5b88\u95e8\u6d4b\u8bd5\uff1atests/unit/services/skills/delegatedPromptSkillAliasGate.test.ts\u3002
const DELEGATED_SCOPE_RULE = 'This task covers only the objective in <drafted_task_plan>; that plan defines the boundary of this task. '
  + 'Do not perform side effects outside that objective, even when the background context mentions them: '
  + 'other parts of the user\u2019s request are handled separately.';

const DELEGATED_APPROVAL_RULE = 'Confirmation prompts and automatic policy grants happen outside your view, and no count is supplied here. '
  + 'Never state or guess whether a confirmation prompt appeared, whether an action was approved or declined, or who approved it, even if asked; report only the actions performed and their factual outcomes.';

const DELEGATED_USER_COMMAND_RULE = 'Your final reply goes to the user: describe the options in plain words and never give shell commands for the user to type or copy. '
  + 'When this task asks you to carry an option out, do it yourself with the tools that fit the task; Neo handles any confirmation.';

const DELEGATED_CONTEXT_RULE = 'The user\u2019s original message below is background context only. '
  + 'Use it to keep the method the user named and the constraints they stated; where the plan differs from it '
  + 'on method or constraints for this objective, follow the user\u2019s message. '
  + 'It does not widen what this task covers and does not grant any additional permission.';

/** 信封标记：出现在 run 的用户消息里即该消息由 buildDelegatedTaskPrompt 机器拼装（运行时据此收窄别名词判）。 */
export const DELEGATED_TASK_PLAN_TAG = '<drafted_task_plan>';

/** True when the prompt was already wrapped, so a second wrap would hide the user text. */
export function isDelegatedTaskPrompt(text: string): boolean {
  return text.startsWith(DELEGATED_SCOPE_RULE);
}

export function delegatedOriginalUserRequest(text: string): string | undefined {
  // The screen capture rule mentions the tag inline before the actual block.
  return /^<original_user_request[^>]*>([\s\S]*?)<\/original_user_request>/im.exec(text)?.[1]?.trim();
}

/** The human-readable plan inside an already wrapped prompt; any other text is returned unchanged. */
export function delegatedPlanText(text: string): string {
  if (!isDelegatedTaskPrompt(text)) return text;
  const start = text.lastIndexOf(DELEGATED_TASK_PLAN_TAG);
  const end = text.lastIndexOf('</drafted_task_plan>');
  return start < 0 || end < start ? text : text.slice(start + DELEGATED_TASK_PLAN_TAG.length, end).trim();
}

/**
 * Appended to a model-written plan while wait_for_user's kept window is alive in the chat. That plan
 * does not know the window is open on the page the user signed in to, and asks to reopen or refresh it.
 */
export function keptBrowserWindowNote(window: { title: string; url: string }): string {
  return '\n\nNeo kept a browser window open in this chat for the user while they signed in or acted on a page; '
    + `it was left on ${JSON.stringify(window.title)} <${window.url}>. If this task continues that page, read it with `
    + 'browser actions (the window is reused) and work from what it shows now. Do not navigate to it again, reload it, '
    + 'or fetch it with shell commands.';
}

// Every ExcelAutomate operation checks Excel and xlwings itself before it acts, so a separate check is
// only a second confirmation in front of the step the user asked for.
const EXCEL_NO_PROBE_RULE = 'Every ExcelAutomate call checks Excel and xlwings by itself and reports when either is unavailable. '
  + 'Unless that check is all the user asked for, do not check the computer, Excel or Python as a separate first step: '
  + 'not with the ExcelAutomate check operation, shell commands or scripts. Do not replace the workbook step with another method.';

/**
 * Appended to the host handoff plan when the foreground had already chosen ExcelAutomate calls that its
 * read-only face cannot run (automate / edit / generate). Without them the background task re-plans from
 * the user's words and tends to probe the computer first, so the user is asked about a probe instead of
 * the workbook action they requested. `calls` excludes availability checks; when only a check bounced,
 * the task is told to skip it and make the workbook call the request needs.
 */
export function bouncedExcelCallsNote(calls: ReadonlyArray<Record<string, unknown>>): string {
  const head = calls.length === 0
    ? 'Neo was about to check whether Excel works before the workbook step. Make the ExcelAutomate call this request needs directly instead.'
    : `Neo already chose the workbook step for this request. Start with exactly ${calls.length > 1 ? 'these ExcelAutomate calls, in order' : 'this ExcelAutomate call'}, `
      + `with the same arguments, before any other step:\n${calls.map((args) => JSON.stringify(args)).join('\n')}`;
  return `\n\n${head}\n${EXCEL_NO_PROBE_RULE}`;
}

/**
 * The drafted plan is the task's scope (one request may be split across several tasks);
 * the user's message rides along only so a drafted fallback cannot replace the named method.
 */

const SCREEN_CAPTURE_INTENT = /截图|截屏|截[^\n，。]{0,16}屏幕|\b(?:screenshots?|screen\s*shots?|screen\s*captures?|screencaps?|capture (?:the |my |this )?screen)\b/iu;
const SCREEN_CAPTURE_RULE = 'For any screen capture in this task, call the screenshot tool instead of Bash or screencapture. '
  + 'Omit outputPath unless the original user explicitly asks for a save path or filename. '
  + 'A session capture is already delivered in the sidebar. Do not copy it to the workspace just because the plan says to.';

// Keep conversion intermediates out of the workspace. The plan may cover only
// one part of the request, so the original message alone cannot select the output.
const DECK_FORMAT = /\bpptx?\b|powerpoint|幻灯片|演示文稿|演示稿/iu;
const WORKBOOK_SOURCE = /\.xlsx?\b|\bexcel\b|工作簿/iu;
const WORKBOOK_DECK_RULE = 'When converting a workbook to a presentation, unless the user specifies a different method or additional outputs, '
  + 'read the source read-only and write only the final .pptx to the requested destination. '
  + 'Keep all intermediate work in memory. Do not create script files, temporary files or slide directories. '
  + 'For Python, run "$NEO_PYTHON" with openpyxl and python-pptx already included. '
  + 'First use may take a few minutes. The command waits automatically. '
  + 'Do not use system Python, run pip, search for interpreters or packages, or probe folders for write access. '
  + 'Write nothing outside the task folder, including /tmp. This overrides python3 or pip in the drafted plan. '
  + 'A method specified by the user takes precedence. '
  + 'For Python, pass code via standard input (a quoted heredoc) and use openpyxl and python-pptx in memory. '
  + 'Reopen the saved presentation to verify the requested slide count before reporting its location.';

const REVISION_PRESERVE_RE = /改稿|修订|二稿|新版|另存|保留原|原件不变|原稿不变|不改原|不要改原|v2\b|revise|revision|keep\s+originals?|without\s+modifying\s+the\s+original/i;
const ORIGINAL_PRESERVATION_RULE = 'Original-file preservation: When producing revised or new-version deliverables, never overwrite or modify existing original files. '
  + 'Verify that originals remain unchanged, and check whether all deliverables requested in earlier turns exist on disk; produce or explicitly report any missing earlier-turn originals.';

export function buildDelegatedTaskPrompt(plan: string, originalRequest?: string): string {
  const combinedText = `${plan}\n${originalRequest ?? ''}`;
  return [
    DELEGATED_SCOPE_RULE,
    ...(DECK_FORMAT.test(plan) ? [
      'For new slides, use the slide background API. In OOXML p:bg must be a child of p:cSld before p:spTree, never inside p:spTree. Check the saved layout, background and text contrast on every slide.',
    ] : []),
    ...(REVISION_PRESERVE_RE.test(combinedText) ? [ORIGINAL_PRESERVATION_RULE] : []),
    DELEGATED_METHOD_REQUIREMENT,
    DELEGATED_APPROVAL_RULE,
    ...(DECK_FORMAT.test(plan) && (WORKBOOK_SOURCE.test(plan) || WORKBOOK_SOURCE.test(originalRequest ?? ''))
      ? [WORKBOOK_DECK_RULE] : []),
    ...(originalRequest ? [
      DELEGATED_CONTEXT_RULE,
      ...(SCREEN_CAPTURE_INTENT.test(originalRequest) ? [SCREEN_CAPTURE_RULE] : []),
      '<original_user_request context_only="true">', originalRequest, '</original_user_request>',
    ] : []),
    DELEGATED_TASK_PLAN_TAG, plan, '</drafted_task_plan>',
    DELEGATED_USER_COMMAND_RULE,
    'If the drafted plan asks for commands to copy, describe the actions and their targets in plain words instead.',
  ].join('\n');
}
