import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import type { RuntimeContext } from './runtime/runtimeContext';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('SpawnDisplayNamePolicy');
const HAN = /\p{Script=Han}/u;

export function spawnNamingRequestForTurn(ctx: RuntimeContext): string | undefined {
  // A drafted plan or a forwarded message is not the user's original wording.
  return ctx.spawnNamingUserPrompt ?? (ctx.auxiliaryRun || ctx.delegationOrigin ? undefined : ctx.turn.runUserPrompt);
}

/** Apply before the tool call is shown, approved, or dispatched. Role, task and execution args stay intact. */
export function resolveSpawnDisplayArgs(
  toolName: string,
  args: Record<string, unknown>,
  userPrompt?: string,
): Record<string, unknown> {
  if (!args || (toolName !== 'spawn_agent' && toolName !== 'AgentSpawn')) return args;
  const request = userPrompt ? extractUserRequest(userPrompt) : '';
  // Without positive evidence of an English request, the UI locale cannot tell us
  // whether these names came from the user. Preserve them rather than guessing.
  if (detectMessageLanguage(request) !== 'en') return args;

  const omitModelName = (entry: Record<string, unknown>) => {
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!HAN.test(name) || request.includes(name)) return entry;
    const copy = { ...entry };
    delete copy.name;
    // Fallback, not translation: all consumers use the same existing role-name path.
    return copy;
  };
  let normalized = omitModelName(args);
  const entries: unknown = args.agents;
  if (Array.isArray(entries)) {
    const agents = entries.map((entry: unknown) => (
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? omitModelName(entry as Record<string, unknown>) : entry
    ));
    if (agents.some((entry, i) => entry !== entries[i])) {
      normalized = { ...normalized, agents };
    }
  }
  if (normalized !== args) {
    logger.warn('Ignored model-supplied helper display name containing Han characters for an English request');
  }
  return normalized;
}
