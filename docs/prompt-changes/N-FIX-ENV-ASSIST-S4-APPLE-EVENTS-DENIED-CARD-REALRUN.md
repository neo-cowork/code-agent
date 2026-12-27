# Foreground tools after a macOS permission change

A foreground message matching Mail or Reminders now triggers a bounded passive status refresh if that enabled connector cached an authorization refusal. The existing tool filters can then include write tools such as mail_draft and reminders_create on the same chat's next request. Refusal, probe failure and an open permission dialog retain the existing restrictions. Tool schemas, instructions and approval requirements are unchanged.
