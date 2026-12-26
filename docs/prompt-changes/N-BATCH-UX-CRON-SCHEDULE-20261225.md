# Host dates for local calendar queries

The environment now supplies the host date and weekday for 今天, 明天, 后天 and 大后天 after the timezone. Calendar-day offsets use the host date even when a scheduled report runs in another zone. The daily cache key is unchanged.

A standalone question about my agenda on one of those days can select the existing calendar read tool for that turn. Connector scope, readiness, consent and execution checks still apply. The question does not select calendar write tools.
A single-day calendar lookup without a desktop bridge keeps the requested local date in the localized failure sentence. It still forbids inferring an empty calendar.
