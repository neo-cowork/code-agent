// Schema-only file (P0-7 方案 A — single source of truth)
// Pure type-only — does not pull legacy tool code at import time.
import type { UntrustedContentToolSchema } from '../../../protocol/tools';
import { browserJevStepDescriptionSuffix, withBrowserJevStepActionEnum } from '../../../../shared/constants/jevQuestions';

export const browserActionSchema: UntrustedContentToolSchema = {
  name: 'browser_action',
  get description() { return `Control a browser for web automation and testing (tabs, click/type, screenshots, DOM/a11y snapshots, forms, uploads/downloads, account state).

Routing: prefer web_fetch/search for plain reads; use browser_action for login/session, multi-page, or visual work. After mutations, refresh DOM/a11y evidence before claiming final state.
engine (ADR-041): optional auto|managed|relay (default auto). Explicit managed/relay never silent-switches. managed=Neo isolated browser; relay=user-attached Chrome tab.
Profile login reuse: list_profiles; import_profile_cookies recognizes the legacy userConfirmed signal but also requires a one-time Host approval bound to profile/domain scope; clear_cookies clears managed profile cookies. Never log cookie values.
User-operated pages: open a new page for the user with browser_action navigate and engine="managed", not a shell command or OS browser opener. If Neo must continue after the user acts (for example, read a price after sign-in), call wait_for_user, then get_dom_snapshot after Done and finish the remaining task; do not poll for login, ask for a chat reply or finish with keep_result_page. If opening the page is the whole task and Neo has no follow-up work, call keep_result_page and finish; do not call wait_for_user.
Keep-page requests: when the user says things like 把结果页留给我 / 别关窗口 / 我自己看 / leave it open for me, call keep_result_page (managed engine). Never tell the user the managed window is kept or still open unless keep_result_page succeeded; if it was refused or not called, say plainly the window is closed. On the relay engine keep_result_page is unavailable and the tab simply stays open in the user's own Chrome: say that, and do not claim it was closed. A successful keep_result_page is the deliverable. Afterwards, do not resubmit the form, fetch the page with shell commands, or copy or resize screenshots.
keep_result_page: call once the active page is the final result the user should take over — it closes every other tab and keeps this window open for the user after the run ends (not for relay/unattended runs or the shared personal profile).
wait_for_user {reason}: when only the user can do the next step in the page (captcha, sign-in, payment confirmation), call this instead of asking in chat and ending the turn. reason = one plain sentence in the user's language (<=120 chars, no URLs/paths/tool names/button names); it is shown to the user with a Done button. It blocks until they press Done, then call get_dom_snapshot before acting. On WAIT_FOR_USER_TIMEOUT end the turn with one plain sentence; do not retry.
storageState file path: export_storage_state / import_storage_state for CI/scripts.${browserJevStepDescriptionSuffix()}`; },
  outputSchema: { type: 'string' },
  get inputSchema() { return withBrowserJevStepActionEnum({
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [
          'launch', 'close', 'new_tab', 'close_tab', 'list_tabs', 'switch_tab',
          'navigate', 'back', 'forward', 'reload', 'set_viewport',
          'click', 'click_text', 'type', 'press_key', 'scroll', 'hover', 'drag',
          'get_dialog_state', 'handle_dialog', 'read_clipboard', 'write_clipboard',
          'screenshot', 'get_content', 'get_elements', 'get_dom_snapshot', 'get_a11y_snapshot',
          'get_workbench_state', 'get_account_state', 'export_storage_state', 'import_storage_state',
          'list_profiles', 'import_profile_cookies', 'clear_cookies',
          'wait_for_download', 'upload_file', 'wait', 'fill_form', 'get_logs',
          'keep_result_page', 'wait_for_user',
          'execute_goal',
        ],
        description: 'The browser action to perform',
      },
      url: {
        type: 'string',
        description: 'URL for navigate/new_tab actions',
      },
      selector: {
        type: 'string',
        description: 'CSS selector for element interactions. Prefer targetRef from get_dom_snapshot when available.',
      },
      targetRef: {
        type: ['object', 'string'],
        description: 'Short-lived target reference returned by get_dom_snapshot: pass the refId shown at the start of each get_dom_snapshot element line (the targetRef object form is also accepted), e.g. {"action":"click","targetRef":"<refId>"}.',
        additionalProperties: true,
      },
      destinationTargetRef: {
        type: ['object', 'string'],
        description: 'Fresh destination targetRef for drag (pass the refId from a get_dom_snapshot element line). Both drag endpoints must come from the same current DOM snapshot.',
        additionalProperties: true,
      },
      text: {
        type: 'string',
        description: 'Text to type or element text to click',
      },
      clipboardText: {
        type: 'string',
        description: 'Sensitive text for write_clipboard. It requires explicit approval and is redacted from traces, proof, and export.',
      },
      dialogAction: {
        type: 'string',
        enum: ['accept', 'dismiss'],
        description: 'Explicit action for a currently paused JavaScript dialog. Dialogs pause by default.',
      },
      dialogPromptText: {
        type: 'string',
        description: 'Sensitive prompt response used only with dialogAction=accept on a prompt dialog.',
      },
      key: {
        type: 'string',
        description: 'Key to press (Enter, Tab, Escape, ArrowDown, etc.)',
      },
      direction: {
        type: 'string',
        enum: ['up', 'down'],
        description: 'Scroll direction',
      },
      amount: {
        type: 'number',
        description: 'Scroll amount in pixels (default: 300)',
      },
      tabId: {
        type: 'string',
        description: 'Managed Browser tab reference. Relay never accepts native tab IDs.',
      },
      offset: {
        type: 'number',
        description: 'get_dom_snapshot only: index of the first interactive element to list (default 0). Use the offset from the "+K more elements" line to page.',
      },
      timeout: {
        type: 'number',
        description: 'Wait timeout in milliseconds (default: 5000)',
      },
      width: {
        type: 'number',
        description: 'Viewport width for set_viewport',
      },
      height: {
        type: 'number',
        description: 'Viewport height for set_viewport',
      },
      fullPage: {
        type: 'boolean',
        description: 'Capture full page screenshot (default: false)',
      },
      formData: {
        type: 'object',
        description: 'Form fields as {selector: value} pairs',
      },
      analyze: {
        type: 'boolean',
        description: 'Enable AI analysis for screenshot action (default: false)',
      },
      prompt: {
        type: 'string',
        description: 'Custom prompt for AI analysis',
      },
      storageStatePath: {
        type: 'string',
        description: 'Local path for import_storage_state/export_storage_state. Export creates an artifact path when omitted.',
      },
      uploadFilePath: {
        type: 'string',
        description: 'Local file path for upload_file. Every upload requires one-time approval for the exact normalized file; Relay also requires a fresh targetRef.',
      },
      secretRef: {
        type: 'string',
        description: 'Reference to a secret value for type actions, e.g. env:CODE_AGENT_BROWSER_SECRET_PASSWORD. Only env variables prefixed CODE_AGENT_BROWSER_SECRET_ are accepted, and each needs a companion <NAME>_ORIGINS variable (comma-separated exact origins such as https://github.com); typing is refused on any other origin. The secret value is never returned in output.',
      },
      engine: {
        type: 'string',
        enum: ['auto', 'managed', 'relay'],
        description:
          'ADR-041 browser engine. auto (default) routes by isolation/login intent; managed uses Neo isolated browser; relay drives an attached real Chrome tab. Explicit managed/relay never silently switches engines.',
      },
      relayDomainScopes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Exact HTTP(S) origins or hostnames the user may approve for a time-bounded Relay tab lease.',
      },
      relayActionScopes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Explicit browser actions the user may approve for the Relay tab lease; wildcards are rejected.',
      },
      relayLeaseTtlMs: {
        type: 'number',
        description: 'Requested Relay lease lifetime in milliseconds, capped at 30 minutes.',
      },
      source: {
        type: 'string',
        description: 'Browser profile source for list_profiles/import_profile_cookies (chrome, edge, brave, arc, …)',
      },
      profileId: {
        type: 'string',
        description: 'Browser profile id for import_profile_cookies (e.g. Default, Profile 1)',
      },
      domainAllowlist: {
        type: 'array',
        items: { type: 'string' },
        description: 'Required domain allowlist for import_profile_cookies. Provide at least one domain; an empty list is rejected.',
      },
      userConfirmed: {
        type: 'boolean',
        description: 'Legacy compatibility signal for import_profile_cookies. It cannot authorize import without a one-time Host permission bound to the exact profile/domain scope (ADR-041).',
      },
      reason: {
        type: 'string',
        description: 'wait_for_user only (required): one plain sentence in the user\'s language, at most 120 characters, saying what the user should do in the browser. Shown to the user as-is; no URLs, file paths, tool names or button names (the user already has a Done button; do not tell them to press anything).',
      },
      task: {
        type: 'string',
        description: 'Natural-language goal for execute_goal',
      },
      assertions: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: 'Optional frozen gold assertions for execute_goal',
      },
      jevBudgetUsd: {
        type: 'number',
        description: 'Optional per-task Jev USD budget for execute_goal',
      },
    },
    required: ['action'],
  }); },
  category: 'vision',
  permissionLevel: 'execute',
  readsUntrustedContent: 'block',
  readOnly: false,
  allowInPlanMode: false,
};
