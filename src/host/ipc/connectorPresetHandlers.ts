import { z } from 'zod';
import type { ListConnectorPresetsRequest, SetConnectorPresetRequest } from '../../shared/contract/connectorPresets';
import { listConnectorPresets, setConnectorPreset } from '../permissions/connectorPresets';
import type { ConfigService } from '../services/core/configService';

const listRequest = z.object({ connectorId: z.string() }) satisfies z.ZodType<ListConnectorPresetsRequest>;
const setRequest = listRequest.extend({
  tool: z.string(),
  level: z.enum(['allow', 'ask', 'block']),
}) satisfies z.ZodType<SetConnectorPresetRequest>;

interface PresetRouteContext {
  getConfigService: () => ConfigService | null;
}

export const connectorPresetHandlers = {
  listPresets: async ({ getConfigService }: PresetRouteContext, payload: unknown) => {
    const request = listRequest.safeParse(payload);
    const config = getConfigService();
    if (!request.success || !config) throw new Error('CONNECTOR_PRESETS_UNAVAILABLE');
    return listConnectorPresets(request.data.connectorId, config);
  },
  setPreset: async ({ getConfigService }: PresetRouteContext, payload: unknown) => {
    const request = setRequest.safeParse(payload);
    const config = getConfigService();
    if (!request.success || !config) throw new Error('CONNECTOR_PRESETS_UNAVAILABLE');
    return setConnectorPreset(request.data, config);
  },
};
