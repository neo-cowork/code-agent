import React from 'react';
import { CONNECTOR_WRITE_TARGET } from '@shared/constants';
import type { ConnectorWriteChange, ConnectorWriteTarget } from '@shared/contract/connectorWriteTarget';
import { useI18n } from '../../hooks/useI18n';
import { useScrollEdgeFade } from '../../hooks/useScrollEdgeFade';
import { connectorWriteTargetCopy } from '../../i18n/connectorWriteTarget';
import { interpolatePlural } from '../../i18n/interpolate';

// Names and values are document content written by anyone. <bdi> keeps their direction from
// reordering the words around them; the host has already stripped controls, capped and redacted them.

function ChangeRow({ change }: { change: ConnectorWriteChange }) {
  const { language } = useI18n();
  const copy = connectorWriteTargetCopy[language];
  const omitted = change.valueOmittedChars ?? 0;
  const what = change.value
    ? null
    : change.value === '' ? (omitted > 0 ? interpolatePlural(copy.invisible, omitted) : copy.empty)
      : change.kind === 'value' ? copy.unstated : copy.kinds[change.kind];
  return (
    <li className="break-words" data-testid="connector-write-change">
      <span className="font-mono text-zinc-200">{change.range}</span>
      {' → '}
      {what ?? <bdi className="whitespace-pre-wrap text-zinc-100">{change.value}</bdi>}
      {change.value && omitted > 0 ? interpolatePlural(copy.characters, omitted) : null}
    </li>
  );
}

function TargetRow({ label, template, value, testId }: { label: string; template: string; value?: string; testId: string }) {
  const [before, after = ''] = template.split('{value}');
  return (
    <p className="break-words" data-testid={testId}>
      <span className="text-zinc-400">{label}</span>{'  '}
      {before}{value !== undefined && <bdi className="text-zinc-100">{value}</bdi>}{after}
    </p>
  );
}

/** Card face, above the buttons. Bounded height: long content scrolls here instead of pushing the buttons away. */
export function ConnectorWriteTargetFace({ target }: { target: ConnectorWriteTarget }) {
  const { language } = useI18n();
  const setFade = useScrollEdgeFade();
  const copy = connectorWriteTargetCopy[language];
  const { document, sheet, changes } = target;
  const below = Math.max(0, changes.length - CONNECTOR_WRITE_TARGET.FACE_CHANGES);
  const file = document.name !== undefined ? { template: '{value}', value: document.name }
    : document.link !== undefined ? { template: copy.documentUnnamedLink.replace('{link}', '{value}'), value: document.link }
    : document.idEnding !== undefined ? { template: copy.documentUnnamedId.replace('{ending}', '{value}'), value: document.idEnding }
    : { template: copy.documentMissing };
  const sheetLine = sheet.name !== undefined ? { template: '{value}', value: sheet.name }
    : sheet.id !== undefined ? { template: copy.sheetUnnamed.replace('{id}', '{value}'), value: sheet.id }
    : { template: copy.sheetMissing };
  return (
    <div
      ref={setFade}
      className="chat-scroll-fade max-h-[26vh] space-y-1 overflow-y-auto text-xs leading-5 text-zinc-300"
      data-testid="connector-write-target"
    >
      <TargetRow label={copy.document} testId="connector-write-document" {...file} />
      <TargetRow label={copy.sheet} testId="connector-write-sheet" {...sheetLine} />
      <p className="text-zinc-400" data-testid="connector-write-total">
        {interpolatePlural(copy.changes, changes.length + target.changesNotIncluded)}
      </p>
      <ul className="space-y-0.5">
        {changes.slice(0, CONNECTOR_WRITE_TARGET.FACE_CHANGES).map((change, index) => <ChangeRow key={index} change={change} />)}
      </ul>
      {below > 0 && <p className="text-zinc-400">{interpolatePlural(copy.moreBelow, below)}</p>}
    </div>
  );
}

/** The rest of the listed changes, inside the card's scrollable details. */
export function ConnectorWriteTargetMore({ target }: { target: ConnectorWriteTarget }) {
  const { language } = useI18n();
  const copy = connectorWriteTargetCopy[language];
  const rest = target.changes.slice(CONNECTOR_WRITE_TARGET.FACE_CHANGES);
  if (rest.length === 0 && target.changesNotIncluded === 0) return null;
  return (
    <div className="space-y-1 text-xs leading-5 text-zinc-300" data-testid="connector-write-more">
      <ul className="space-y-0.5">{rest.map((change, index) => <ChangeRow key={index} change={change} />)}</ul>
      {target.changesNotIncluded > 0 && (
        <p className="text-zinc-400">{interpolatePlural(copy.moreHidden, target.changesNotIncluded)}</p>
      )}
    </div>
  );
}
