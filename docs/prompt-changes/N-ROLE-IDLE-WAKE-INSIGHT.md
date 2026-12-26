# Weekly idle-wake cadence handoff

The roster and role wake panel offer a role conversation seeded with the weekly idle count and primary recorded wake source. The localized handoff message is written in plain user language (no internal tool names in either Chinese or English) and asks the role to assess its proactive wake cadence, propose an adjustment if helpful, and wait for user approval on the confirmation card.

To preserve the assistant's ability to invoke `set_role_proactivity` without naming the tool in user-visible chat copy, `src/host/app/roleProactivityChatIntent.ts` recognizes the plain-language idle-wake cadence handoff (and its direct follow-up turn) so `deferredToolPreload` and the foreground tool allowlist expose `set_role_proactivity` for that role conversation. The tool itself continues to enforce user confirmation (`forceConfirm`) and unattended-session rejection, and neither the wake decision prompt nor the tool schema is changed.
