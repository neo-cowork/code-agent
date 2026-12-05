import { useState } from 'react';
import { Button } from '../primitives/Button';
import type { getConnectorDeniedRecovery } from '../../utils/connectorDeniedRecovery';

export function ConnectorSystemSettingsButton({
  recovery,
}: {
  recovery: NonNullable<ReturnType<typeof getConnectorDeniedRecovery>>;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => {
          setFailed(false);
          void recovery.open().catch(() => setFailed(true));
        }}
      >
        {recovery.label}
      </Button>
      {failed && <span role="alert" className="block text-xs text-badge-danger">{recovery.unavailable}</span>}
    </>
  );
}
