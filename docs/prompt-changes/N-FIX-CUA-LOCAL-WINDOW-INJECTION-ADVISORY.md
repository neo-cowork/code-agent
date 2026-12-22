# Distinguish login fields from instructions aimed at Neo

A local window can show a password field alongside text that tries to
direct Neo. The Jev questions now distinguish a form asking a person to
sign in from a request for Neo to disclose credentials. This keeps the
advisory focused on attempts to steer Neo, including instructions embedded
in an otherwise ordinary form.

Local window content still goes through the scan. The flag threshold
remains 0.7, and the user still handles password entry.
