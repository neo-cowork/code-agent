import * as os from 'os';
import { HostReasonCode } from '../../shared/contract/permission';
import { AgentFailureCode } from '../../shared/contract';
import type { CronPermissionDeniedMarker } from '../../shared/contract/sessionAutomation';
import { readCronDigestReason, type CronRunDigest } from '../../shared/cronRunDigest';
import { memoryWriteSchema } from '../tools/modules/lightMemory/memoryWrite.schema';
import { toolSearchSchema } from '../tools/modules/search/toolSearch.schema';
import { bashSchema } from '../tools/modules/shell/bash.schema';
import { compileReadOnlyProbePlan } from '../security/readOnlyProbePlan';
import { redactCommandSecrets } from '../security/secretRedaction';
import { buildStepSummary, isDeclinedMemoryConfirmation, isReadOnlyCronSuccess, reasonFromHostReasonCode } from './cronPermissionDenied';
import type { CronRunArtifactContext } from './cronRunArtifacts';

export function firstCronReasonSentence(reason: string): string {
  const boundary = /[。！？]|[.!?](?=\s|$)|\r?\n/.exec(reason);
  return boundary ? reason.slice(0, boundary.index + (boundary[0].endsWith('\n') ? 0 : 1)).trim() : reason;
}

// The digest is prose in the task language. Skip the side step and bare
// acknowledgements before choosing copy for the completed read.
const MEMORY_STEP = /\b(?:memor(?:y|ies)|sav(?:e|ed|ing)|writ(?:e|ten|ing)|stor(?:e|ed|ing))\b|记忆|备忘|保存|存入|存成|存为|写入|写进|记下|记住/i;
const REFUSAL = /\b(?:declin\w*|deni\w*|denied|refus\w*|reject\w*|not|no|cannot|can['’]t|couldn['’]t|didn['’]t|wasn['’]t|weren['’]t|without|approv\w*|permission|skipp\w*)\b|拒绝|不同意|不批准|未|没|无法|不能|未获|批准|授权|跳过/i;
const READ_ACKNOWLEDGEMENT = /^(?:i\s+(?:did\s+)?(?:successfully\s+)?(?:read|opened|checked|reviewed)\b|(?:the\s+)?(?:file|bill|document|report)\s+(?:was|has been)\s+(?:read|opened|checked|reviewed)\b|(?:我)?(?:已经?|成功)?(?:读取|读了|查看|打开|检查|核对))/i;
const READ_CONCLUSION = /[:：]|\b(?:found|shows?|contains?|reveals?)\b|发现|查到|显示|包含/i;
const RUN_STATUS_ONLY = /^(?:(?:this|the) (?:run|task) (?:was |is )?(?:complete|incomplete|not complete|did not finish)|(?:本次|此次)(?:任务|运行)(?:未完成|没有完成|已完成))[.!。]?$/i;
const NO_FINDING = /^(?:you (?:declined|refused|said no)\b|(?:approval|permission) (?:was |is )?(?:denied|refused|not granted)\b|你(?:拒绝了|没有同意|没有批准)|i (?:could not|couldn['’]t|was unable to|cannot|can['’]t)|no (?:changes|files) (?:were|have been)|nothing (?:was|has been) (?:saved|written|changed)|(?:please |you can |to continue[, ]+)(?:approve|retry|run|allow)|(?:因此|所以)?(?:本次|这次)?(?:无法完成|没能完成|请批准|可以重试|可重新运行|没有(?:创建|修改|写入)|未(?:创建|修改|写入)))/i;
const CLAUSE_END = /(?<=[。！？；;])|(?<=[.!?])(?=\s|$)|\r?\n/;
const CONTRAST = /,?\s*\b(?:but|however)\b[:,]?\s*|[，、]?\s*(?:但是|但|不过|然而)\s*/i;
// Keep both the lead-in and the breakdown narrow so item names and amounts survive.
const ENGLISH_ROW_TALLY = new RegExp(
  // Summary labels, review acknowledgements and file subjects may precede the count.
  /^(?:(?:(?:(?:bill|file) )?(?:review|check) complete|(?:review |check )?results?|summary):\s*)?/.source
  + /(?:(?:I|we)\s+(?:(?:checked|reviewed) (?:the )?(?:bill|file) and\s+)?)?/.source
  + /(?:(?:the )?(?:it|(?:csv |input )?file|csv|bill|report|spreadsheet|[\w.-]+\.[a-z0-9]+)\s*)?/.source
  + /(?:(?::|has|contains|found)\s*)?\d+\s+(?:rows?|lines?)(?:\s+in total)?/.source
  + /(?:[,:—–(\s]+(?:(?:including|and|with|plus)\s+)?(?:\d+|one)\s+(?:header|expense\s+records?|(?:(?:header|data)\s+)?(?:rows?|lines?|records?|entries|charges?)))*\)?[.!]?$/.source,
  'i',
);
const CHINESE_ROW_TALLY = new RegExp(
  /^(?:(?:结果摘要|摘要|(?:账单|文件)?已?(?:核对|检查|读取)(?:结果|已?完成|完毕))[:：]\s*)?/.source
  + /(?:已读完|已读取)?(?:(?:账单)?文件|(?:账单\s*)?[\w.\p{Script=Han}-]+\.[a-zA-Z0-9]+)?/u.source
  + /\s*(?:[，,:：]\s*)?(?:(?:共有?|有)\s*)?\d+\s*行/.source
  + '(?:'
  + /(?:[，,、+＋（(\s]+(?:(?:其中|实际|包含|含|和|及)\s*)?|(?:其中|实际|包含|含|和|及)\s*)/.source
  + /(?:表头|(?:(?:表头|数据)\s*)?\d+\s*(?:行(?:表头|数据)?|表头|笔(?:账单|支出|消费|交易|费用)?|条(?:消费|支出|账单|交易|数据)?记录|个(?:计费|消费|支出)?项目))/.source
  + ')*[）)]?[。！]?$',
  'u',
);

function isMemoryRefusal(clause: string): boolean {
  return MEMORY_STEP.test(clause) && REFUSAL.test(clause);
}

function findCompletedReadConclusion(reason: string): string | undefined {
  let rowTally: string | undefined;
  for (const sentence of reason.split(CLAUSE_END)) {
    const text = sentence.trim();
    const contrast = CONTRAST.exec(text);
    const candidate = contrast && (contrast.index === 0 || isMemoryRefusal(text.slice(0, contrast.index)))
      ? text.slice(contrast.index + contrast[0].length)
      : text;
    const finding = candidate.trim().replace(/[;；]$/, '').trimEnd();
    if (!finding || isMemoryRefusal(finding) || RUN_STATUS_ONLY.test(finding) || NO_FINDING.test(finding)
      || (READ_ACKNOWLEDGEMENT.test(finding) && !READ_CONCLUSION.test(finding))
      || redactCommandSecrets(finding) !== finding
      || /[`|<>]|&&|\*\*|^#|\bMemoryWrite\b|(?:^|\s)(?:~\/|\/(?!\s)|[a-z]:\\)/i.test(finding)) continue;
    // A tally of the input may introduce a separate finding, or be the entire result.
    if (ENGLISH_ROW_TALLY.test(finding) || CHINESE_ROW_TALLY.test(finding)) {
      rowTally ??= finding;
      continue;
    }
    return finding;
  }
  return rowTally;
}

// Post-run classification only. The shell probe deliberately does not execute awk.
// Match the entire approved pair of total/nonblank counts on the same plain filename.
const APPROVED_LINE_COUNTS = /^(?:cd "[\p{L}\p{N}_./ -]+" && )?wc -l ([\p{L}\p{N}_.][\p{L}\p{N}_.-]*) && echo "---" && awk 'NF>0' \1 \| wc -l$/u;

export function readCronMemoryOutcome(
  digest: CronRunDigest,
  messages: CronRunArtifactContext['messages'],
  permissionDenied: CronPermissionDeniedMarker | undefined,
): { memorySaved?: true; declinedMemorySave?: CronPermissionDeniedMarker; readFinding?: string } {
  const calls = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call]));
  let readSucceeded = false;
  let saveDeclinedAfterRead = false;
  let memorySaved = false;
  let otherSucceeded = false;
  let otherFailed = false;
  let producedOutput = false;
  // The run-level marker is absent once any approved step succeeded (an approved shell listing,
  // say), so count the denials here too. Automatic retry skips are not the user's decisions.
  // A send that timed out after saving its draft still counts, on purpose: that run keeps its verdict.
  const deniedSteps: CronPermissionDeniedMarker['steps'] = [];

  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      const isSave = call?.name === memoryWriteSchema.name && call.arguments.action === 'write';
      const declinedSave = isDeclinedMemoryConfirmation(call?.name, result.metadata);
      const hostReasonCode = (result.metadata?.hostReason as { code?: unknown } | undefined)?.code;
      if (result.success) {
        if (isSave && result.metadata?.action === 'write') memorySaved = true;
        else if (call?.name !== toolSearchSchema.name) otherSucceeded = true;
        if (call?.name === 'Read') readSucceeded = true;
        // What a step actually did, not what the summary lists: only reads and approved read-only
        // probes (an `ls` / `wc` listing) leave the declined save as the run's possible gap.
        const command = call?.name === bashSchema.name ? call.arguments.command : undefined;
        const readOnlyProbe = typeof command === 'string'
          && (compileReadOnlyProbePlan(command, { homeDir: os.homedir(), platform: process.platform }) !== null
            || (process.platform !== 'win32' && result.metadata?.executionStarted === true
              && result.metadata.userApproved === true && APPROVED_LINE_COUNTS.test(command)));
        if (!readOnlyProbe && !isReadOnlyCronSuccess(call?.name, result.metadata)) producedOutput = true;
      } else if (!declinedSave && result.metadata?.failureCode !== AgentFailureCode.PermissionDenied) {
        otherFailed = true;
      } else if (hostReasonCode !== HostReasonCode.PermissionSkippedAfterUserDenial) {
        const denialReason = declinedSave ? 'user' : reasonFromHostReasonCode(hostReasonCode);
        const tool = call?.name ?? '';
        deniedSteps.push({ tool, summary: buildStepSummary(tool, call?.arguments), reason: denialReason });
        if (readSucceeded && isSave && denialReason === 'user') saveDeclinedAfterRead = true;
      }
    }
  }
  if (!digest.notDone && memorySaved && !otherSucceeded && !permissionDenied) return { memorySaved: true };
  const declined = permissionDenied ?? { count: deniedSteps.length, steps: deniedSteps };
  // Only override the model's verdict when the declined save is the run's only gap: no other step
  // failed (an export that errored, say) and none produced anything (a written report).
  if (!saveDeclinedAfterRead || otherFailed || producedOutput
    || declined.count !== 1 || declined.steps[0]?.reason !== 'user') return {};

  const reason = readCronDigestReason(digest);
  const finding = reason && findCompletedReadConclusion(reason);
  if (!finding) return {};
  return { declinedMemorySave: declined, readFinding: finding };
}
