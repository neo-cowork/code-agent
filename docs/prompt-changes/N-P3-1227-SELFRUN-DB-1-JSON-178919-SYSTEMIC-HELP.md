# FB-5435 · Neo account help

The development runtime discloses its source directory under the existing conditions. Limit its use to explicit Neo code and repair requests. For app usage, give visible steps and omit implementation details. The original transcript is unavailable, so this addresses a possible cause.

For sign-in and password recovery, the shared desktop and web turn rules give both sets of button labels, the signed-in prerequisite and the email verification sequence. Answer in the user's language without file tools. Other services and explicit code questions keep their usual handling. No changes to streaming, persistence, permissions or reply rendering.

Check the bilingual rule against renderer labels in accountHelpChatIntent.test.ts and the runtime conditions in runtimeModeBlock.test.ts. Dogfood acceptance must compare streamed, stored and reopened replies and confirm that requested paths survive.

Rework r1 expands when the same rule is sent. It covers Chinese reports of being unable to sign in to Neo and standalone Chinese or English password questions followed by a request for recovery steps. English verification and missing delivery phrases can contain “code”. A separate request for program code still excludes the rule. Unnamed recovery requests must still match the entire prompt so a trailing service name stays outside the flow.
