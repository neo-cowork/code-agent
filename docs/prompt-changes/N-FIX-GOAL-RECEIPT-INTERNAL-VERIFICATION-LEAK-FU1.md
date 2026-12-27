# N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1

The reviewer still receives the original completion summary. Gate instructions, decision rules and repair limits are unchanged. When artifact validation supplies a completion request and the gate needs assistant text, the saved reply now names only the file and says it is ready in the request language. Later turns can see that reply in history. Model-authored summaries retain their previous handling.

Receipt rows stay outside inference history. The two localized follow-ups ask for a fresh comparison against the goal or continued repairs followed by another check. They reach the model only if the user sends the editable draft.

The runtime gate tests cover both languages and the reviewer input. Receipt tests cover the five causes, history exclusion and the absence of an automatic send.
