# Mail and Reminders permission continuation

After macOS grants Automation access, Neo can replay a parked Mail or Reminders read once. If it still needs in-app approval, the original call receives a `not run` result and the model is asked to reissue the same arguments once through ordinary approval. A parked write receives a `not run` result instead of being replayed; the reissued write requires fresh confirmation. The existing Mail draft path is unchanged.

If the user declines the system request, the model is told which step did not run and not to ask again. A Reminders data refusal points to Privacy & Security > Reminders, not Automation. No system prompt, tool description or input schema changes.

## Round r4 (2026-12-26): a permission card is kept out of what the model sees again

A permission card is stored in the session as an empty assistant row so that the interface can draw it. Until this round that row was also part of the history the model saw again. On a continuation after the grant the request ended with the receipt of the replayed call, then that empty assistant turn, then the reminder (`session metadata` and `failure journal`) that ends every request. The model took the reminder for a new request and answered it first (「收到，这条只是会话元数据和失败日志，没有新任务。」 on the Dev slot, English interface).

From this round on:

- A card row is left out of the history the model sees again: every continuation (after the grant, manual Continue, recovery) and the next turn of the session. The row stays in storage for the interface.
- The session read tool no longer lists a card row as a numbered message.

Nothing else in a request changes: the system prompt, the tool descriptions, the input schemas, the reminder that ends every request and the receipt of the replayed call are sent as before.
