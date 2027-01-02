# Missing on-screen mark

When the last pointing receipt says the mark was unavailable, the background task result records partial completion and the host's written directions. A later model turn can read that corrected result. For read-only pointing without a shown mark, the host also posts the reply directly and skips the automatic wake. Mixed tasks retain the wake path. Prompts, tool definitions and event schemas are unchanged.

Screen marker claims and internal driver citations are excluded from the written account. Independent observations, prior host hand-backs and file references remain available.

After a pointing delegation, hold the foreground follow-up until it can be checked against the stored reply for that task. A progress-only update that loses the race to a missing-mark report no longer enters the conversation or later model history. A progress update that arrives first, a separate answer and a shown mark still go through.

The foreground guard also covers subjectless background updates such as “Started a background check …” after the matching report. Held text stays available to interrupted-answer recovery. When the tool supplies no location, the helper's separate control description can survive without a click instruction. Independent metrics and key points remain in the account. This affects conversation history only.

Over-long `point_on_screen` instructions exceeding 80 code points are now shortened at a word boundary (or hard-cut for continuous scripts) with a trailing `…` instead of failing with `INVALID_ARGS`, preserving the first observation's target lookup while keeping the 80-code-point caption limit, empty/non-string rejection, and stale/wrong-window/missing-control checks intact. Mixed runs also preserve independent non-mark failures from `outcome.reason` and unrelated domain text (such as non-overlay status tagging or unrelated direction words) while continuing to strip screen-mark, cursor, click, and pointed-control location claims.

In a mixed task, a sentence now stays in the result unless it is about the pointing: it needs the pointed control or a screen reference next to a mark, pointer, click or position, or it is a complete claim such as "I marked it." Sales targets, highlights of a report, image sizes, negative amounts and product names are kept. When one sentence also reports a result, only the pointing clause is removed. "Neo did not click or move the mouse" is stated only when every other call is a known tool that cannot send input. An unknown tool or connected service omits that sentence.
