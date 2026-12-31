# Reminder creation after a timeout

The tool reports an existing incomplete reminder or an uncertain write when reconciliation cannot confirm creation. Both outcomes tell the model to check Reminders and avoid another write. A complete match still confirms success. Delegated status checks preserve this distinction.

See [the ticket notes](N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md) for the localized responses and delegation behavior.
