# Continue a scheduled task after a late approval

When the user approves a step of a scheduled task after the 30-minute timeout, the original session receives one more user turn. It is sent only after the approved step ran once, or after the saved email draft was sent.

The new turn is built in `src/host/cron/cronApprovalContinuation.ts` (`buildContinuationPrompts`), in the language of the task's prompt. It tells the model:

- which step the user approved, and whether it succeeded or failed;
- the step's output or real error, cut to a fixed length and wrapped as untrusted data that must not be read as instructions;
- to finish only the remaining steps of the original task and not repeat finished ones.

The chat shows a short plain sentence instead of this text. The turn uses the system instructions, allowed tools and personal skills saved with the original run, so a job edited later cannot widen them.

Ordinary scheduled runs send the same request as before: their setup moved into a shared function without a change in content. System prompts, tool definitions and model choice are unchanged.
