type Send = (type: string, payload?: Record<string, unknown>) => void;
const usage = { input_tokens: 100, output_tokens: 20, input_tokens_details: { audio_tokens: 100, text_tokens: 0, image_tokens: 0 },
  output_tokens_details: { audio_tokens: 10, text_tokens: 10 } };

/** Loopback double of both talking protocols. Speech longer than minSpeechMs stops the greeting. */
export class FakeTalk {
  firstAudioAt: number | null = null;
  private loud = 0;
  private quiet = 0;
  private stopped = false;
  constructor(private send: Send, private seed: boolean, private minSpeechMs = 0) {}

  speak(ms: number) {
    this.send('response.created');
    // 24 kHz s16le arrives in one burst, as generation outruns playback.
    this.send(this.seed ? 'response.output_audio.delta' : 'response.audio.delta',
      { delta: Buffer.alloc(Math.round(ms * 24) * 2).toString('base64') });
    this.firstAudioAt ??= performance.timeOrigin + performance.now();
    this.send('response.done', { response: { status: 'completed', usage } });
  }

  hear(chunk: Buffer) {
    if (chunk.some(b => b !== 0)) { this.loud += chunk.length / 32; this.quiet = 0; }
    else this.quiet += chunk.length / 32;
    if (!this.stopped && this.loud > this.minSpeechMs) {
      this.stopped = true;
      this.send(this.seed ? 'response.canceled' : 'input_audio_buffer.speech_started');
    }
    if (this.stopped && this.quiet >= 200) {
      this.stopped = false;
      this.loud = 0;
      this.speak(600);
    }
  }
}
