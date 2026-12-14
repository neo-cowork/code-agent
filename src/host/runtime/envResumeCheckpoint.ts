import { isNativeRecoveryDescriptor, type NativeRecoveryDescriptor } from './nativeRecoveryHost';

/**
 * Model checkpoints stay inside the env-resume window: a kill during inference
 * must still re-park as env_blocked. The first tool checkpoint does not call this,
 * so a draft that already ran is not issued again.
 */
export function carriedEnvResumePending(
  state: unknown,
): Pick<NativeRecoveryDescriptor, 'envResumePending'> | undefined {
  if (!isNativeRecoveryDescriptor(state) || !state.envResumePending) return undefined;
  return { envResumePending: state.envResumePending };
}
