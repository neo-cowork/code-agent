# Stored connector errors in chat history

There is no model-visible change. The host still sends the same connector instructions and stores the same result. The renderer extracts the quoted sentence from older failures when loading history. Mail Automation denials keep the localized System Settings headline. The existing display cleaner uses the same reader.

Regression coverage lives in tests/renderer/components/storedConnectorFailure.test.tsx and tests/unit/tools/connectorReconnect.dispatch.test.ts.
