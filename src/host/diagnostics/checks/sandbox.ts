import { DOCTOR_FIX_CODES } from '../../../shared/constants/doctor';
import { OS_SANDBOX_DISABLED_DOCTOR_CODE, OS_SANDBOX_DOCTOR_ITEM_NAME } from '../../../shared/constants/sandbox';
import { probeOsSandbox } from '../../sandbox/probe';
import type { DoctorItem } from '../types';
import { doctorCopy } from '../i18n/doctorCopy';

export function checkOsSandbox(): DoctorItem {
  const probe = probeOsSandbox();
  const copy = doctorCopy().sandbox;
  const technology = probe.technology ? `${probe.technology}${probe.version ? ` ${probe.version}` : ''}` : probe.platform;
  if (probe.available && probe.enabled) {
    return {
      category: 'environment',
      name: OS_SANDBOX_DOCTOR_ITEM_NAME,
      status: 'pass',
      message: copy.on,
      details: copy.onDetails,
      rawDetails: [
        `available · ${technology}`,
        probe.writePolicy,
        probe.networkPolicy,
        `rollout: ${probe.rolloutModes.join(', ')}`,
      ].join('\n'),
    };
  }
  if (!probe.enabled) {
    return {
      category: 'environment',
      name: OS_SANDBOX_DOCTOR_ITEM_NAME,
      status: 'warn',
      code: OS_SANDBOX_DISABLED_DOCTOR_CODE,
      message: copy.off,
      details: copy.offDetails,
      rawDetails: `disabled by OS_SANDBOX_ENABLED=false\n${probe.installHint}`,
      suggestion: copy.offSuggestion,
      fix: { code: DOCTOR_FIX_CODES.OPEN_RUNTIME_HELP },
    };
  }
  return {
    category: 'environment',
    name: OS_SANDBOX_DOCTOR_ITEM_NAME,
    status: 'warn',
    message: copy.unavailable,
    details: copy.unavailableDetails,
    rawDetails: `unavailable · ${probe.error || probe.platform}\n${probe.installHint}`,
    suggestion: copy.unavailableSuggestion,
    fix: { code: DOCTOR_FIX_CODES.OPEN_RUNTIME_HELP },
  };
}
