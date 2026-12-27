# Mail inbox confirmation during morning triage

The approved Mac Mail list tool can confirm an incoming envelope independently of
unified logging. Both samples must identify the same enabled account and its INBOX.
The count and newest received date must advance with a different message ID within
the refresh freshness window. An explicit offline result still wins.

On confirmation the model sees the ordinary list, without the stale-copy warning.
Unconfirmed reads keep their warning and the existing cron urgency cap. A recent
unchanged message alone cannot establish a refresh. The prompt text, tool schema,
notification policy and direct IMAP connector are unchanged.
