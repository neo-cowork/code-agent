# Reminder create timeout partial and uncertain outcomes

When `reminders_create` times out (`timeout` from AppleScript, excluding `awaiting_permission`):

- The tool now formats the AppleScript failure using write-timeout context (`timeoutContext: 'write'`), removing generic "Please try again later" / "请稍后重试" retry wording on timeouts.
- If the post-timeout `list_reminders` lookup finds an incomplete same-title reminder missing requested reminder time or notes (or with differing time/notes), the tool no longer claims `"Nothing was created."` or advises retrying once. Instead, it reports partial/unconfirmed creation in both `zh` and `en` (naming the list, title, and missing/differing fields) and instructs not to retry or create a duplicate.
- If the post-timeout lookup returns empty or finds no matching/partial item (below the truncation limit), the tool no longer claims `"Nothing was created."` or advises retrying once. Instead, it reports an uncertain outcome in both `zh` and `en` noting the write may still finish late, with no-blind-retry guidance.
- Receipt artifacts (`meta.artifact.name` and `meta.artifact.preview`) for partial/unconfirmed and empty-lookup uncertain outcomes now use localized unconfirmed (`创建提醒未确认` / `Reminder creation unconfirmed`) and uncertain (`创建提醒结果不确定` / `Reminder creation uncertain`) titles with matching previews rather than `"创建提醒失败"` / `"Could not create reminder"`. Confirmed failures and `awaiting_permission` flows keep their existing titles and handling.

No tool schema, permission policy, system prompt, or `awaiting_permission` flow changed.
