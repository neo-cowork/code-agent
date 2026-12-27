# TextEdit append routing

Chinese end-of-document instructions can now select the guarded append operation. The quick model receives no request to generate append content. A missing or conflicting line returns control before the judge runs.

When a line comes from the source message, the handler passes it to the driver separately. The judge sees the original task, including for English referential requests that previously embedded the recovered line. Both recorded multi-step tasks completed with the live judge in all six replays, so the task text sent to it stays unsimplified. The tool schema, description, questions, thresholds, risk and approval policy are unchanged.

## File search during a Chinese append

A search field instruction can supply a filename while leaving the requested line unspecified. Ignoring that input lets the handler recover the user's line or return `append_literal_missing` without invoking either model. Later instructions to type the document line still supply candidates. This changes which tasks reach the judge, with no change to the judge prompt or tool schema.

A comma, sentence break or new step after selecting the search field keeps subsequent quoted and colon-delimited input associated with that field. The handler can then use the source line or stop before judging. An instruction that returns to the document or explicitly types the requested line resumes document parsing.

## Typing notes and text that must not be appended

The recorded task puts notes such as "exactly as written, once, without quotation marks" between the typing instruction and its colon. The line after that colon is now read as the requested text. Text that the task forbids typing, enters after an open, save or find shortcut or in a panel or input box, or describes as the existing last line no longer counts as the requested line. A bare typing step for a file name is ignored in both its direct and colon forms. A row whose Chinese or curly quotation marks do not pair up gives no line instead of a fragment. Common wordings such as 别忘了, 能不能 and 一字不差 no longer read as a refusal to append, so those goals use the guarded append instead of asking the quick model for text.
