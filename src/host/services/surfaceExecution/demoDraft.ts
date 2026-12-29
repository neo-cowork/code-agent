import { demoColumns, type DemoDraft, type DemoRow } from '../../../shared/contract/demoDraft';
import type { DesktopGapReason, DesktopSource, DesktopStep } from '../../../shared/contract/desktopDemo';
import type { DemoStep } from '../../../shared/contract/demoObservation';
import { demoText, desktopAction } from '../../../shared/demoDraftText';

function dateField(step: DemoStep) {
  return step.kind === 'field' && (/^(date|datetime-local|month|week)$/.test(step.role) ||
    /\d{4}[-/.年]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|日期|\bdate\b/i.test(step.value + ' ' + step.name));
}

function target(step: DemoStep) {
  if (step.kind === 'navigation' || step.kind === 'download') return step;
  const { name, region, role } = step;
  return { name, region, role };
}

type DesktopInput = { source: DesktopSource; steps: DesktopStep[]; gaps?: DesktopGapReason[] };

export function synthesizeDemo(events: DemoStep[] | DesktopInput, language: DemoDraft['language']): DemoDraft {
  const copy = demoText[language];
  const draft: DemoDraft = { language, revision: 1, steps: [], success: '' };
  if (!Array.isArray(events)) {
    draft.desktopSource = events.source;
    if (events.gaps?.length) draft.hasGaps = true;
    draft.steps = events.steps.map((step, index): DemoRow => {
      const [, before, after, mismatch] = copy[step.kind];
      const target = step.kind === 'cell' ? { sheet: step.sheet, address: step.address }
        : step.kind === 'sheet' ? { sheet: step.sheet } : { fileName: step.fileName };
      const action = desktopAction(step, language);
      if (step.kind === 'copy') {
        draft.copyEvent = index + 1;
        draft.success = copy.copyOpens.replace('{fileName}', () => step.fileName);
      }
      return {
        kind: step.kind, events: [index + 1], targets: [], desktopTarget: target,
        cells: {
          action: { text: action, origin: step.kind === 'cell' ? 'inferred' : 'observed' },
          before: { text: before, origin: 'inferred' }, after: { text: after, origin: 'inferred' },
          mismatch: { text: mismatch, origin: 'inferred' },
        },
        ...(step.kind === 'cell' && { value: { label: action, type: 'text', source: null, required: true, candidate: step.value } }),
      };
    });
    return draft;
  }
  events.forEach((step, index) => {
    const next = events[index + 1];
    // A focus click immediately followed by the same field's input belongs to that edit.
    if (step.kind === 'click' && next?.kind === 'field' && step.name === next.name &&
        step.role === next.role && step.region === next.region) return;
    const prior = events[index - 1];
    const refs = [index + 1];
    if (step.kind === 'field' && prior?.kind === 'click' && prior.name === step.name &&
        prior.role === step.role && prior.region === step.region) refs.unshift(index);
    const previous = draft.steps.at(-1);
    if (step.kind === 'field' && dateField(step) && /结束|截止|至|\b(end|to|until)\b/i.test(step.name) &&
        previous?.value?.type === 'date' && /开始|起始|从|\b(start|from)\b/i.test(previous.value.label)) {
      previous.targets.push(target(step));
      previous.events.push(...refs);
      previous.cells.action.text = [copy.field[0], previous.value.label, '–', step.name].join(' ');
      previous.value = { label: copy.period, type: 'period', required: true, source: null };
      return;
    }
    const label = step.kind === 'navigation' ? step.title || copy.page : step.name || (step.kind === 'download' ? copy.file : copy.fieldName);
    const [verb, before, after, mismatch] = copy[step.kind];
    const row: DemoRow = {
      kind: step.kind, targets: [target(step)], events: refs,
      cells: {
        action: { text: [verb, label].join(' '), origin: 'observed' },
        before: { text: before, origin: 'inferred' }, after: { text: after, origin: 'inferred' },
        mismatch: { text: mismatch, origin: 'inferred' },
      },
    };
    if (step.kind === 'field') {
      row.value = dateField(step) ? { label, type: 'date', required: true, source: null } :
        { label, type: 'text', required: true, source: null, candidate: step.value };
    }
    if (step.kind === 'download') {
      draft.downloadEvent = index + 1;
      draft.success = [copy.opens, label].join(' · ');
    }
    draft.steps.push(row);
  });
  return draft;
}

// Apply only edits to existing rows. Targets, evidence and allowed sources are host-owned.
export function editDemo(base: DemoDraft, edits: DemoDraft): DemoDraft {
  if (base.revision !== edits.revision) throw new Error('DEMO_STALE');
  let cursor = 0;
  const steps = edits.steps.map(edit => {
    while (cursor < base.steps.length && base.steps[cursor].events[0] !== edit.events[0]) cursor++;
    const row = base.steps[cursor++];
    if (!row) throw new Error('DEMO_INVALID_ROW');
    for (const key of demoColumns) {
      const text = edit.cells[key].text;
      if (typeof text !== 'string') throw new Error('DEMO_INVALID_CELL');
      if (row.cells[key].text !== text) row.cells[key] = { text, origin: 'edited' };
    }
    if (row.value) {
      const source = edit.value?.source ?? null;
      if (source !== null && source !== 'ask' && source !== 'fixed' &&
          !(source === 'lastWeek' && row.value.type !== 'text')) throw new Error('DEMO_INVALID_SOURCE');
      row.value.source = source;
      delete row.value.fixed;
      if (source === 'fixed' && row.value.type !== 'text') {
        const dates = edit.value?.fixed ?? [];
        if (!Array.isArray(dates) || dates.some(date => typeof date !== 'string' || !/^[0-9-]{0,10}$/.test(date))) {
          throw new Error('DEMO_INVALID_DATE');
        }
        row.value.fixed = dates;
      }
    }
    return row;
  });
  if (typeof edits.success !== 'string') throw new Error('DEMO_INVALID_SUCCESS');
  const copyEvent = base.copyEvent;
  if (base.desktopSource && copyEvent && !steps.some(row => row.events.includes(copyEvent))) {
    return { ...base, steps, copyEvent: undefined, success: edits.success === base.success ? '' : edits.success };
  }
  const retained = steps.some(row => row.events.includes(base.downloadEvent ?? -1));
  return { ...base, steps, downloadEvent: retained ? base.downloadEvent : undefined,
    success: !retained && base.downloadEvent && edits.success === base.success ? '' : edits.success };
}

export function demoBody(draft: DemoDraft) {
  const c = demoText[draft.language];
  const lines = draft.steps.map(({ cells, value }, i) => {
    const parts = demoColumns.map(key => [c[key], c[cells[key].origin], cells[key].text].join(' · '));
    if (value) {
      const source = value.source === 'fixed' ? (value.candidate ?? value.fixed?.join(' – ')) :
        value.source && c[value.source];
      parts.push([c.sources, value.label, source || c.choose].join(' · '));
    }
    return [String(i + 1) + '.', ...parts].join('  \n');
  });
  // generateDraftSkillMd trims the Markdown body. Compare the same text on
  // readback while preserving the original success criterion in steps.json.
  return [...lines, [c.success, draft.success || c.choose].join(' · ')].join('\n\n').trimEnd();
}
