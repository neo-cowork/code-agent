import type { RoleWakeDecision } from '../../../shared/contract/roleAssets';
import type { RoleReportDelivery } from './roleReportDelivery';
import { createLogger } from '../infra/logger';

const log = createLogger('RoleReportRouting');
let delivery: RoleReportDelivery | undefined;
const waiting = new Map<string, { generation: string | null; held: Array<() => void> }>();

export function installReportDelivery(service?: RoleReportDelivery) {
  delivery?.stop();
  delivery = service;
  service?.start();
}

export function reportDelivery() {
  return delivery;
}

// agent_complete can precede wake settlement. Hold only push, never the companion event stream.
export function routeCompletion(session: string, publish: () => void, run?: string) {
  if (waiting.has(session)) {
    waiting.get(session)?.held.push(() => routeCompletion(session, publish, run));
    return;
  }
  try {
    if (!delivery?.owns(session, run)) publish();
  } catch { log.warn('Completion routing failed'); }
}

export function beginReportRouting(session: string, role: string) {
  let generation: string | null = null;
  try { generation = delivery?.generation(role) ?? null; }
  catch { log.warn('Report binding unavailable'); }
  waiting.set(session, { generation, held: [] });
  return () => {
    const held = waiting.get(session)?.held;
    waiting.delete(session);
    held?.forEach(send => send());
  };
}

export function settleReport(role: string, session: string, decision: RoleWakeDecision, raw: string, messageId?: string) {
  try { delivery?.settle(role, session, decision, raw, waiting.get(session)?.generation ?? null, messageId); }
  catch { log.warn('Report enqueue failed'); }
}
