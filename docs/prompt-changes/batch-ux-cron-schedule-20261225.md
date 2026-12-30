# Calendar lookup after connector intent integration

The host supplies a stable local calendar date and weekday for each of 今天, 明天, 后天 and 大后天. The longest term comes first to prevent interpreting 大后天 as 后天. These anchors follow the host calendar even for a scheduled clock in another zone.

A standalone personal agenda question can select the calendar read tool on the current turn. An explicit negative calendar signal or a narrower connector selection still excludes it. Other turns keep the existing topic and correction rules. An unavailable desktop bridge reports the requested date without inferring an empty calendar.
