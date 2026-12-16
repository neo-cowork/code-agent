import type { RoleReportDelivery } from './roleReportDelivery';
import { createLogger } from '../infra/logger';

const log = createLogger('RoleReportRouting');
let delivery: RoleReportDelivery | undefined;
const waiting = new Map<string, Array<() => void>>();

export function installReportDelivery(service?: RoleReportDelivery) {
  delivery?.stop();
  delivery = service;
  service?.start();
}

export function reportDelivery() {
  return delivery;
}

// agent_complete can precede wake settlement. Hold only push, never the companion event stream.
export function routeCompletion(session: string, publish: () => void) {
  if (waiting.has(session)) {
    waiting.get(session)?.push(publish);
    return;
  }
  try {
    if (!delivery?.owns(session)) publish();
  } catch { log.warn('Completion routing failed'); }
}

export function beginReportRouting(session: string) {
  waiting.set(session, []);
  return () => {
    const held = waiting.get(session);
    waiting.delete(session);
    held?.forEach(send => routeCompletion(session, send));
  };
}

export function settleReport(...args: Parameters<RoleReportDelivery['settle']>) {
  try { delivery?.settle(...args); }
  catch { log.warn('Report enqueue failed'); }
}
