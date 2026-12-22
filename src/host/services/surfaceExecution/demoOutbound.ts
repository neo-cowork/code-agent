import type { Route } from 'playwright';
import type { DemoSend } from '../../../shared/contract/demoRun';
import type { AgentOrchestrator } from '../../agent/agentOrchestrator';
import { redactCommandSecrets } from '../../security/secretRedaction';
import { createLogger } from '../infra/logger';
import { digest, type DemoJournal } from './demoJournal';

const logger = createLogger('DemoOutbound');

function clean(value: string) {
  return redactCommandSecrets(value).replaceAll('***REDACTED***', '•••')
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, '');
}

async function describe(bytes: Buffer, type: string, url: URL, step: string) {
  const parts: string[] = [];
  const fields: string[] = [];
  const attachments: DemoSend['attachments'] = [];
  function field(key: string, value: string) {
    const secret = /token|pass|secret|cookie|auth|key|credential|csrf|signature|密码/i;
    fields.push(clean(key) + '=' + (secret.test(key) || secret.test(value) ? '•••' : clean(value)));
  }
  url.searchParams.forEach((v, k) => field(k, v));
  if (/^(multipart\/form-data|application\/x-www-form-urlencoded)\b/i.test(type)) {
    const data = await new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }).formData();
    for (const [key, value] of data) {
      if (typeof value === 'string') {
        parts.push(digest(value));
        field(key, value);
      } else {
        // Chromium may omit a file-backed segment while keeping the MIME
        // headers and boundaries. Without a length even a valid empty file
        // cannot be distinguished from that case.
        if (value.size === 0) throw new Error('DEMO_BODY');
        const buffer = Buffer.from(await value.arrayBuffer());
        parts.push(digest(buffer));
        const file: DemoSend['attachments'][number] = { name: clean(value.name), size: buffer.length };
        if (/\.csv$/i.test(value.name)) {
          const papa = await import('papaparse');
          const csv = papa.default.parse(buffer.toString(), { delimiter: ',', skipEmptyLines: 'greedy' });
          if (!csv.errors.length && csv.data.length) file.rows = csv.data.length - 1;
        }
        attachments.push(file);
      }
    }
    if (!parts.length && bytes.length) throw new Error('DEMO_BODY');
  } else {
    parts.push(digest(bytes));
    if (bytes.length) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/json/i.test(type)) {
        const body: unknown = JSON.parse(text);
        if (body && typeof body === 'object') {
          for (const [key, value] of Object.entries(body)) field(key, JSON.stringify(value));
        } else field('', text);
      } else field('', text);
    }
  }
  const preview = fields.join(' · ');
  const demoSend: DemoSend = { host: url.host, step: clean(step), attachments,
    preview: preview.length > 400 ? preview.slice(0, 399) + '…' : preview };
  return { demoSend, parts };
}

export interface RoutineGuard {
  date: Date;
  suffix: string;
  deliveries: ('sent' | 'unknown' | 'rejected')[];
  files: { name: string; count: number }[];
  login?: boolean;
  check: () => Promise<boolean>;
  blocked: () => boolean;
}

export class DemoOutbound {
  private tail = Promise.resolve();
  private held = 0;
  private withdraw?: () => void;
  private inputs = '';
  private open = true;

  constructor(readonly workspace: string, private readonly sessionId: string,
    private readonly owner: AgentOrchestrator, readonly journal: DemoJournal,
    readonly routine?: RoutineGuard) {}

  async authorized() {
    return this.open && (!this.routine || await this.routine.check()) && this.open;
  }

  private async canSend() {
    if (!this.routine) return this.open;
    if (!await this.authorized() || this.routine.blocked() || !this.routine.files.length) {
      this.journal.entry.status = 'denied';
      return false;
    }
    return true;
  }

  get waiting() { return this.held > 0; }
  get active() { return this.open; }

  bind(inputs: string[][]) {
    this.inputs = digest(JSON.stringify(inputs));
  }

  cancel() {
    this.open = false;
    this.withdraw?.();
  }

  async drain() {
    this.cancel();
    await this.tail;
  }

  hold(route: Route, step: string) {
    this.held++;
    this.tail = this.tail.then(async () => {
      try {
        if (this.open && await this.send(route, step)) return;
      } catch {
        logger.warn('Outbound request failed closed');
      } finally {
        this.held--;
      }
      this.cancel();
      await route.abort().catch(() => undefined);
    });
    return this.tail;
  }

  private async send(route: Route, step: string) {
    const request = route.request();
    const url = new URL(request.url());
    const bytes = request.postDataBuffer();
    if (!bytes?.length || url.username || url.password || !/^https?:$/.test(url.protocol)) return false;
    const headers = request.headers();
    if (headers['content-length'] && Number(headers['content-length']) !== bytes.length) return false;
    const { demoSend, parts } = await describe(bytes, headers['content-type'] ?? '', url, step);
    if (!await this.canSend()) return false;
    const { entry } = this.journal;
    demoSend.prior = this.journal.prior(entry.step, this.inputs);
    const tool = 'browser_action.demo_send';
    const pending = this.owner.requestInteractiveToolPermission({
      sessionId: this.sessionId, type: 'network', tool, forceConfirm: true, outsideAgentTurn: true,
      riskClass: 'external', details: { demoSend },
    });
    // Network approvals register synchronously. Bind cancellation to this card only.
    const card = this.owner.getPendingPermissionRequests().find(r =>
      r.tool === tool && r.sessionId === this.sessionId && r.details.demoSend === demoSend);
    if (card) this.withdraw = () => this.owner.cancelInteractiveToolPermission(card.id);
    const trace = 'run=' + entry.id + ' step=' + entry.step + ' request=' + card?.id;
    logger.info('held ' + trace + ' parts=' + parts.join(','));
    const decision = await pending.finally(() => { this.withdraw = undefined; });
    if (!this.open) return false;
    if (!card || !decision.approved || decision.approvalSource !== 'user' || decision.userDidIt || decision.updatedArgs) {
      entry.status = 'denied';
      logger.info('denied ' + trace);
      return false;
    }
    logger.info('approved ' + trace);
    const claim = await this.journal.claim(url.origin, parts, this.inputs);
    if (!await this.canSend() || !this.open) {
      entry.claims.pop();
      return false;
    }
    const deliveries = this.routine?.deliveries;
    deliveries?.push('unknown');
    const response = await route.fetch({ maxRedirects: 0, postData: bytes }).catch(() => undefined);
    const status = response?.status() ?? 0;
    // A 3xx acknowledges this POST only. Never follow it with the user's bytes.
    claim.result = status >= 200 && status < 400 ? 'sent' : status >= 400 && status < 500 ? 'rejected' : 'unknown';
    if (deliveries) deliveries[deliveries.length - 1] = claim.result;
    if (status >= 300 && status < 400) entry.redirected = true;
    logger.info(claim.result + ' ' + trace + ' status=' + status);
    try {
      await this.journal.save();
      if (!response || claim.result !== 'sent') return false;
      // A 307/308 must not cause a second browser submission.
      if (status >= 300) await route.fulfill({ status: 204 });
      else await route.fulfill({ response });
      return true;
    } finally {
      await response?.dispose();
    }
  }
}
