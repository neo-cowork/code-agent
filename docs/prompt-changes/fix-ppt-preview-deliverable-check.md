# Check packaged PPT steps against their own files

A packaged PPT step (`preview` writes three style images, `compose` writes the deck) is now checked against the files the host knows that step writes. The files the model drafted in its `delegate_task` call are no longer used for these steps, so a preview that produced its three images is reported as completed instead of failing for a missing deck.

In the wake of a completed preview the model receives the three sample images and is told that they are the only outputs of this step: show them, ask for the style once with `AskUserQuestion`, add no file links or paths, and do not report the deck as missing. That statement replaces the filename checklist other background wakes still carry. The reply ends with a compose link in the language of the interface. A failed preview shows no images and asks for no style.

Once the user picks a style the host ends the report turn and builds the deck from the compose link, then replies with the deck link itself, so the model is not asked to describe a file it has not seen.

When a wake turn calls a tool it cannot use, the refusal asks for the user's own language instead of reading it from the Chinese wake prompt.

After the merge with main the preview wake also ends with main's reply-language rule, which takes the reply language from the user's own message or the saved preference. The compose link keeps following the interface language, so the two can differ when the user writes in another language than the interface.
