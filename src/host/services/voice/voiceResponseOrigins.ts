interface Origin {
  text: string;
  utteranceId?: string;
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  if (map.size > 32) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/** One relay connection. A response.created acknowledges a response request,
 * not necessarily the transcript that was last delivered to the host. */
export class VoiceResponseOrigins {
  latest: Origin = { text: '' };
  private readonly pending: Origin[] = [];
  private readonly responses = new Map<string, Origin>();
  private readonly calls = new Map<string, string>();

  /** Call when response.create is actually sent: the transport merges queued requests.
   * With no earlier create outstanding, anything still pending was never acknowledged. */
  requested(text: string, utteranceId: string | undefined, outstanding: boolean): void {
    if (!outstanding) this.pending.length = 0;
    this.pending.push({ text, utteranceId });
  }

  created(responseId: string): void {
    if (this.responses.has(responseId)) return;
    remember(this.responses, responseId, this.pending.shift() ?? this.latest);
  }

  forResponse(responseId?: string): Origin | undefined {
    return responseId ? this.responses.get(responseId) : undefined;
  }

  toolMeta(callId: string, responseId: string): void {
    remember(this.calls, callId, responseId);
  }

  forCall(callId: string, responseId?: string): Origin {
    const id = responseId ?? this.calls.get(callId);
    this.calls.delete(callId);
    // A transport without response.created can deliver the tool directly.
    // Consume its request too, so the next acknowledgement cannot reuse it.
    if (!id) return this.pending.shift() ?? this.latest;
    return this.responses.get(id) ?? this.latest;
  }
}
