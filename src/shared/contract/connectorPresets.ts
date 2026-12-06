export type ConnectorPresetLevel = 'allow' | 'ask' | 'block';
export type ConnectorPresetRule = 'allow' | 'deny';

export interface ConnectorPresetAction {
  tool: string;
  group: 'view' | 'change';
  allowOffered: boolean;
  level: ConnectorPresetLevel;
}

export interface ListConnectorPresetsRequest {
  connectorId: string;
}

export interface SetConnectorPresetRequest extends ListConnectorPresetsRequest {
  tool: string;
  level: ConnectorPresetLevel;
}
