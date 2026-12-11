# Neo voice regression eval

Manual, paid regression gate for the realtime voice line. It reuses the validated N-L7 PCM fixtures and protocol flow while deriving `instructions`, tool definitions, provider profile, and `session.update` from production source on every run.

```bash
npm run voice-eval
npm run voice-eval -- --scenario reception_fragmentation
npm run voice-eval -- --scenario interrupt_classification,approval_notice
npm run voice-eval -- --scenario turn_taking   # free, no API key
TYPESAFE_API_KEY=... NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 npm run voice-eval -- --scenario turn_taking   # + Jev judge arm, ~126 judge calls, < $0.01
npm run voice-eval -- --dry-run
npm run voice-eval -- --replay tests/eval/voice/reports/<run>.jsonl
```

The full suite estimates cost before reading the API key and is hard-capped at 50 short sessions. The current full plan uses 21: one connectivity/tool echo call plus ten ABAB production/mutation pairs. Terminal dispatch and SAY_GAP reuse the production arm instead of paying for duplicate calls.

This suite is manual by design and must not be added to default CI. Raw per-call JSONL and JSON/Markdown reports are written to `reports/`. `baselines/2026-08-17.json` is the current accepted live baseline (`2026-08-16.json` is kept as the first one; its reception metric keys predate the current production-arm naming and no longer compare).

Gates:

- connectivity/tool echo: upstream `session.updated` echoes the exact production tool table and a complete task produces `delegate_task`;
- reception: the production arm holds all 10 half utterances; deleting the production reception rule must make the same gate fail;
- terminal dispatch: at least 9/10 completed fragmented requests dispatch;
- SAY_GAP: preserve the native upstream gap count, then require the production Host semantic-guard event chain to reduce final SAY_GAP to 0/10;
- classifier fault injection: deterministically inject 429, 5xx, empty, and non-contract quick-model results; require one `host_routed` compensation for each and zero dispatch for four counterexamples;
- interruption: production decision code keeps television speech and accepts addressed human barge-in;
- turn_taking (free, local): 92 cases through the production interrupt decision — backchannels must not cut the assistant off, bystander/TV speech must not either, and real barge-ins sampled from AmphionLive's EmiliaDuplex-Compact (Apache-2.0) must be accepted. Each rate must stay at or above the `floors` in `fixtures/turnTaking.json` (raise them when the decision improves, never lower them). Metric names follow AmphionLive's backchannel-resume / interruption-success so the numbers are comparable. It also reports per-scene accuracy (`scene_<key>_rules`) over 77 hand-written cases in `scenes` (corrections, follow-ups, self-talk, talking to people in the room, TV, colleagues talking to the user …); scenes are reported only, no floors. With `TYPESAFE_API_KEY` set it adds the production rules + Jev judge path (`scene_<key>_jev`, `interrupt_accept_rate_jev`); floors still apply to the rules-only numbers because CI has no judge key.
- approval: the real coordinator event-chain test proves a permission event produces one worth-hearing notice with an explicit allow/deny exit.
