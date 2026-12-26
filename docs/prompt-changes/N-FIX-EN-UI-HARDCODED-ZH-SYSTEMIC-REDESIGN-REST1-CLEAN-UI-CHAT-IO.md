# Chat actions follow the interface language

Spreadsheet actions (chart, pivot table, filter, and sort) and document paragraph actions now send their fixed instructions in the selected interface language. Chinese action messages retain their previous wording. The spreadsheet instructions keep data inside the same `<user-data>` fence, preserve sanitization of column names and sample values, and tell the model in either language to treat the enclosed text as data, not instructions. Document actions still use the existing locality formatter and paragraph anchors.

Prompt manager titles, descriptions, and categories are display metadata only. This change does not alter registered system prompts or overrides.
