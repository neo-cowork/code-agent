# TextEdit append routing

Chinese end-of-document instructions can now select the guarded append operation. The quick model receives no request to generate append content. A missing or conflicting line returns control before the judge runs.

When a line comes from the source message, the handler passes it to the driver separately. The judge sees the original task, including for English referential requests that previously embedded the recovered line. No recorded live judge decision was available to justify simplifying multi-step tasks. The tool schema, description, questions, thresholds, risk and approval policy are unchanged.

## File search during a Chinese append

A search field instruction can supply a filename while leaving the requested line unspecified. Ignoring that input lets the handler recover the user's line or return `append_literal_missing` without invoking either model. Later instructions to type the document line still supply candidates. This changes which tasks reach the judge, with no change to the judge prompt or tool schema.

A comma, sentence break or new step after selecting the search field keeps subsequent quoted and colon-delimited input associated with that field. The handler can then use the source line or stop before judging. An instruction that returns to the document or explicitly types the requested line resumes document parsing.
