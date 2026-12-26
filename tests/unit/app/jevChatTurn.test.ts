import { describe, expect, it, vi } from 'vitest';
import { judgeChatTurn } from '../../../src/host/app/chatTurnIntent';
import { readTurnSignals } from '../../../src/host/model/jevTurnSignals';
import { CLOSING_QUESTIONS, RESULT_QUESTIONS } from '../../../src/shared/constants/jevTurnQuestions';
import { resolveStoppedTaskOutcome } from '../../../src/host/services/commandCenter/sessionTaskStopConclusion';
import { getSessionCommandCenterTurnRulesForPrompt, withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';

describe('current user semantic hints', () => {
  it('shares a decision between prompt and allowlist without granting execution', async () => {
    const text = '每到发薪日替我整理开支';
    const call = vi.fn(async () => ({ create: { noul: .99 }, schedule: { noul: .96 }, refuse: { noul: .98 } }));
    const signals = await judgeChatTurn(text, [], call);
    const options = withSessionCommandCenterBrain({}, text, undefined, false, [], undefined, signals);
    expect(call).toHaveBeenCalledTimes(1);
    expect(options.allowedToolNames).toEqual(expect.arrayContaining(['schedule_task','list_scheduled_tasks']));
    expect(options.turnSystemContext?.join(' ')).toContain('<schedule_task_draft>');
  });

  it('never removes delegation tools solely on a model refusal', () => {
    const before = withSessionCommandCenterBrain({}, '请在这里回复');
    const after = withSessionCommandCenterBrain({}, '请在这里回复', undefined, false, [], undefined, { refuse: true });
    expect(after.allowedToolNames).toEqual(before.allowedToolNames);
    expect(after.turnSystemContext?.join(' ')).toContain('reply destination');
  });

  it('does not confuse reference text with instructions or continue a superseded turn', async () => {
    const text = '将“每天早晨”翻译成英文';
    const signals = await judgeChatTurn(text, [], async () => ({schedule:{noul:0},inventory:{noul:.03}}));
    expect(getSessionCommandCenterTurnRulesForPrompt(text, [], signals).join(' ')).not.toContain('<schedule_task_draft>');
    const call = vi.fn(async () => ({ create:{noul:.99}, schedule:{noul:.02}, mail:{noul:NaN}, skill:{noul:2}, calendar:{noul:.55} }));
    const history = [{role:'user' as const,content:'hidden',visibility:'rewound' as const}];
    expect(await judgeChatTurn('只回复收到', history, call)).toEqual({});
    expect(JSON.stringify(call.mock.calls)).not.toContain('hidden');
    expect(await judgeChatTurn('/schedule help', [], call)).toEqual({});
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('keeps uncertainty distinct from no, including aborted requests', async () => {
    const failed = async () => { throw Object.assign(new Error(), { code:'TYPESAFE_TIMEOUT' }); };
    expect(await readTurnSignals('caller', '到这儿吧', CLOSING_QUESTIONS, failed)).toEqual({});
    expect(await readTurnSignals('worker', 'no', RESULT_QUESTIONS, async () => ({unfinished:{noul:.01}}))).toEqual({unfinished:false});
  });

  it('never converts missing evidence to success or erases a delivered file', () => {
    const status = 'completed';
    expect(resolveStoppedTaskOutcome({ status, detail:'',reportedUnfinished:false }).status).toBe('failed');
    expect(resolveStoppedTaskOutcome({ status, detail:'Partial result',reportedUnfinished:true }).status).toBe('failed');
    expect(resolveStoppedTaskOutcome({ status, detail:'Partial result',reportedUnfinished:true,requestedFileDelivered:true }).status).toBe('completed');
  });
});

describe('scope of the current request', () => {
  it('keeps immediate research alongside a recurring update', () => {
    const options = withSessionCommandCenterBrain({}, '帮我调研 X 竞品写份报告，以后每周一 9 点自动更新', undefined, false, [], undefined, {schedule:true,create:true});
    expect(options.allowedToolNames).toContain('delegate_task');
    expect(options.allowedToolNames).toContain('schedule_task');
  });
});

it('separates creative production from preview without treating every file reference as a request', () => {
  const preview = withSessionCommandCenterBrain({}, '请预览 PPT 的第一页', undefined, false, [], undefined, { slides:false });
  expect(preview.turnSystemContext?.join(' ')).toContain('requested checkpoint');
  expect(preview.turnSystemContext?.join(' ')).not.toContain('For creative or file deliverable requests');
  const create = withSessionCommandCenterBrain({}, '帮我做份路演材料', undefined, false, [], undefined, {slides:true});
  expect(create.turnSystemContext?.join(' ')).toContain('For creative or file deliverable requests');
  const sheet = withSessionCommandCenterBrain({}, '查一下工作簿哪个数算错了', undefined, false, [], undefined, {workbook:true});
  expect(sheet.allowedToolNames).toContain('ExcelAutomate');
});

it('uses one preload decision per goal turn and discards a late answer after steering', async () => {
  const { goalToolHints } = await import('../../../src/host/agent/runtime/contextAssembly/goalToolHints');
  const control = { steerEpoch: 0 };
  const runtime = {
    goalMode:{}, runId:'one', messages:[{role:'user', content:'取昨天例会讨论记录'}],
    turn:{ currentTurnId:'first' }, control,
  } as unknown as Parameters<typeof goalToolHints>[0];
  const call = vi.fn(async () => ({ meetings:{noul:.98} }));
  const first = goalToolHints(runtime, call);
  const repeat = goalToolHints(runtime, call);
  control.steerEpoch++;
  expect(await Promise.all([first,repeat])).toEqual([undefined,undefined]);
  expect(call).toHaveBeenCalledOnce();
  expect(await goalToolHints(runtime, call)).toEqual({meetings:true});
  Object.assign(runtime.turn,{currentTurnId:'another-iteration'});
  expect(await goalToolHints(runtime,call)).toEqual({meetings:true});
  expect(await goalToolHints({...runtime,unattendedTurn:true}, call)).toBeUndefined();
  expect(await goalToolHints({...runtime,auxiliaryRun:true}, call)).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(2);
});
