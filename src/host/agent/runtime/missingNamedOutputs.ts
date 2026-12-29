import { basename } from 'node:path';
import type { Message } from '../../../shared/contract';
import { findMissingRequestedOutputsOnDisk, resolveRequestedOutputs, undeliveredOutputs, type FindMissingRequestedOutputsOptions } from './requestedOutputs';

/**
 * The files named in the request that are missing when a run ends.
 *
 * A name can still have the user's wording in front of it: 按区域出一份区域汇总.xlsx. A task in the background therefore
 * follows the same answer as the session status, or it would fail over a file that is there. That answer only takes
 * names away here. Names from the task's own list are exact, so they are left as they are.
 */
export function missingNamedOutputs(
  latestUser: Message | undefined,
  request: string,
  workingDirectory: string,
  producedPaths: readonly string[],
  options: FindMissingRequestedOutputsOptions,
): string[] {
  const missing = findMissingRequestedOutputsOnDisk(request, workingDirectory, producedPaths, options);
  const { turnStartedAt, hasProducingAction = false, requestedOutputs: contract } = options;
  if (missing.length === 0 || turnStartedAt === undefined || latestUser?.metadata?.relayedInput?.source !== 'delegated-task') return missing;
  if (resolveRequestedOutputs(request, contract).source === 'structured') return missing;
  const owed = undeliveredOutputs(request, workingDirectory, producedPaths, {
    turnStartedAt, contract, hasProducingAction, othersRunning: false, siblingPaths: [], otherRequestFiles: [],
  });
  return [...new Set(missing.flatMap((name) => (owed.includes(name) ? name : owed.find((file) => name.endsWith(basename(file))) ?? [])))];
}
