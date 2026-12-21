// ============================================================================
// MCPOAuthConsentModal - Confirm MCP OAuth browser authorization
// ============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { MCPOAuthConsentRequest, MCPOAuthConsentResponse } from '@shared/contract';
import { INTERACTION_TIMEOUTS } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc';
import { Modal, ModalFooter } from './primitives/Modal';
import type { Translations } from '../i18n';
import { useI18n } from '../hooks/useI18n';
import { createLogger } from '../utils/logger';
import ipcService from '../services/ipcService';

const logger = createLogger('MCPOAuthConsentModal');

interface Props {
  request: MCPOAuthConsentRequest;
  onClose: () => void;
}

type ConsentAction = MCPOAuthConsentResponse['action'];

function lookup(map: Record<string, string>, key: string | undefined) {
  return key && Object.hasOwn(map, key) ? map[key] : undefined;
}

function consentValues(request: MCPOAuthConsentRequest, copy: Translations['settings']['mcp']['oauthConsent']) {
  const source = request.kind === 'connector'
    ? lookup(copy.actions, request.configSource) ?? copy.otherAction
    : lookup(copy.sources, request.configSource) ?? copy.otherSource;
  const known = new Set<string>();
  let hasUnknown = false;
  for (const token of request.scope.match(/\S+/g) ?? []) {
    const phrase = lookup(copy.scopes, token);
    if (phrase) known.add(phrase);
    else hasUnknown = true;
  }
  const permissions = [...known];
  if (hasUnknown) {
    permissions.push(copy.otherPermissions);
  }
  const { redirectHost } = request;
  const isLoopback = /^(?:127\.0\.0\.1|localhost|::1|\[::1\])(?::\d+)?$/i.test(redirectHost);
  return {
    source,
    redirectHost: isLoopback ? copy.thisComputer.replace('{host}', redirectHost) : redirectHost,
    scope: permissions.join(copy.separator) || copy.defaultAccess,
  };
}

export const MCPOAuthConsentModal: React.FC<Props> = ({ request, onClose }) => {
  const { t } = useI18n();
  const text = request.kind === 'connector'
    ? t.settings.saasConnectors.oauthConsent
    : t.settings.mcp.oauthConsent;
  const [submitting, setSubmitting] = useState(false);

  const { source, scope, redirectHost } = consentValues(request, t.settings.mcp.oauthConsent);
  const rows = [
    [text.fields.serverName, request.serverName],
    [text.fields.serverUrl, request.serverUrl],
    [text.fields.configSource, source],
    [text.fields.scope, scope],
    [text.fields.authorizationServer, request.authorizationServer],
    [text.fields.redirectHost, redirectHost],
  ] as const;

  const sendResponse = useCallback(async (action: ConsentAction) => {
    if (submitting) return;
    setSubmitting(true);

    const response: MCPOAuthConsentResponse = {
      requestId: request.requestId,
      action,
    };

    try {
      await ipcService.invoke(IPC_CHANNELS.MCP_OAUTH_CONSENT_RESPONSE, response);
      onClose();
    } catch (error) {
      setSubmitting(false);
      logger.error('Failed to submit MCP OAuth consent response', error);
    }
  }, [onClose, request.requestId, submitting]);

  useEffect(() => {
    if (request.kind !== 'connector' || submitting) return undefined;
    const timer = window.setTimeout(() => {
      void sendResponse('timeout');
    }, INTERACTION_TIMEOUTS.CONNECTOR_OAUTH_CONSENT);
    return () => window.clearTimeout(timer);
  }, [request.kind, sendResponse, submitting]);

  return (
    <Modal
      isOpen={true}
      onClose={() => void sendResponse('decline')}
      size="lg"
      title={text.title}
      headerBgClass="bg-emerald-500/10"
      headerIcon={<ShieldCheck className="w-5 h-5 text-badge-success" />}
      footer={
        <ModalFooter
          cancelText={text.decline}
          confirmText={text.authorize}
          onCancel={() => void sendResponse('decline')}
          onConfirm={() => void sendResponse('authorize')}
          confirmColorClass="bg-emerald-600 hover:bg-emerald-500"
          confirmDisabled={submitting}
        />
      }
    >
      <div className="space-y-4 max-h-[60vh] overflow-y-auto -mx-6 px-6">
        <p className="text-sm text-zinc-300">{text.description}</p>

        <dl className="divide-y divide-zinc-800 rounded-lg border border-zinc-800 overflow-hidden">
          {rows.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[9rem_1fr] gap-3 px-3 py-2.5 text-sm">
              <dt className="text-zinc-400">{label}</dt>
              <dd className="min-w-0 break-all text-zinc-100">
                {value && value.trim().length > 0 ? value : text.emptyValue}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Modal>
  );
};
