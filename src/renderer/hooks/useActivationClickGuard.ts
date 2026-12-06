import { useEffect, useRef } from 'react';
import { INTERACTION_TIMEOUTS } from '@shared/constants';

export function useActivationClickGuard() {
  const activationClick = useRef<MouseEvent | null>(null);

  useEffect(() => {
    let focusedAt = -Infinity;
    let pointerDown = false;
    let activationPointer = false;

    const onFocus = () => {
      focusedAt = performance.now();
      if (pointerDown) activationPointer = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerDown = true;
      activationPointer = !document.hasFocus()
        || performance.now() - focusedAt <= INTERACTION_TIMEOUTS.ACTIVATION_CLICK_GUARD;
    };
    const onPointerCancel = () => {
      pointerDown = false;
    };
    const onClick = (event: MouseEvent) => {
      // Keyboard and accessibility actions can dispatch a click without a pointer gesture.
      if (event.detail === 0) return;
      if (pointerDown && activationPointer) {
        activationClick.current = event;
        // Consume the activation gesture so a quick second click can proceed.
        focusedAt = -Infinity;
      }
      pointerDown = false;
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('click', onClick, true);
    };
  }, []);

  return (event: MouseEvent) => activationClick.current === event;
}
