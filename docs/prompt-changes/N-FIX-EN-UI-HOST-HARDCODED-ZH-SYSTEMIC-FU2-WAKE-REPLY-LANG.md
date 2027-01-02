# Expert check-in language

Chinese task instructions sometimes led experts to send Chinese chat messages and notification bodies in an English UI. Cadence, event and goal continuation prompts now end with an English output rule. Connected first wakes request English text and suggestions and show an English example. A saved reply-language preference takes priority.

The decision protocol stays intact. Both unread-source markers protect reporting and checkpoint updates. Chinese UI prompts, first-week discovery, first wakes without sources and background-task prompts stay unchanged.

## Rework r3 (2026-12-28): restate system-written notes

The English rule gained one line. Internal notes such as the work history may be written in another language, so when the model relies on one in the message body, `<rationale>` or `<evidence>` it states in English what the line records instead of pasting its wording.

Reason: the wake body and the stored work history stay Chinese. One real English-UI run quoted a Chinese work-history line inside `<evidence>` while the body was English, and the rationale and evidence are shown verbatim in the reply's "Why" note. The line comes from the same function as the rest of the rule, so the cadence, event and goal continuation prompts change together. Chinese-UI prompts, first wakes and first-week discovery stay byte-identical. `tests/unit/services/roleAssets/roleProactivity.test.ts` pins the line for the cadence and event prompts and for the goal send.
