import { HostReasonCode } from '../../shared/contract/permission';
import { AgentFailureCode } from '../../shared/contract';
import type { CronPermissionDeniedMarker } from '../../shared/contract/sessionAutomation';
import { readCronDigestReason, type CronRunDigest } from '../../shared/cronRunDigest';
import { memoryWriteSchema } from '../tools/modules/lightMemory/memoryWrite.schema';
import { toolSearchSchema } from '../tools/modules/search/toolSearch.schema';
import { redactCommandSecrets } from '../security/secretRedaction';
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

function isMemoryRefusal(clause: string): boolean {
  return MEMORY_STEP.test(clause) && REFUSAL.test(clause);
}

function findCompletedReadConclusion(reason: string): string | undefined {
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
    return finding;
  }
  return undefined;
}

export function readCronMemoryOutcome(
  digest: CronRunDigest,
  messages: CronRunArtifactContext['messages'],
  permissionDenied: CronPermissionDeniedMarker | undefined,
): { memorySaved?: true; declinedMemorySave?: CronPermissionDeniedMarker; readFinding?: string } {
  if (digest.notDone) return {};
  const calls = new Map(messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call]));
  let readSucceeded = false;
  let saveDeclinedAfterRead = false;
  let memorySaved = false;
  let otherSucceeded = false;

  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      const isSave = call?.name === memoryWriteSchema.name && call.arguments.action === 'write';
      if (result.success) {
        if (isSave && result.metadata?.action === 'write') memorySaved = true;
        else if (call?.name !== toolSearchSchema.name) otherSucceeded = true;
        if (call?.name === 'Read') readSucceeded = true;
      } else if (readSucceeded && isSave && result.metadata?.failureCode === AgentFailureCode.PermissionDenied
        && (result.metadata.hostReason as { code?: unknown } | undefined)?.code === HostReasonCode.PermissionDeniedByUser) {
        saveDeclinedAfterRead = true;
      }
    }
  }
  if (memorySaved && !otherSucceeded && !permissionDenied) return { memorySaved: true };
  if (!saveDeclinedAfterRead || permissionDenied?.count !== 1
    || permissionDenied.steps[0]?.reason !== 'user') return {};

  const reason = readCronDigestReason(digest);
  const finding = reason && findCompletedReadConclusion(reason);
  if (!finding) return {};
  return { declinedMemorySave: permissionDenied, readFinding: finding };
}
