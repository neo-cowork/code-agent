# Desktop goal fixture kit

For the B cases, prepare the expected full document independently of the observed
result. Save the live bound-window AX state as JSON immediately after the goal,
before saving the document or changing focus. Run
`node tests/fixtures/cua-desktop/verify-live-notes.mjs state.json expected-body.txt`.
The expected file must match the AX line endings and final newline exactly.

In a copy of the archived kit, run its existing focus check with fixture argument
`A` for both groups. The script's Finder checks run for either group. Run the
live-document verifier above for group B and keep both exit codes.

The task strings and window AX nodes come from the matching request and final
database captures in the archived JEV-CU-STEP-FOCUS rework kit. The JSON retains
the window subtree and excludes the attached system and application menus.
B7 and B9 use the AX body from their earlier zero-action captures. The replay
applies the actual driver arguments to that starting body with a selection at
the beginning. The expected body is declared independently in the test.

AR1 uses the archived Calculator window PNG without modification. Its starting
display and the AR2/AR3 display transitions are modeled from the recorded
progression in the DEVAPP rework report. AR2 and AR3 expose the modeled readout
through AX. A replay-generated state reference identifies each observation.

RR273 replays the realrun273 TextEdit A incident. Both tasks, the user request, the window root and the three-line body are copied unchanged from the archived records named under `provenance`. The first task was already cut off when it reached `execute_goal`. Child control frames were not recorded, so they are absent.
