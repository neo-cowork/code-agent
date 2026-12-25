import type { ProgrammaticDeclaration } from '../../../protocol/tools';
import { runCodeDeclaration } from '../../programmaticDeclaration';

/**
 * The executable schema is the host declaration itself, never a copy. The request plan
 * and the nested binding recognise a program by this object's identity: a copy would
 * bind no children and hold the workspace lock for its whole run.
 */
export const runCodeSchema: ProgrammaticDeclaration = runCodeDeclaration;
