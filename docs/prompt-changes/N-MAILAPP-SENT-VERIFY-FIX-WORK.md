# Mail app delivery and continuation

For mail_send through Mail, a missing, unreadable or non-file attachment stops the whole request before scripting. The result lists the requested names so the user can restore them and approve a new request. A positive script response means the Mail app accepted the message. The tool and scheduled continuation describe that hand-off, with no confirmation of sending. The tool directs the model to avoid claiming delivery or retrying automatically, and directs the user to Outbox and Sent. A negative or unclear response also requires checking those folders before any retry.

The direct mailbox route retains its existing SMTP result, attachment notice and reply waits. Tool schemas and system prompts are unchanged.
