import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export interface JoystickValue {
  x: number;
  y: number;
}

interface VirtualJoystickProps {
  label: string;
  xLabel: string;
  yLabel: string;
  onChange: (value: JoystickValue) => void;
  disabled?: boolean;
  /** Hold the vertical axis on release, as with a conventional RC throttle. */
  latchY?: boolean;
  /** Display vertical position as throttle (0% at the bottom, 100% at the top). */
  throttleDisplay?: boolean;
}

function clamp(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

export function VirtualJoystick({
  label,
  xLabel,
  yLabel,
  onChange,
  disabled = false,
  latchY = false,
  throttleDisplay = false,
}: VirtualJoystickProps) {
  const initialValue = (): JoystickValue => ({ x: 0, y: latchY ? -1 : 0 });
  const [displayValue, setDisplayValue] = useState<JoystickValue>(initialValue);
  const value = useRef<JoystickValue>(initialValue());
  const activePointer = useRef<number | null>(null);

  const update = (next: JoystickValue) => {
    value.current = next;
    setDisplayValue(next);
    onChange(next);
  };

  useEffect(() => {
    if (!disabled) return;
    activePointer.current = null;
    const reset = { x: 0, y: latchY ? -1 : 0 };
    value.current = reset;
    setDisplayValue(reset);
  }, [disabled, latchY]);

  const position = (event: ReactPointerEvent<HTMLDivElement>): JoystickValue => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const radius = Math.max(1, Math.min(bounds.width, bounds.height) / 2);
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    const x = clamp((event.clientX - centerX) / radius);
    const y = clamp((centerY - event.clientY) / radius);
    const magnitude = Math.hypot(x, y);
    return magnitude > 1 ? { x: x / magnitude, y: y / magnitude } : { x, y };
  };

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || activePointer.current !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    activePointer.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    update(position(event));
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || activePointer.current !== event.pointerId) return;
    event.preventDefault();
    update(position(event));
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointer.current !== event.pointerId) return;
    event.preventDefault();
    activePointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    update({ x: 0, y: latchY ? value.current.y : 0 });
  };

  const shownY = throttleDisplay ? (1 + displayValue.y) / 2 : displayValue.y;
  return (
    <div className={`joystick ${disabled ? 'disabled' : ''}`}>
      <div className="joystick-heading"><strong>{label}</strong><span>{latchY ? 'Throttle holds' : 'Springs to center'}</span></div>
      <div
        className="joystick-pad"
        aria-label={label}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      >
        <span className="axis-label axis-top">{yLabel} +</span>
        <span className="axis-label axis-bottom">{yLabel} −</span>
        <span className="axis-label axis-left">{xLabel} −</span>
        <span className="axis-label axis-right">{xLabel} +</span>
        <span className="joystick-cross horizontal" />
        <span className="joystick-cross vertical" />
        <span
          className="joystick-knob"
          style={{
            left: `calc(50% + ${displayValue.x * 32}%)`,
            top: `calc(50% - ${displayValue.y * 32}%)`,
          }}
        />
      </div>
      <div className="joystick-values" aria-live="off">
        <span>{xLabel} {Math.round(displayValue.x * 100)}%</span>
        <span>{yLabel} {Math.round(shownY * 100)}%</span>
      </div>
    </div>
  );
}
