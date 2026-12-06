import type { ComputerUseStateViewV1 } from '../../shared/contract/desktop';

export function uniqueDocumentArea(state: ComputerUseStateViewV1) {
  if (state.degraded) return undefined;
  const areas = state.elements.filter((element) => element.role === 'AXTextArea');
  return areas.length === 1 ? areas[0] : undefined;
}

export function appendDocumentLine(body: string, line: string): string {
  const terminal = /\r\n$|\r$|\n$/.exec(body)?.[0];
  const separator = terminal ?? /\r\n|\r|\n/.exec(body)?.[0] ?? '\n';
  return body + (body && !terminal ? separator : '') + line + (terminal ?? '');
}
