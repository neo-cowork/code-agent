import type { ComputerUseExpectationV1, ComputerUseStateViewV1 } from '../../shared/contract/desktop';

export function evaluateCuaExpectation(
  expectation: ComputerUseExpectationV1,
  predecessor: ComputerUseStateViewV1,
  candidate: ComputerUseStateViewV1,
): boolean | null {
  switch (expectation.kind) {
    case 'window_present':
      return predecessor.root.pid === candidate.root.pid
        && predecessor.root.windowId === candidate.root.windowId;
    case 'text_present': {
      const text = expectation.text?.toLocaleLowerCase();
      if (!text) return null;
      return candidate.elements.some((element) =>
        [element.label, element.value].some((value) => value?.toLocaleLowerCase().includes(text)));
    }
    case 'element_exists':
    case 'element_absent':
    case 'element_value_equals': {
      const ref = expectation.elementRef;
      if (!ref) return null;
      const source = predecessor.elements.find((element) => element.ref === ref);
      if (!source) return expectation.kind === 'element_absent';
      const matches = candidate.elements.filter((element) =>
        element.role === source.role && (!source.label || element.label === source.label));
      if (expectation.kind === 'element_exists') return matches.length > 0;
      if (expectation.kind === 'element_absent') return matches.length === 0;
      return matches.length === 1 && matches[0]?.value === expectation.value;
    }
  }
}
