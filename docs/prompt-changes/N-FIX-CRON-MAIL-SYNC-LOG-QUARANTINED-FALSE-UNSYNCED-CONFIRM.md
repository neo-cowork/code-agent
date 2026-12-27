# Mail inbox confirmation during morning triage

The approved Mac Mail list tool now observes Mail's filtered live fetch events
during refresh as well as the saved log. A live confirmation needs an unambiguous
account, matching account identifiers across the two local inbox samples, and a
complete INBOX fetch or connected POP/Exchange check. An offline event wins.
A locally moved message cannot prove a fetch. An unchanged inbox can be current.

On confirmation the model sees the ordinary list without a stale-copy warning.
If neither source confirms a refresh the model still sees the warning and cron
keeps its urgency cap. The prompt text, tool schema, notification policy and direct
IMAP connector are unchanged.
