# Early-stop narration

Only a narration ID ending in `:early-stop` changes. The former `[BACKEND] <line>` invited the call model to paraphrase a receipt, including denying an already completed launch. The queue now sends one of these user messages, followed by the same bare `response.create`.

- `[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。`
- `[BACKEND] Say exactly “Calculator is already open. I'll stop here.” with nothing before or after it. Ask no question.`

The quoted text is the unchanged host summary, including the neutral stopped variant. The language comes from the VOICE_APP_STOP templates. Quoting limits the requested speech to the verified outcome and excludes follow-up questions. The host independently compares the final transcript, retries one mismatch and falls back to a silent host caption. No provider-specific instructions field, system prompt change or extra voice service is involved.

Replay coverage lives in tests/unit/voiceExactSpeechCall.test.ts. The prompt gate and any receipt commit belong to the collection queue.
