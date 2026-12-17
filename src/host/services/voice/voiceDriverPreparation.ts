import { MCP_TIMEOUTS } from '../../../shared/constants/timeouts';
import { CUA_TOOL_PREFIX } from '../../agent/runtime/doomLoopGuard';
import { getMCPClient } from '../../mcp/mcpClient';
import { CUA_DRIVER_SERVER_NAME as driver, isStdioConfig } from '../../mcp/types';
import { isComputerUseCapabilityInstalledSync } from '../../plugins/builtin/computerUse/installState';
import { getToolResolver } from '../../tools/dispatch/toolResolver';
import { createLogger } from '../infra/logger';
import { isVoiceEarlyFirstStepEnabled } from './voiceEarlyFirstStepJev';

const logger = createLogger('VoiceDriverPreparation');

export function scheduleVoiceDriverPreparation(voiceSessionId: string): () => void {
  const lifetime = new AbortController();
  const prepare = async () => {
    if (lifetime.signal.aborted || !isVoiceEarlyFirstStepEnabled() || !isComputerUseCapabilityInstalledSync()) return;
    const client = getMCPClient();
    const config = client.getServerState(driver)?.config;
    if (!config?.enabled || config.scope !== 'builtin' || !isStdioConfig(config) || config.lazyLoad === false) return;

    // Only bound this waiter. A desktop request may share the underlying handshake.
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(MCP_TIMEOUTS.FOREGROUND_PRECONNECT)]);
    const attempt = client.prepareConnection(config, voiceSessionId, signal);
    lifetime.signal.addEventListener('abort', attempt.release, { once: true });
    const connected = await attempt.connected;
    if (lifetime.signal.aborted) return;
    const ready = connected && !signal.aborted && getToolResolver().has(`${CUA_TOOL_PREFIX}launch_app`);
    logger.info('voice driver preparation', {
      voiceSessionId, generation: connected ? client.getServerConnectionGeneration(driver) : undefined,
      outcome: ready ? 'ready' : signal.aborted ? 'timeout' : 'unavailable',
    });
  };
  setImmediate(() => {
    void prepare().catch(() => logger.warn('voice driver preparation failed', { voiceSessionId }));
  });
  return () => lifetime.abort();
}
