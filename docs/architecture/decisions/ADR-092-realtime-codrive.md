# ADR-092: Skydive-Style Real-Time Video-Frame + Voice Co-Driving Engine

- Status: **Accepted (Wave 3 · P2)**
- Scope: Surface Execution (`browser` & `computer`), Renderer Co-Drive Bar, Realtime Voice Steering

## Context

Traditional Computer Use and Browser automation relies on turn-by-turn single-screenshot polling: capture one frame, wait for a full model turn, execute one action, then repeat. That turn loop breaks down when users want to collaborate live with Neo — verbally redirecting mid-task, asking Neo to point out where to click without touching the app, or stepping in immediately with the mouse or Escape key.

At the same time, continuous frame streaming raises three hard engineering and safety risks:

1. **Unbounded token/frame spend** when a screen is static or changes faster than needed.
2. **Privacy leakage** if frames containing logins, OTPs, payment fields, or personal paths are persisted or retained after a session ends.
3. **Input contention & unsafe actions** if queued agent clicks race against the user moving the cursor, or if live co-driving bypasses irreversible pre-action pauses.

## Decision

Introduce a bounded, zero-retention **Real-Time Co-Driving Engine** composed across shared contract, host session coordinator, domain IPC, and renderer UI:

- Contract: `src/shared/contract/realtimeCodrive.ts`
- Host session service: `src/host/services/surfaceExecution/RealtimeCodriveSessionService.ts`
- Domain IPC dispatcher: `src/host/ipc/realtimeCodrive.ipc.ts` wired into `src/host/ipc/surfaceExecution.ipc.ts`
- Renderer client, hook & UI: `src/renderer/services/realtimeCodriveClient.ts`, `src/renderer/hooks/useRealtimeCodrive.ts`, `src/renderer/components/features/surfaceExecution/RealtimeCodriveBar.tsx`, mounted in `src/renderer/components/features/surfaceExecution/SurfaceExecutionChatPanel.tsx`
- Localized copy: `src/renderer/i18n/realtimeCodrive.ts` wired into `src/renderer/i18n/index.ts`

### 1. Continuous Video + Audio Streaming Loop

- **Adaptive frame pacer**: Three explicit speed tiers govern minimum inter-frame intervals (`REALTIME_CODRIVE_FPS_BY_TIER` / `REALTIME_CODRIVE_FRAME_INTERVAL_MS` in `src/shared/contract/realtimeCodrive.ts`):
  - `careful`: 1 fps (1000 ms)
  - `balanced`: 2 fps (500 ms, default)
  - `fast`: 4 fps (250 ms)
- **Hash & visual-delta deduplication**: Consecutive frames with an identical `contentHash` or a `deltaScore` below `REALTIME_CODRIVE_DEFAULTS.MIN_DELTA_SCORE` are deduplicated before consuming token budget.
- **Bounded budget**: Each session enforces hard ceilings (`MAX_FRAMES_PER_SESSION`, `MAX_TOKEN_BUDGET`). Reaching either cap transitions the session cleanly to `paused` and clears queued actions rather than burning unbounded tokens.
- **Live steering without restart**: `steer(scope, utterance, source: 'voice' | 'text')` sanitizes the utterance, queues the directive, redirects `activeGoal` in-place, drops stale pre-steer pending actions, and resets the pacer gate so the next visual frame reflects the new direction immediately.

### 2. Strict Zero-Retention Frame Policy

- **In-memory sliding window only**: Accepted frames reside strictly in a bounded in-memory ring buffer (`MAX_WINDOW_FRAMES = 6`). No raw frames are persisted to disk or emitted inside `RealtimeCodriveSessionSnapshot`.
- **Sensitive frame dropping**: Frames flagged `privateFrame: true`, matching `classifyBrowserComputerManualTakeover` in `src/shared/utils/browserComputerRedaction.ts`, matching credential/OTP/payment/captcha patterns, or altered by `redactSurfaceExecutionValue` in `src/shared/utils/surfaceExecutionRedaction.ts` are dropped immediately and never enter the sliding window.
- **Immediate scrubbing**: Evicting an old frame, yielding to the human (`yieldToHuman`), or ending the session (`stop`) immediately clears every in-memory ephemeral frame payload reference.

### 3. Human-Priority Input Arbitration & Safety Invariants

- **Instant human yield**: `yieldToHuman(scope, reason)` (`pointer_moved` | `double_escape` | `user_click`) immediately halts and clears all queued agent actions, scrubs the ephemeral frame window, and transitions the session to `human_control`. In the renderer, `src/renderer/hooks/useRealtimeCodrive.ts` listens for double-Escape within 450 ms while observing and triggers `yieldToHuman('double_escape')`.
- **State lifecycle**: `human_control` transitions cleanly to `driving` / `tutoring` via `resume()` or to `stopped` via `stop()`, never overriding human control autonomously.
- **Operate vs. Tutor mode**:
  - In `tutor` mode (`status = 'tutoring'`), `evaluateAction` never permits state-mutating desktop/browser execution; all guidance requests route strictly to `annotation_only` (`TUTOR_ANNOTATION_ONLY`), integrating with on-screen annotations (`src/host/plugins/builtin/computerUse/screenAnnotationBridge.ts` and `src/host/mcp/cuaNativeAnnotation.ts`).
  - In `operate` mode (`status = 'driving'`), any action marked `irreversible: true` triggers an automatic safety pause (`IRREVERSIBLE_SAFETY_PAUSE`, `pendingSafetyConfirmation = true`, `status = 'paused'`), preserving pre-action confirmation parity with `src/host/permissions/cuaIrreversibleGrace.ts`.

### 4. Integration with Neo's Realtime Voice & Live Stream Pipelines

- **Voice audio pipeline**: Voice steering builds on Neo's duplex audio pipelines (`src/renderer/services/nativeVoiceAudioPipeline.ts` on macOS native AEC and `src/renderer/services/voiceAudioPipeline.ts` on WebAudio), forwarding finalized user steering transcripts via `steerRealtimeCodrive(..., 'voice')` on `IPC_DOMAINS.SURFACE_EXECUTION`.
- **Visual frame source**: Browser surfaces reuse the owner-scoped screencast feed in `src/host/services/surfaceExecution/SurfaceLiveStreamService.ts`, feeding frame hashes and privacy markers into `RealtimeCodriveSessionService.ingestFrame`.
- **Renderer isolation**: `RealtimeCodriveBar.tsx` mounts inside `SurfaceExecutionChatPanel.tsx` with `hideWhenIdle`, keeping idle chat layouts unchanged while exposing live status, mode/speed toggles, quick text/voice steer input, and one-click Pause / Take Over / Stop controls whenever a co-drive session is active.

## Consequences

- Users can steer or take over live Surface sessions mid-flight with bounded latency and zero frame retention on disk.
- All co-drive host logic and renderer controls remain fully testable in headless Linux CI without requiring macOS Tauri native binaries.
- Future native macOS global pointer-movement hooks can call `RealtimeCodriveSessionService.yieldToHuman(scope, 'pointer_moved')` through the same arbitration contract without altering renderer or IPC schemas.
