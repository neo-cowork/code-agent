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

  // The outcome protocol requires not_done when a required step was denied.
  // A completed read still needs a finding that can safely stand on its own.
  const reason = readCronDigestReason(digest);
  const finding = reason && firstCronReasonSentence(reason);
  if (!finding || redactCommandSecrets(finding) !== finding
    || /[`|<>]|&&|\*\*|^#|\bMemoryWrite\b|(?:^|\s)(?:~\/|\/(?!\s)|[a-z]:\\)/i.test(finding)) return {};
  return { declinedMemorySave: permissionDenied, readFinding: finding };
}
