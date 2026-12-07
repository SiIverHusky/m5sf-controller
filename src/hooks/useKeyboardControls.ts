import { useCallback, useEffect, useRef } from 'react';

const FLIGHT_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

interface KeyboardEvents {
  onArmPulse: () => void;
  onEmergencyStop: () => void;
}

export function useKeyboardControls({ onArmPulse, onEmergencyStop }: KeyboardEvents) {
  const keys = useRef<Set<string>>(new Set());
  const deadman = useRef(false);
  const armUntil = useRef(0);
  const events = useRef({ onArmPulse, onEmergencyStop });
  events.current = { onArmPulse, onEmergencyStop };

  const clear = useCallback(() => {
    keys.current.clear();
    deadman.current = false;
    armUntil.current = 0;
  }, []);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.code === 'Escape') {
        event.preventDefault();
        clear();
        events.current.onEmergencyStop();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, select, textarea, button')) return;
      if (FLIGHT_KEYS.has(event.code) || event.code === 'Space') event.preventDefault();

      if (event.code === 'KeyR' && !event.repeat) {
        events.current.onArmPulse();
        return;
      }
      if (event.code === 'Space') deadman.current = true;
      if (FLIGHT_KEYS.has(event.code)) keys.current.add(event.code);
    };

    const keyUp = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const wasDeadman = deadman.current;

      // Always release state, even if focus moved to a form control while a key was held.
      keys.current.delete(event.code);
      if (event.code === 'Space') {
        deadman.current = false;
        armUntil.current = 0;
      }

      // Guard only native behavior, never state cleanup. Preserve Space-to-click on buttons.
      if (target?.matches('input, select, textarea')) return;
      if (target?.matches('button')) {
        if (event.code === 'Space' && !wasDeadman) return;
        if (event.code !== 'Space') return;
      }
      if (FLIGHT_KEYS.has(event.code) || event.code === 'Space') event.preventDefault();
    };

    const blur = () => {
      clear();
      events.current.onEmergencyStop();
    };

    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    const visibilityChange = () => {
      if (document.hidden) blur();
    };

    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibilityChange);
    return () => {
      clear();
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibilityChange);
    };
  }, [clear]);

  return { keys, deadman, armUntil, clear };
}
