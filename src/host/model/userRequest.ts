import type { ModelMessage } from './types';

export function isUserRequest(message: Pick<ModelMessage, 'role' | 'delegatedToolImages'>): boolean {
  return message.role === 'user' && !message.delegatedToolImages;
}
