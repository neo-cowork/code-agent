# Photos permission verification

The model still receives the existing localized error and code from `photo_archive`.
The new tests distinguish an immediate refusal from an unanswered request and check
the records saved after a successful retry. No prompt, tool schema, permission
declaration, or user-facing message changed.
