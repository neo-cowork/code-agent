import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { runGoalEvidenceGate } from '../../../../src/host/agent/runtime/goalEvidenceGate';
import { GOAL_MODE } from '../../../../src/shared/constants/agent';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import type { Message, ToolCall, ToolResult } from '../../../../src/shared/contract';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { GoalModeController, buildGoalContract } from '../../../../src/host/agent/goalModeController';
import { buildGoalContractReview } from '../../../../src/renderer/components/features/chat/ChatInput/parseGoalCommand';

function softGoal(goal = 'Reply with a greeting in this chat') {
  return new GoalModeController(buildGoalContract({ goal, reviewCondition: 'The goal is satisfied' }));
}

function makeCtx(overrides: Record<string, unknown> = {}): RuntimeContext {
  return {
    workingDirectory: '/tmp/evidence-gate-test',
    messages: [],
    goalMode: softGoal(),
    goalEvidenceState: { bounces: 0 },
    artifact: ArtifactState.forTest(),
    ...overrides,
  } as unknown as RuntimeContext;
}

function makeCall(evidence?: Record<string, unknown>): ToolCall {
  return {
    id: 'c1',
    name: 'attempt_completion',
    arguments: { summary: 'done', ...(evidence ? { evidence } : {}) },
  } as ToolCall;
}

/** assistant 消息：携带模型发起的 toolCalls */
function assistantMsg(toolCalls: ToolCall[]): Message {
  return { id: 'm1', role: 'assistant', content: '', timestamp: 1, toolCalls } as Message;
}

/**
 * role:'tool' 消息：工具结果落进 ctx.messages 的真实形状（messageProcessor.ts 末尾
 * addAndPersistMessage，字段 toolResults: ToolResult[]，按 toolCallId 与 toolCalls 配对）。
 */
function resultsMsg(results: ToolResult[]): Message {
  return { id: 'm2', role: 'tool', content: JSON.stringify(results), timestamp: 2, toolResults: results } as Message;
}

function okResult(toolCallId: string): ToolResult {
  return { toolCallId, success: true, output: 'ok', duration: 10 };
}

/** 审批拒绝（toolExecutor.ts ask-denied 分支：metadata.failureCode = AgentFailureCode.PermissionDenied） */
function deniedResult(toolCallId: string): ToolResult {
  return {
    toolCallId,
    success: false,
    error: 'Permission denied by user: Bash',
    metadata: { failureCode: 'permission-denied' },
  };
}

/** bash 非零退出（bash.ts waitForCompletion：'Command exited with code N'） */
function failedResult(toolCallId: string): ToolResult {
  return { toolCallId, success: false, error: 'Command exited with code 1', metadata: { code: 'FS_ERROR' } };
}

/** headless 无审批 UI fail-closed（permission.ts code PERMISSION_DENIED_NO_APPROVAL_UI） */
function headlessDeniedResult(toolCallId: string): ToolResult {
  return { toolCallId, success: false, error: 'permission denied: no approval UI available', metadata: { code: 'PERMISSION_DENIED_NO_APPROVAL_UI' } };
}

/** 超时（前台 timeout kill → reject） */
function timeoutResult(toolCallId: string): ToolResult {
  return { toolCallId, success: false, error: 'Error: Command timed out after 30000ms', duration: 30000 };
}

/** run 取消（toolExecutionEngine.buildSuppressedCancelledResult 形状） */
function cancelledResult(toolCallId: string): ToolResult {
  return { toolCallId, success: false, error: 'cancelled', duration: 5, metadata: { cancelledByRun: true } };
}

describe('runGoalEvidenceGate（闸0 公开证据自证）', () => {
  it('纯软目标 + 零证据 → 打回并给出补证指引', () => {
    const ctx = makeCtx();
    const result = runGoalEvidenceGate(ctx, makeCall());

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('goal-evidence-gate-failed');
    expect(ctx.goalEvidenceState.bounces).toBe(1);
  });

  it.each([
    'Write the summary to summary.md', '把这周的会议纪要整理成 summary.md',
    'Put the summary in ./deliverables/final', 'Save the reply to ./12/25', 'Save the reply to 12/25.md',
    'Reply with “yes/no” and save the reply to “notes/final”', '请只回复「./notes/final」', 'Reply with “summary.md”',
    'Explain the U.S.A. in U.S.A.md', 'Save the U.S. notes, e.g. summary.md', 'Put it in ./U.S.A.', 'Put it in U.S.A./final',
    'Write the parser in a.c', 'Save the reply to “U.S.A.”', '把回复保存为「U.S.A.」', '把回复写入U.S.A.',
    'Save the answers to yes/no', '用「notes/final」保存回复', '从「notes/final」里读取要点并回复', 'Pick a title and save it in “notes/final”',
  ])('bounces without evidence when the goal names a file or path: %s', (request) => {
    const ctx = makeCtx({ goalMode: softGoal(request) });
    expect(runGoalEvidenceGate(ctx, makeCall(), 'Here is the summary.').verdict).toBe('bounce');
    expect(ctx.goalEvidenceState.bounces).toBe(1);
  });

  it.each([
    // A saved result or a command, without naming a file.
    '把会议纪要保存成 Word 文档', '帮我把会议纪要写成文档保存到桌面', 'Save the meeting notes as a document', '写一个待办网页',
    '运行 npm test 并告诉我结果', 'Run the unit tests and tell me the result', '用终端执行 git status，把结果告诉我',
    // The chat is only where the outcome gets reported.
    '在当前对话里运行 npm test 并告诉我结果', '在当前对话里告诉我 npm test 的运行结果', '修改登录页的按钮颜色，在当前对话里说明改了什么',
    '修复登录页的 bug 并告诉我原因', 'Refactor the login module and tell me what changed', '在对话里帮我把图片压缩到 1MB 以内',
    '在当前对话里解释 Node.js 是什么，然后写一份 Word 文档', '在当前对话里修改 index.js', '在当前对话里做一个网页',
    // A negated part does not cover the rest of the goal.
    '不需要保存文件，跑一下测试告诉我结果', '不要只回复，把它保存成文档', "Don't forget to save the notes as a document",
    // Nothing says that a chat reply is the result.
    '优化首页加载速度，把结果告诉我', 'Give me a Word document with the notes',
    // A file format, or what a command or an operation on files would show.
    '给我一份 PDF 版的简历', '给我一份 Word 版的会议纪要', '告诉我 git log 最近三条提交', '在对话里告诉我 git log 最近三条提交',
    '告诉我 npm test 有几个用例失败', '压缩这些图片，在当前对话里告诉我大小',
  ])('bounces without evidence when the goal asks for a saved result or a command: %s', (request) => {
    const ctx = makeCtx({ goalMode: softGoal(request) });
    expect(runGoalEvidenceGate(ctx, makeCall(), '已经完成。').verdict).toBe('bounce');
    expect(ctx.goalEvidenceState.bounces).toBe(1);
  });

  it.each([
    // What a command prints, whatever the command, and something to be stored.
    '在当前对话回复 ls 的输出', '告诉我 pwd 的结果', '在对话里告诉我 date 命令的输出', '告诉我 whoami 返回什么',
    'Tell me what uname -a prints', '写一份报告存起来，直接回复我路径',
    '告诉我 `ls` 的输出', 'Tell me the result of pwd', '在当前对话里写一段总结并存档', 'Write a report, store it, and reply here with the path',
    // Something to be put outside the chat, however that is said.
    '写一份周报放我电脑上，直接回复我', '写一份周报，写完收好，直接回复我', '直接回复我一首诗，并放到我的文件夹',
    'Write a weekly report and put it on my computer, just reply to me',
    '写一份周报做成附件，直接回复我', '写一份周报，方便我随时打开，直接回复我',
    // A version to download, print or save is a file as well.
    '写一份请假条，给我一个可以下载的版本，直接回复我', '写一份简历，给我一份打印稿，直接回复我', '给我一份能保存的简历，直接回复我',
    '写一份需要保存到桌面的会议通知，直接回复我', 'Give me a printable resume, reply here',
    'What does main.py do in this repo?', '在对话里翻译这条命令的输出：git status',
    // An actual file, or another request next to a question about one.
    '在对话里告诉我 package.json 里写了什么', '在对话里解释我项目里的 package.json 是什么', '在对话里解释 package.json 是什么，写进 notes.md',
    '在对话里解释 package.json 是什么，再帮我建一个', 'Explain in chat what package.json is and then create one',
    '在对话里解释 package.json 是什么，顺手初始化一个',
    '在对话里解释 package.json 是什么，格式化一下',
    '在对话里解释 package.json 是什么，写个同样的',
    'Explain in chat what a .gitignore file is for, and set one up for me',
    'What is package.json for? Reply here, and add a lint script',
    '在对话里比较 before.json 和 after.json 的区别',
    '写一段桌面上那份报告的简介，直接回复我',
    '翻译成英文：「早上好」，然后把译文保存到桌面',
  ])('bounces an invented result that nothing was run or saved for: %s', (request) => {
    const goalMode = softGoal(request);
    goalMode.recordVisibleReply('已完成。');
    const ctx = makeCtx({ goalMode });
    expect(runGoalEvidenceGate(ctx, makeCall()).verdict).toBe('bounce');
    expect(ctx.goalEvidenceState.bounces).toBe(1);
  });

  it.each([
    '在对话里解释 package.json 是什么', '在对话里解释 .env 文件的作用', 'package.json 和 package-lock.json 有什么区别？',
    'Explain in chat what package.json is', 'What does .gitignore do? Reply here.',
    '在对话里解释 package.json 是什么，控制在两句话以内', '在对话里解释 .babelrc 是什么，说得简单一点', 'Explain in chat what a Procfile and a .env file are',
    'Explain in chat what a haiku is, in under 50 words',
  ])('lets the reply settle a question about a kind of file: %s', (request) => {
    const ctx = makeCtx({ goalMode: softGoal(request) });
    expect(runGoalEvidenceGate(ctx, makeCall(), '它是一种配置文件。')).toMatchObject({ verdict: 'pass', visibleReply: ['它是一种配置文件。'] });
    expect(ctx.goalEvidenceState.bounces).toBe(0);
  });

  // The same reply and the same empty claim: only the second request makes the difference.
  it.each([
    ['在当前对话里写一份 Microsoft Word，直接回复我', '在对话里介绍 Microsoft Word'],
    ['Make me a Word of these notes, reply here', 'Reply here with the word hello'],
    ['在对话里解释 package.json 是什么帮我初始化一个', '在对话里解释 package.json 是什么'],
    ['在对话里解释 package.json 是什么也帮我初始化一个', '在对话里解释 package.json 是什么、有什么用'],
    ['Explain in chat what a .gitignore file is for or write one for me', 'Explain in chat what a .gitignore file is for'],
    ['翻译成英文：早上好，然后帮我发给老板', '翻译成英文：早上好'],
    ['Translate into French: good morning, then email it to my boss', 'Translate into French: good morning'],
    ['不用问我直接删除旧日志，直接回复我结果', '不要废话，直接告诉我答案：地球有多大'],
    ['在对话里解释 Node.js 是什么、帮我建一个项目', '在对话里解释 Node.js 是什么'],
    ['在对话里帮我创建一个项目', '在对话里帮我起一个名字'],
    ['在当前对话里帮我初始化一个项目', '在对话里帮我想三个点子'],
    ['在当前对话里帮我切换到 dev 分支', '在对话里推荐三本书，再说说为什么推荐'],
    ['在对话里帮我格式化代码', '在这里给我三个团建点子，不要文件'],
    ['Initialize a project for me in this chat', 'give me three team-building ideas here, no files'],
    ['在对话里帮我初始化「demo」', '在对话里帮我区分“的地得”'],
    ['在对话里帮我搭个「demo」', '在对话里帮我分析远程办公的利弊，不需要文件'],
    ['Initialize “demo” in this chat', 'Plan my weekend in this chat, no files needed'],
    ['在当前对话里帮我装一下依赖', '在当前对话里帮我规划周末，无需创建文件或运行终端'],
    ['Lint the code in this chat', '在对话里教我三句日语，不要创建文件'],
    ['Squash my last two commits in this chat', '在对话里帮我规划三天的成都旅行，不需要文件'],
  ])('bounces “%s” and lets the reply settle “%s”', (withWork, replyOnly) => {
    const judge = (goal: string) => {
      const goalMode = new GoalModeController(buildGoalContract({ goal, reviewCondition: buildGoalContractReview({ goal }) }));
      goalMode.recordVisibleReply('已完成。');
      const ctx = makeCtx({ goalMode });
      return [runGoalEvidenceGate(ctx, makeCall({ deliverables: [], commands: [] })).verdict, ctx.goalEvidenceState.bounces];
    };
    expect(judge(withWork)).toEqual(['bounce', 1]);
    expect(judge(replyOnly)).toEqual(['pass', 0]);
  });

  it('still wants the command claimed when the goal asks for its result', () => {
    const goalMode = softGoal('运行 ls，把结果告诉我');
    goalMode.recordToolAttempts([{ name: 'Bash', arguments: { command: 'ls' } }]);
    expect(runGoalEvidenceGate(makeCtx({ goalMode }), makeCall(), '里面有两个文件。').verdict).toBe('bounce');
  });

  it('bounces an endless clause instead of analysing it', () => {
    const goal = `在当前对话里解释${'在对话里用在把从给'.repeat(3000)}`;
    const startedAt = performance.now();
    expect(runGoalEvidenceGate(makeCtx({ goalMode: softGoal(goal) }), makeCall(), '好的').verdict).toBe('bounce');
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });

  it.each([
    ['WebFetch', { url: 'https://example.com', action: 'request', method: 'POST', body: '{}' }, 'bounce'],
    ['WebFetch', { url: 'https://example.com', action: 'request', method: 'delete' }, 'bounce'],
    ['WebSearch', { query: 'node', save_to: 'notes' }, 'bounce'],
    ['WebFetch', { url: 'https://example.com', action: 'request' }, 'pass'],
    ['WebFetch', { url: 'https://example.com', action: 'request', method: 'get' }, 'pass'],
    ['WebFetch', { url: 'https://example.com' }, 'pass'],
    ['WebSearch', { query: 'node' }, 'pass'],
    ['AskUserQuestion', { questions: [] }, 'pass'],
    ['Bash', { command: 'ls -la' }, 'pass'],
    ['Bash', { command: 'ls && cat package.json' }, 'pass'],
    ['Bash', { command: 'npm init -y' }, 'bounce'],
    ['Bash', { command: 'ls > files.txt' }, 'bounce'],
    ['Bash', { command: 'ls && npm test' }, 'bounce'],
    ['Bash', { command: 'curl https://example.com' }, 'pass'],
    ['Bash', { command: 'curl -X POST -d a=1 https://example.com' }, 'bounce'],
  ])('judges a %s attempt by its arguments: %j -> %s', (name, args, verdict) => {
    const goal = softGoal();
    goal.recordToolAttempts([{ name, arguments: args }]);
    goal.recordVisibleReply('Hello');
    expect(runGoalEvidenceGate(makeCtx({ goalMode: goal }), makeCall()).verdict).toBe(verdict);
  });

  const judgeAfter = (command: string) => {
    const goal = softGoal();
    goal.recordToolAttempts([{ name: 'Bash', arguments: { command } }]);
    goal.recordVisibleReply('Hello');
    return runGoalEvidenceGate(makeCtx({ goalMode: goal }), makeCall()).verdict;
  };

  it.each([
    'npm version patch', 'npm pack', 'git tag v1', 'git config user.name x', 'git diff --output=out.txt', 'sort -o out.txt in.txt', 'uniq in.txt out.txt',
    'find . -fprint0 out.txt', "sed -n 'w out.txt' in.txt", 'docker network rm n', 'curl --stderr out.txt https://example.com', 'ls && git tag v1',
    'git diff --output="review notes.patch"', "git log '--output=a b.txt'",
  ])('counts a command as an action when it needs no approval but leaves something behind: %s', (command) => expect(judgeAfter(command)).toBe('bounce'));

  it.each(["find . -name '*.ts'", 'git status --short', 'git log --oneline -5', 'cat package.json | head -5'])(
    'keeps the reply after only looking around: %s', (command) => expect(judgeAfter(command)).toBe('pass'));

  it.each(['Write', 'Bash', 'delegate_task', 'Browser', 'Computer', 'unknown_tool'])('remembers a refused %s attempt across steering, compaction and restart', (name) => {
    const goal = softGoal();
    const refused = { id: 'refused', name, arguments: {} };
    goal.recordToolAttempts([refused]);
    goal.recordVisibleReply('Hello');
    const messages: Message[] = [assistantMsg([refused]), resultsMsg([deniedResult(refused.id)]),
      { role: 'user', content: 'Continue', id: 'u', timestamp: 3 }];
    const live = makeCtx({ goalMode: goal, messages });
    expect(runGoalEvidenceGate(live, makeCall(), 'Hello').verdict).toBe('bounce');
    const recovered = GoalModeController.fromRecoverySnapshot(JSON.parse(JSON.stringify(goal.snapshot(0))));
    const compacted = makeCtx({ goalMode: recovered, messages: [messages[2]] });
    expect(runGoalEvidenceGate(compacted, makeCall(), 'Hello').verdict).toBe('bounce');
  });

  it('keeps visible reply evidence after compaction and checkpoint recovery following a lookup', () => {
    const goal = softGoal();
    goal.recordToolAttempts([{ name: 'Read' }]);
    goal.recordVisibleReply('Hello from this goal');
    const goalMode = GoalModeController.fromRecoverySnapshot(JSON.parse(JSON.stringify(goal.snapshot(0))));
    const ctx = makeCtx({ goalMode });
    expect(runGoalEvidenceGate(ctx, makeCall())).toMatchObject({ verdict: 'pass', visibleReply: ['Hello from this goal'] });
    expect(ctx.goalEvidenceState.bounces).toBe(0);
  });

  it('fails closed for a legacy snapshot without reply evidence tracking', () => {
    const snapshot = softGoal().snapshot(0);
    delete snapshot.replyEvidence;
    const ctx = makeCtx({ goalMode: GoalModeController.fromRecoverySnapshot(snapshot) });
    expect(runGoalEvidenceGate(ctx, makeCall(), 'Hello').verdict).toBe('bounce');
  });

  it('有确定性 verifyCommand + 零证据 → 直接放行给闸1（不多烧打回轮次）', () => {
    const ctx = makeCtx({ goalMode: { getVerifyCommand: () => 'npm test' } });
    const result = runGoalEvidenceGate(ctx, makeCall());

    expect(result.verdict).toBe('pass');
    expect(result.reason).toContain('交由后续自动检查核对');
    expect(ctx.goalEvidenceState.bounces).toBe(0);
  });

  it('自报产物真实存在 → pass 并产出 file EvidenceRef', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-'));
    const filePath = path.join(dir, 'report.html');
    await writeFile(filePath, '<html></html>', 'utf-8');
    const ctx = makeCtx({ workingDirectory: dir });

    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['report.html'] }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs).toHaveLength(1);
    expect(result.evidenceRefs[0]).toMatchObject({ kind: 'file', source: 'goal-evidence-gate' });
  });

  it('自报产物不存在 → 打回并点名缺失文件', () => {
    const ctx = makeCtx();
    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['ghost.html'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('ghost.html');
  });

  it('自报命令与会话内真实执行记录匹配 → pass', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'npx vitest run   tests/unit' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['npx vitest run tests/unit'] }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs[0]).toMatchObject({ kind: 'tool' });
  });

  it('自报命令在会话内找不到执行记录 → 打回', () => {
    const ctx = makeCtx({ messages: [] });
    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['cargo build --release'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('cargo build --release');
  });

  it('事先声明的产物（declaredDeliverables）缺失 → 即使自报证据齐也打回', () => {
    const ctx = makeCtx({
      artifact: ArtifactState.forTest({
        declaredDeliverables: { finalArtifacts: ['promised.html'], declaredAtMs: 1 },
      }),
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'echo ok' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['echo ok'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('promised.html');
    expect(result.feedback).toContain('事先声明的产物');
  });

  it('工作区卫生：声明外散落写入只出警告不打回', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-hygiene-'));
    const filePath = path.join(dir, 'app.html');
    await writeFile(filePath, '<html></html>', 'utf-8');
    const ctx = makeCtx({
      workingDirectory: dir,
      artifact: ArtifactState.forTest({
        declaredDeliverables: { finalArtifacts: ['app.html'], declaredAtMs: 1 },
      }),
      messages: [
        assistantMsg([
          { id: 't1', name: 'Write', arguments: { file_path: 'app.html', content: 'x' } },
          { id: 't2', name: 'Write', arguments: { file_path: 'stray-notes.md', content: 'x' } },
        ]),
        resultsMsg([okResult('t1'), okResult('t2')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['app.html'] }));

    expect(result.verdict).toBe('pass');
    expect(result.reason).toContain('约定范围外的额外文件');
    expect(result.reason).toContain('stray-notes.md');
  });

  it('为每个发生变更的 Source repo 记录独立 HEAD 证据', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-multi-repo-'));
    const roots = [path.join(dir, 'primary'), path.join(dir, 'additional')];
    for (const root of roots) {
      await mkdir(root, { recursive: true });
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Agent Neo Test'], { cwd: root });
      execFileSync('git', ['config', 'user.email', 'neo@example.invalid'], { cwd: root });
      await writeFile(path.join(root, 'tracked.txt'), 'base\n', 'utf8');
      execFileSync('git', ['add', 'tracked.txt'], { cwd: root });
      execFileSync('git', ['commit', '-m', 'base'], { cwd: root, stdio: 'ignore' });
      await writeFile(path.join(root, 'tracked.txt'), 'changed\n', 'utf8');
    }
    const ctx = makeCtx({
      workingDirectory: roots[0],
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'npm test' } }]),
        resultsMsg([okResult('t1')]),
      ],
      workspaceScope: {
        projectId: 'project-1',
        primaryRoot: roots[0],
        roots: [
          { sourceId: 'primary', path: roots[0], role: 'primary', access: 'read_write' },
          { sourceId: 'additional', path: roots[1], role: 'additional', access: 'read_write' },
        ],
        version: 'scope-v1',
      },
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['npm test'] }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs.filter((evidence) => evidence.kind === 'diff').map((evidence) => evidence.ref))
      .toEqual(expect.arrayContaining([
        expect.stringContaining('source:primary'),
        expect.stringContaining('source:additional'),
      ]));
  });

  it('打回预算用尽 → exhausted_release 放行进闸1/闸2', () => {
    const ctx = makeCtx({ goalEvidenceState: { bounces: GOAL_MODE.EVIDENCE_GATE_MAX_BOUNCES } });
    const result = runGoalEvidenceGate(ctx, makeCall());

    expect(result.verdict).toBe('exhausted_release');
    expect(result.reason).toContain('连续核对');
  });
});

describe('N-GOALEVIDENCE-DENIEDCALLS：被拒/失败的调用不算执行过', () => {
  it.each([
    ['审批拒绝（metadata.failureCode=permission-denied）', deniedResult],
    ['执行失败（Command exited with code 1）', failedResult],
    ['headless 无审批 UI fail-closed（PERMISSION_DENIED_NO_APPROVAL_UI）', headlessDeniedResult],
    ['超时（Command timed out）', timeoutResult],
    ['run 取消（error=cancelled）', cancelledResult],
  ])('Bash 调用%s → 声称执行过 ⇒ 打回', (_label, buildResult) => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'npm test' } }]),
        resultsMsg([buildResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['npm test'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('npm test');
    expect(result.evidenceRefs.some((ref) => ref.kind === 'tool')).toBe(false);
  });

  it('Bash 调用尚无结果（进行中/结果丢失）→ 声称执行过 ⇒ 打回', () => {
    const ctx = makeCtx({
      messages: [assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'npm test' } }])],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['npm test'] }));

    expect(result.verdict).toBe('bounce');
  });

  it('成功执行 git status，声称 `git status && rm -rf x` ⇒ 打回（短命令的执行记录证明不了更长的声称）', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'git status' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['git status && rm -rf x'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('git status && rm -rf x');
  });

  it('声称命令是已执行命令的前缀（npm test / 实际 npm test -- foo）且不含 shell 操作符 ⇒ 放行（简写兼容）', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'npm test -- foo' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['npm test'] }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs[0]).toMatchObject({ kind: 'tool' });
  });

  it('声称命令含管道等 shell 操作符时失去前缀兼容资格 ⇒ 打回', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'cat log.txt | grep error' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['cat log.txt | grep error; rm x'] }));

    expect(result.verdict).toBe('bounce');
  });

  it('同轮混合成功与被拒调用，只声称成功的那个 ⇒ 放行；只声称被拒的那个 ⇒ 打回', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([
          { id: 't1', name: 'Bash', arguments: { command: 'cargo check' } },
          { id: 't2', name: 'Bash', arguments: { command: 'npm test' } },
        ]),
        resultsMsg([okResult('t1'), deniedResult('t2')]),
      ],
    });

    const ok = runGoalEvidenceGate(makeCtx({ messages: ctx.messages }), makeCall({ commands: ['cargo check'] }));
    expect(ok.verdict).toBe('pass');

    const denied = runGoalEvidenceGate(makeCtx({ messages: ctx.messages }), makeCall({ commands: ['npm test'] }));
    expect(denied.verdict).toBe('bounce');
  });

  it('被拒绝的 Write 声称写过某文件（文件从未落盘）⇒ 打回', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-denied-write-'));
    const ctx = makeCtx({
      workingDirectory: dir,
      messages: [
        assistantMsg([{ id: 'w1', name: 'Write', arguments: { file_path: 'report.html', content: '<html></html>' } }]),
        resultsMsg([deniedResult('w1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['report.html'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('report.html');
  });

  it('被拒/失败的 Write 不进散落写入清单：stray 警告不出现（写入未发生）', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-denied-stray-'));
    await writeFile(path.join(dir, 'app.html'), '<html></html>', 'utf8');
    const ctx = makeCtx({
      workingDirectory: dir,
      artifact: ArtifactState.forTest({
        declaredDeliverables: { finalArtifacts: ['app.html'], declaredAtMs: 1 },
      }),
      messages: [
        assistantMsg([
          { id: 'w1', name: 'Write', arguments: { file_path: 'app.html', content: 'x' } },
          { id: 'w2', name: 'Write', arguments: { file_path: 'stray.md', content: 'x' } },
        ]),
        resultsMsg([okResult('w1'), deniedResult('w2')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['app.html'] }));

    expect(result.verdict).toBe('pass');
    expect(result.reason).not.toContain('约定范围外的额外文件');
  });

  it('成功执行的命令与写入原样放行（保护原有功能）', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'evidence-gate-ok-'));
    await writeFile(path.join(dir, 'report.html'), '<html></html>', 'utf8');
    const ctx = makeCtx({
      workingDirectory: dir,
      messages: [
        assistantMsg([
          { id: 't1', name: 'Bash', arguments: { command: 'npm test' } },
          { id: 'w1', name: 'Write', arguments: { file_path: 'report.html', content: '<html></html>' } },
        ]),
        resultsMsg([okResult('t1'), okResult('w1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ deliverables: ['report.html'], commands: ['npm test'] }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs.some((ref) => ref.kind === 'file')).toBe(true);
    expect(result.evidenceRefs.some((ref) => ref.kind === 'tool')).toBe(true);
  });
});

describe('N-FIX-GOAL-EVIDENCE-GATE-IGNORES-BROWSER-CALLS：Browser 族调用证据核验', () => {
  it('会话内有成功的 Browser / browser_action 调用（navigate/click/type，含尾斜杠归一化与无目标匹配）→ pass', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([
          { id: 'b1', name: 'Browser', arguments: { action: 'navigate', url: 'http://127.0.0.1:62157/' } },
          { id: 'b2', name: 'Browser', arguments: { action: 'click', selector: '#greet-button' } },
          { id: 'b3', name: 'browser_action', arguments: { action: 'type', selector: 'input[name="name"]', text: 'Neo Submit' } },
          { id: 'b4', name: 'Browser', arguments: { action: 'get_dom_snapshot', engine: 'managed' } },
        ]),
        resultsMsg([okResult('b1'), okResult('b2'), okResult('b3'), okResult('b4')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({
      commands: [
        'Browser navigate http://127.0.0.1:62157',
        'browser   click   #greet-button',
        'Browser type Neo Submit',
        'browser_action get_dom_snapshot',
        'Browser navigate',
      ],
    }));

    expect(result.verdict).toBe('pass');
    expect(result.evidenceRefs).toHaveLength(5);
    expect(result.evidenceRefs.every((ref) => ref.kind === 'tool')).toBe(true);
  });

  it('会话内无对应 Browser 调用（空记录、动作不符、目标不符或仅写工具名）→ bounce 且不放宽', () => {
    const withOneNavigate = makeCtx({
      messages: [
        assistantMsg([
          { id: 'b1', name: 'Browser', arguments: { action: 'navigate', url: 'http://127.0.0.1:62157/' } },
        ]),
        resultsMsg([okResult('b1')]),
      ],
    });

    expect(runGoalEvidenceGate(makeCtx(), makeCall({ commands: ['Browser navigate http://127.0.0.1:62157/'] })).verdict)
      .toBe('bounce');
    expect(runGoalEvidenceGate(makeCtx({ messages: withOneNavigate.messages }), makeCall({
      commands: ['Browser navigate http://127.0.0.1:62157/other'],
    })).verdict).toBe('bounce');
    expect(runGoalEvidenceGate(makeCtx({ messages: withOneNavigate.messages }), makeCall({
      commands: ['Browser click #missing'],
    })).verdict).toBe('bounce');
    expect(runGoalEvidenceGate(makeCtx({ messages: withOneNavigate.messages }), makeCall({
      commands: ['Browser'],
    })).verdict).toBe('bounce');
  });

  it.each([
    ['审批拒绝', deniedResult],
    ['执行失败', failedResult],
    ['无审批 UI 拒绝', headlessDeniedResult],
    ['超时', timeoutResult],
    ['取消', cancelledResult],
  ])('Browser 调用%s → 不计入有效证据，仍打回', (_label, buildResult) => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([
          { id: 'b1', name: 'Browser', arguments: { action: 'navigate', url: 'http://127.0.0.1:62157/' } },
        ]),
        resultsMsg([buildResult('b1')]),
      ],
    });

    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['Browser navigate http://127.0.0.1:62157/'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.evidenceRefs.some((ref) => ref.kind === 'tool')).toBe(false);
  });

  it('Browser 调用无配对结果 → 不计入有效证据，仍打回', () => {
    const ctx = makeCtx({
      messages: [
        assistantMsg([
          { id: 'b1', name: 'Browser', arguments: { action: 'navigate', url: 'http://127.0.0.1:62157/' } },
        ]),
      ],
    });

    expect(runGoalEvidenceGate(ctx, makeCall({ commands: ['Browser navigate http://127.0.0.1:62157/'] })).verdict)
      .toBe('bounce');
  });

  it('Browser 声明与 Bash 记录互不串配', () => {
    const bashOnlyCtx = makeCtx({
      messages: [
        assistantMsg([{ id: 't1', name: 'Bash', arguments: { command: 'Browser navigate http://127.0.0.1:62157/' } }]),
        resultsMsg([okResult('t1')]),
      ],
    });
    expect(runGoalEvidenceGate(bashOnlyCtx, makeCall({ commands: ['Browser navigate http://127.0.0.1:62157/'] })).verdict)
      .toBe('bounce');

    const browserOnlyCtx = makeCtx({
      messages: [
        assistantMsg([{ id: 'b1', name: 'Browser', arguments: { action: 'navigate', url: 'http://127.0.0.1:62157/' } }]),
        resultsMsg([okResult('b1')]),
      ],
    });
    expect(runGoalEvidenceGate(browserOnlyCtx, makeCall({ commands: ['navigate http://127.0.0.1:62157/'] })).verdict)
      .toBe('bounce');
  });

  it('打回 feedback（仅模型可见）说明浏览器步骤可作为证据，且不再要求无文件任务补写文件或跑命令', () => {
    const ctx = makeCtx();
    const result = runGoalEvidenceGate(ctx, makeCall({ commands: ['Browser navigate http://127.0.0.1:62157/'] }));

    expect(result.verdict).toBe('bounce');
    expect(result.reason).not.toContain('Browser navigate');
    expect(result.feedback).toContain('<goal-evidence-gate-failed>');
    expect(result.feedback).toContain('Browser navigate <url>');
    expect(result.feedback).not.toContain('先把产物做出来/把验证跑起来');
  });
});

describe('current-session recall evidence', () => {
  const call = assistantMsg([{ id: 'r', name: 'EpisodicRecall', arguments: { query: 'incident' } }]);
  const completion = makeCall({ commands: ['EpisodicRecall query=incident session_scope=current'] });

  it('accepts a successful lookup, without authorizing compound commands', () => {
    const ctx = makeCtx({ messages: [call, resultsMsg([okResult('r')])] });
    expect(runGoalEvidenceGate(ctx, completion).verdict).toBe('pass');
    expect(runGoalEvidenceGate(ctx, makeCall({ commands: ['EpisodicRecall && ls'] })).verdict).toBe('bounce');
  });

  it.each([
    { scenario: 'missing', messages: [] },
    { scenario: 'failed', messages: [call, resultsMsg([failedResult('r')])] },
    { scenario: 'unpaired', messages: [call, resultsMsg([okResult('other')])] },
  ])('bounces $scenario recall', ({ messages }) => {
    const result = runGoalEvidenceGate(makeCtx({ messages }), completion);
    expect(result.verdict).toBe('bounce');
    expect(result.feedback).toContain('EpisodicRecall');
  });
});
