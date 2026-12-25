# Native permissions: denied-card guidance

Calendar, Mail and Reminders can now show a dedicated denied card. The model is told to finish what it can, disclose the skipped part, and refer only to the Open System Settings button if present. When a parked tool is skipped after a fresh refusal, its recovered result explicitly records that it did not run instead of asking the model to retry or treating the outcome as unknown.

When the user was at the run, the failed result's metadata also carries `attendedRefusal` with the target (`calendar`, `mail` or `reminders`). The host reads it to decide how the run ends. It sits beside the notice that the stored tool message already contains, and adds no instruction for the model.
