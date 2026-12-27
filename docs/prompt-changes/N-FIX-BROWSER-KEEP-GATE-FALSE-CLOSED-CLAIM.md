# Correct managed-browser keep claims without inferring closure

Apply the keep-claim repair only when recorded calls or browser session history support Neo ownership. Desktop control alone does not put a user window under Neo's browser lifecycle. In a mixed run, pass through claims that identify an external window and not the managed page. When several windows share one "still open", the claim passes only if every one of them is an external window. A finished sentence before them, such as "I checked the browser page and …", does not count as one of the windows. The outcome line of a background reply is judged only when the user gets to read it.

The repair now tells the model that Neo did not keep the window and cannot confirm whether it is open. If the page is still open and the user asked Neo to keep it, the existing keep action is still the next step; otherwise the model should offer to reopen it, without claiming it is closed.
