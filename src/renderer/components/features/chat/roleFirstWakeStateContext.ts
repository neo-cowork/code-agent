import { createContext } from 'react';
import type { RoleFirstWakeSnapshot } from '@shared/contract/roleAssets';

// The two cards in one expert thread share the progress of the existing poll.
export const RoleFirstWakeStateContext = createContext<RoleFirstWakeSnapshot['state'] | undefined>(undefined);
