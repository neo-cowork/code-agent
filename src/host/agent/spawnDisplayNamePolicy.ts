import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { getHostUiLocale } from '../config/hostUiLocale';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('SpawnDisplayNamePolicy');
const HAN = /\p{Script=Han}/u;

/** Apply before the tool call is shown, approved, or dispatched. Role, task and execution args stay intact. */
export function resolveSpawnDisplayArgs(
  toolName: string,
  args: Record<string, unknown>,
  userPrompt?: string,
): Record<string, unknown> {
  if (!args || (toolName !== 'spawn_agent' && toolName !== 'AgentSpawn')) return args;
  const request = userPrompt ? extractUserRequest(userPrompt) : '';
  if ((detectMessageLanguage(request) ?? getHostUiLocale()) !== 'en') return args;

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
