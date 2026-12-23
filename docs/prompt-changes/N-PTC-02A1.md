# Session tool calls

No changes to tool declarations, prompts, activation or request assembly.
The legacy workflow host now carries its own cancellation signal into nested
execution. User hooks can deny or redirect calls before approval. An explicit
global output filter can replace text without retaining original evidence.
Program reads do not satisfy the model's read-before-edit requirement.
