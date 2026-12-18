import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { getUserConfigDir } from '../config/configPaths';
import { parse } from 'shell-quote';
import { HostReasonCode, type Message, type ToolCall, type ToolResult } from '../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../shared/contract/artifactBlob';
import { isDeliverableArtifact } from '../../shared/contract/artifactRoleRegistry';
import { redactSecrets } from '../security/secretRedaction';
import { isBashToolName } from './toolNames';
import { getToolScreenshotDir } from './utils/toolScreenshotDir';

export function managedCapture(result: ToolResult, sessionId?: string) {
  const meta = result.metadata;
  if (!sessionId || meta?.tool !== 'screenshot' || meta.action !== 'capture' || typeof meta.path !== 'string'
    || dirname(meta.path) !== getToolScreenshotDir(sessionId) || !/^screenshot_\d+\.png$/.test(basename(meta.path))) return;
  const artifact = collectToolArtifactsFromMetadata(meta).find(item => item.path === meta.path
    && item.kind === 'image' && item.sourceTool === 'screenshot' && isDeliverableArtifact(item));
  if (!artifact?.artifactId || (!result.success && meta.analysisRequested !== true)) return;
  // Tool result redaction covers output and error, but leaves metadata untouched.
  const observation = result.success && meta.analyzed === true && typeof meta.analysis === 'string'
    ? redactSecrets(meta.analysis.trim()) : '';
  return { file: meta.path, artifact, observation, analysisRequested: meta.analysisRequested === true };
}

type Capture = NonNullable<ReturnType<typeof managedCapture>>;

// A refusal proves the copy didn't run. Re-check the original before claiming it is still available.
export function stillAvailable({ file, artifact }: Capture): boolean {
  try {
    const stat = lstatSync(file);
    const dataDir = getUserConfigDir();
    if (!stat.isFile() || !stat.size || stat.size !== artifact.sizeBytes
      || realpathSync(file) !== join(realpathSync(dataDir), relative(dataDir, file))) return false;
    return !artifact.sha256 || createHash('sha256').update(readFileSync(file)).digest('hex') === artifact.sha256;
  } catch {
    return false;
  }
}

export function declinedCaptureCopy(call: ToolCall, result: ToolResult, file: string, workspace?: string): boolean {
  const meta = result.metadata;
  if (!workspace || call.id !== result.toolCallId || !isBashToolName(call.name) || result.success
    || meta?.executionStarted !== false || meta.denialSource !== 'user'
    || (meta.hostReason as { code?: unknown })?.code !== HostReasonCode.PermissionDeniedByUser) return false;
  const command = call.arguments?.command;
  if (typeof command !== 'string' || /[$`\n]/.test(command)) return false;
  try {
    const args = parse(command);
    if (args[0] !== 'cp' && args[0] !== '/bin/cp') return false;
    if (args[1] === '--') args.splice(1, 1);
    if (args.length !== 3 || args[1] !== file || typeof args[2] !== 'string' || !args[2]) return false;
    const dest = resolve(workspace, args[2]);
    return dest === workspace || dest.startsWith(workspace + sep);
  } catch {
    return false;
  }
}

function deliveryGuidance(shot: Capture, declined: boolean): string {
  const fact = declined ? 'The workspace copy was declined. Do not retry. ' : '';
  if (declined && !stillAvailable(shot)) return fact + 'The original screenshot is no longer verified. Report it as unavailable.';
  return fact + `The screenshot is already saved in this session at ${shot.file}. Tell the user to open its sidebar preview. `
    + 'Keep internal paths private. This is delivery even outside the workspace. Only export if the original user requested it, subject to approval. A declined requested export remains unfinished. '
    + (shot.observation ? 'Use the recorded observation for the requested analysis.'
      : 'Capture alone does not establish screen contents. Report any requested analysis that did not run.');
}

// Attach to history once so both serialized content and later provider projections read the same facts.
export function withCaptureGuidance(results: ToolResult[], calls: ToolCall[], messages: readonly Message[], sessionId?: string, workspace?: string): ToolResult[] {
  return results.map(result => {
    if (result.metadata?.tool !== 'screenshot' && result.metadata?.denialSource !== 'user') return result;
    const call = calls.find(item => item.id === result.toolCallId);
    if (!call) return result;
    let shot = call.name === 'screenshot' ? managedCapture(result, sessionId) : undefined;
    const declined = !shot;
    if (declined && isBashToolName(call.name) && result.metadata?.denialSource === 'user') {
      for (let i = messages.length - 1; i >= 0 && messages[i].role !== 'user'; i--) {
        for (const previous of messages[i].toolResults ?? []) {
          const candidate = managedCapture(previous, sessionId);
          if (candidate && declinedCaptureCopy(call, result, candidate.file, workspace)) shot = candidate;
        }
        if (shot) break;
      }
    }
    if (!shot) return result;
    const guidance = deliveryGuidance(shot, declined);
    const modelGuidance = [guidance, result.metadata?.modelGuidance ?? (!result.output && result.error)].filter(Boolean).join('\n');
    return { ...result, metadata: { ...result.metadata, modelGuidance } };
  });
}
