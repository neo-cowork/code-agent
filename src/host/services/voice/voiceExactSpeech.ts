import { VOICE_APP_STOP } from '../../../shared/i18n/voiceAppStop';
import { createLogger } from '../infra/logger';

const logger = createLogger('VoiceExactSpeech');

export function exactSpeechPrompt(line: string): string {
  const en = VOICE_APP_STOP.en;
  return line === en.stopped || line.endsWith(en.opened(''))
    ? `[BACKEND] Say exactly “${line}” with nothing before or after it. Ask no question.`
    : `[BACKEND] 请逐字照读「${line}」，前后不要加任何内容，不要提问。`;
}

function normalize(line: string): string {
  return line.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
}

type Attempt = {
  line: string;
  workItemId: string;
  attempt: number;
  audio: Buffer[];
  started?: number;
};

export class ExactSpeech {
  private readonly pending = new Map<string, Attempt>();
  // Keep response IDs until disconnect. Even after done, a late delta must stay silent.
  private readonly discarded = new Set<string>();
  private readonly matched = new Set<string>();
  private readonly counts = new Map<string, number>();

  // A VAD edge can precede response.created. Keep the pause across bind and
  // defer the terminal events together so persistence still sees final before done.
  private pausedFor?: string;
  private deferredFinal?: () => void;
  private deferredDone?: () => void;

  pause(candidateId: string, awaitingCreate: boolean) {
    if (awaitingCreate || this.pending.size || this.paused) this.pausedFor = candidateId;
  }

  get paused() { return this.pausedFor !== undefined; }

  resolve(interrupted: boolean, candidateId?: string) {
    if (!this.paused || (candidateId && candidateId !== this.pausedFor)) return false;
    this.pausedFor = undefined;
    const final = this.deferredFinal;
    const done = this.deferredDone;
    this.deferredFinal = this.deferredDone = undefined;
    if (interrupted) {
      for (const id of this.pending.keys()) this.finish(id, undefined, true);
    } else final?.();
    done?.();
    return true;
  }

  transcript(id: string, transcript: string, send: (line: string) => void) {
    const check = () => {
      const text = this.finish(id, transcript);
      if (text) send(text);
    };
    if (this.paused && this.pending.has(id)) this.deferredFinal ??= check;
    else check();
  }

  constructor(
    private readonly release: (audio: Buffer) => void,
    private readonly reject: (workItemId: string, interrupted: boolean) => void,
    private readonly remove: (itemId: string) => void,
  ) {}

  bind(id: string, workItemId: string, line: string) {
    const attempt = (this.counts.get(workItemId) ?? 0) + 1;
    this.counts.set(workItemId, attempt);
    this.pending.set(id, { workItemId, attempt, line, audio: [] });
  }

  owns(id: string) {
    return this.pending.has(id) || this.discarded.has(id) || this.matched.has(id);
  }

  hold(id: string, audio: Buffer) {
    const current = this.pending.get(id);
    if (!current) return this.discarded.has(id);
    current.started ??= Date.now();
    current.audio.push(audio);
    return true;
  }

  finish(id: string, transcript?: string, interrupted = false) {
    const current = this.pending.get(id);
    if (!current) return;
    this.pending.delete(id);
    const { workItemId, attempt, line, started } = current;
    const outcome = interrupted ? 'interrupted' : !transcript ? 'no_transcript'
      : normalize(transcript) === normalize(line) ? 'matched' : 'mismatched';
    logger.info('voice exact speech checked', {
      workItemId, attempt, outcome, heldMs: started === undefined ? 0 : Date.now() - started,
      line: Object.values(VOICE_APP_STOP).some(copy => line === copy.stopped) ? 'stopped' : 'opened',
    });
    if (outcome === 'matched') {
      this.matched.add(id);
      for (const frame of current.audio) this.release(frame);
      return line;
    }
    this.discarded.add(id);
    this.reject(workItemId, interrupted);
  }

  done(id: string, itemId: string | undefined, send: () => void) {
    const complete = () => {
      this.finish(id);
      if (itemId && this.discarded.has(id)) this.remove(itemId);
      send();
    };
    if (this.paused && this.pending.has(id)) this.deferredDone ??= complete;
    else complete();
  }
}
