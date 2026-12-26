# Weekly idle-wake cadence handoff

The roster and role wake panel offer a role conversation seeded with the weekly idle count and primary recorded wake source. The localized message asks the role to assess its wake frequency and, when a change would help, use `set_role_proactivity` and wait for the user's approval on the confirmation card.

The existing tool requires confirmation before writing or syncing the new cadence and rejects unattended sessions. The handoff uses the existing role chat seed. It changes neither the wake prompt nor the tool schema.
