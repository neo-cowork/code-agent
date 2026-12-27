// 侧栏行尾的就地操作（停止、暂停）：做的时候不能重复点，没成功就在这一行说明，不让用户以为已经停了。
// 提示占满整行，外层行需要 flex-wrap。
import React, { useState } from 'react';
import { Button } from '../primitives';

export const SidePanelRowAction: React.FC<{
  /** 返回 false 或抛错都算没成功 */
  run: () => Promise<boolean>;
  failedText: string;
  label: string;
  ariaLabel: string;
  variant: 'danger' | 'secondary';
  icon?: React.ReactNode;
  testId: string;
}> = ({ run, failedText, label, ariaLabel, variant, icon, testId }) => {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const onClick = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setFailed(!(await run()));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size="sm"
        className="shrink-0 !px-2 !py-1 text-[11px]"
        leftIcon={icon}
        aria-label={ariaLabel}
        disabled={busy}
        onClick={() => { void onClick(); }}
        data-testid={testId}
      >
        {label}
      </Button>
      {failed ? (
        <div className="basis-full text-[11px] text-badge-warning" role="alert" data-testid={`${testId}-failed`}>
          {failedText}
        </div>
      ) : null}
    </>
  );
};
