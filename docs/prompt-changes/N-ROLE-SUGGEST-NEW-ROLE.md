# N-ROLE-SUGGEST-NEW-ROLE

Cadence wakes can emit a `wake_proposals` item with `kind: "create_role"`, a display title and a draft with a name, responsibilities and first routine. The wake prompt asks for this only when recurring work outside the current role's specialty warrants ongoing ownership. It asks for user-language drafts and applies when the wake inspects existing work, connected sources, or both. The existing wake cost gate stays in effect.

Accepting opens a fresh role-authoring composer with the proposed draft. On submit, the `/create-role [wake-proposal]` seed asks the model to call `propose_role`, include the initial routine in the definition and surface the confirmation card. The host requires confirmation for these sessions even if the draft or a follow-up contains direct-create wording.

The composer decodes the accepted draft into three localized lines before the first edit. The model receives the same text the user reviewed, including edits, after the internal confirmation marker. The wire payload, slash routing, and confirmation requirement are unchanged. This keeps JSON keys out of the editor and sent message.

In an English web session the wake copied the Chinese example’s language despite four English requests. English wakes now show an English example and explicitly request an English title and draft values. The eligibility rules for recurring work and the prohibition on creating or scheduling during a wake stay the same.
