import { runSessionCommand, type BrowserSessionCommand } from '../../../../../src/host/services/infra/browser/browserSessionCommands';
import type { BrowserService } from '../../../../../src/host/services/infra/browserService';

export function dispatchSessionCommand(this: unknown, command: BrowserSessionCommand) {
  const browser = this as BrowserService;
  const unused = (): never => { throw new Error('Unexpected non-Jev operation'); };
  return runSessionCommand({
    browser,
    jevClick: ref => browser.clickTargetRef(ref),
    jevType: (ref, text) => browser.typeTargetRef(ref, text),
    tabs: new Map(),
    context: unused,
    ensureBrowser: unused,
    emitSessionChanged: unused,
  }, command);
}
