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
        variant="primary"
        onClick={() => {
          setFailed(false);
          void recovery.open().catch(() => setFailed(true));
        }}
      >
        {recovery.label}
      </Button>
      {failed && <span role="alert" className="order-last block basis-full text-xs text-badge-danger">{recovery.unavailable}</span>}
    </>
  );
}
