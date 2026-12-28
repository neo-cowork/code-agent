# Early voice app focus

Baseline `ac3ab151be92286f1ec5303160019c35b028828b` opened apps in the background. The original extractor also missed 把计算器放到最前面 and included parts of the instruction in two other targets.

## Replay

The voice transport and driver were simulated. The tests enter through `attachVoiceClient` and run the bounded executor and application permission checks. They use the real target resolver against an MCP client fixture. No live voice call was made. Actual desktop visibility belongs to N-VOICE-EARLY-OPEN-WINDOW-BEHIND-FOCUS-REALRUN.

| Input | Driver sequence | Timing on simulated clock |
| --- | --- | --- |
| P1–P5 and English P1–P3 | launch_app → bring_to_front | Finished at 80 and 160 ms, speech stopped at 250 ms |
| P2 split after launch | launch_app → bring_to_front | Launch finished at 80 ms, front ran from 120 to 200 ms |
| P2 completed in final caption | launch_app → bring_to_front | One activation after speech stopped |
| P6 | launch_app | No activation |

In the host log, match `voice early first step dispatched` and `voice early first step focus settled` by workItemId and utteranceId. Ordinary CUA opens log `kept / not_requested`. A later foreground request changes the settlement to `foreground / explicit_request / fronted` on success. When only the activating fallback is available, ordinary opens stay with the full turn. A later explicit request in the same utterance can still trigger it. The fallback logs `foreground / legacy_open_activates`.

The tests assert one work item and one first action. Session approval required no additional prompt. Allow-once produced two approval requests. Denial of the second preserved the launch and passed the unfinished request to the full turn. Stops, replacement, mismatched speaker, end of call, missing PID, failed launch, foreign app and negation produced no activation.

## Checks

- The focused run passed all 148 tests in voiceEarlyFirstStep.test.ts and voiceWebDestination.test.ts. Four directory suites were assigned to Swarm CI.
- Removing activation failed the P1 ordering test. Removing caption updates failed split P2. Removing PID equality failed the foreign PID test. Four more mutations covered 分别 in a follow-up request, an appended second action, an incomplete suffix and an ordinary legacy open. Reverting the final parser changes broke six cases involving polite requests, withdrawing activation and excluding rent from a subsequent spending calculation. After restoring each file from a backup, all 148 tests passed.
- On the official Jev route, the original questions deferred five of five P1 trials despite a correct candidate. With the final questions, P1–P6 were each accepted five of five times. A question, a hedge, two targets, negation and a click request were all rejected. Thresholds were unchanged.
