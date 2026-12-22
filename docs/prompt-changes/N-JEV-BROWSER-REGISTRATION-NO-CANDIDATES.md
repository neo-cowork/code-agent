# Browser registration checks

Browser and browser_action now share the execute_goal assertion schema.
It lists the supported kinds and shows how to specify an exact field value
and completion text together. This gives the model the field label and
needle keys needed to check a form after its controls disappear.

If every supplied assertion is invalid, the runtime extracts checks from
the task. A submitted field counts only with evidence from the run.
