# Mail receipts and queue expiry

The mail tool now returns English labels and empty results when the host UI is in English. Message IDs, mailbox data, Chinese output and incremental scan instructions stay unchanged. The draft and send tools distinguish a write that expired before launch from an unconfirmed operation. No schema, permission or prompt changes.

The localized message list follows the existing sync warning when Mail cannot confirm freshness. The warning still identifies the affected account and tells the model to check the server before treating an email as an action for today.
