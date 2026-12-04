# Desktop goal fixture kit

For the B cases, prepare the expected full document independently of the observed
result. Save the live bound-window AX state as JSON immediately after the goal,
before saving the document or changing focus. Run
`node tests/fixtures/cua-desktop/verify-live-notes.mjs state.json expected-body.txt`.
The expected file must match the AX line endings and final newline exactly.

In a copy of the archived kit, run its existing focus check with fixture argument
`A` for both groups. The script's Finder checks run for either group. Run the
live-document verifier above for group B and keep both exit codes.
