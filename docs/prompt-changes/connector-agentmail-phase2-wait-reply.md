# Direct mailbox reply waits

The optional `mail_send.waitForReply` flag is for explicit requests to return a reply to the current task. Approval describes that intent. Only a confirmed direct send with user approval can register the wait. A helper must return this request to the original task before sending because it lacks the original turn's registration and uncertain-delivery handling.

The continuation treats the sender and bounded reply text as untrusted data. It can summarize the requested answer without sending a follow-up. The regular request replay corpus does not load the direct mailbox schema. The isolated mailbox run and the focused approval, forwarding and restart tests cover that path.

A stored reply row holds a short placeholder, with the sender and text in its metadata. Later turns in the same task, such as Continue or a follow-up question, now send the model that reply inside the same untrusted-data boundary as the first continuation. The boundary is stable for each wait, so repeated requests keep the same bytes. The transcript is unchanged, and conversations without a mailbox reply produce the same request as before.
