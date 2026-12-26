# Desktop scroll amount states its unit

The `computer_use` schema gave `mutation.amount` no unit, so the model sent pixel distances (450–800) to a driver that counts wheel notches. The field now carries one sentence: wheel notches, not pixels, integer 1–50, default 3, about 120 pixels each. The type stays `number` because the executor would reject a fraction such as 2.6 before the host can round it.

Tool results change too. A converted amount is reported as the notches that were sent. A delivered scroll that changes nothing in the window now fails, says the view did not scroll, and tells the model to use what is shown instead of repeating the scroll or reporting it as done. When the host cannot compare the window, the result says so. No permission or operation changes.

A scroll that carries `expect: text_present` is now sent even when that text is already in the element list, because the list of a web page includes rows that are off screen. The result keeps `verification: preexisting` and reports the delivery as unverified.
