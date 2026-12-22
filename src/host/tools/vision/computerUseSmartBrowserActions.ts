import type { BrowserSmartComputerAction } from '../../services/infra/browser/browserSessionCommands';
import type { ToolExecutionResult } from '../types';
import { getBrowserService } from '../../services/infra/browserPool.js';

export type SmartComputerActionName =
  | 'locate_element'
  | 'locate_text'
  | 'locate_role'
  | 'smart_click'
  | 'smart_type'
  | 'smart_hover'
  | 'get_elements';

export function isSmartAction(action: string): action is SmartComputerActionName {
  return [
    'locate_element',
    'locate_text',
    'locate_role',
    'smart_click',
    'smart_type',
    'smart_hover',
    'get_elements',
  ].includes(action);
}

export async function executeSmartAction(
  action: BrowserSmartComputerAction,
  agentId?: string,
): Promise<ToolExecutionResult> {
  return getBrowserService(agentId).dispatchSessionCommand({ op: 'smartAction', action });
}
