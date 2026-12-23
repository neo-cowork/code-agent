import { TEAM_CHECK_GRAPH_INVALID } from '@shared/constants/teamCheck';

/** Saving and launching a team report a broken review pairing by code; show the user what it means instead. */
export function teamRecipeErrorText(message: string, checkGraphInvalid: string): string {
  return message.replaceAll(TEAM_CHECK_GRAPH_INVALID, checkGraphInvalid);
}
