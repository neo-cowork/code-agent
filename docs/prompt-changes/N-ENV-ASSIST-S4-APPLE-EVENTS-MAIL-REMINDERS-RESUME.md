# Mail and Reminders permission continuation

After macOS grants Automation access, Neo can replay a parked Mail or Reminders read once. If it still needs in-app approval, the original call receives a `not run` result and the model is asked to reissue the same arguments once through ordinary approval. A parked write receives a `not run` result instead of being replayed; the reissued write requires fresh confirmation. The existing Mail draft path is unchanged.

If the user declines the system request, the model is told which step did not run and not to ask again. A Reminders data refusal points to Privacy & Security > Reminders, not Automation. No system prompt, tool description, input schema, or provider-request assembly changes.
