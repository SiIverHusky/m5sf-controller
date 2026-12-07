/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardControls } from './useKeyboardControls';

let root: Root;
let container: HTMLDivElement;
let controls: ReturnType<typeof useKeyboardControls>;

function Harness({ onEmergencyStop }: { onEmergencyStop: () => void }) {
  controls = useKeyboardControls({ onArmPulse: vi.fn(), onEmergencyStop });
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function key(target: EventTarget, type: 'keydown' | 'keyup', code: string): KeyboardEvent {
  const event = new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('keyboard safety controls', () => {
  it('preserves native Space activation on a focused emergency-stop button', () => {
    const stop = vi.fn();
    act(() => root.render(<Harness onEmergencyStop={stop} />));
    const button = document.createElement('button');
    button.addEventListener('click', stop);
    document.body.append(button);
    button.focus();

    const down = key(button, 'keydown', 'Space');
    const up = key(button, 'keyup', 'Space');
    act(() => button.click()); // jsdom does not synthesize the browser's native Space click.

    expect(down.defaultPrevented).toBe(false);
    expect(up.defaultPrevented).toBe(false);
    expect(controls.deadman.current).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
    button.remove();
  });

  it('clears held movement and deadman when keyup targets a focused select', () => {
    act(() => root.render(<Harness onEmergencyStop={vi.fn()} />));
    const select = document.createElement('select');
    document.body.append(select);

    act(() => {
      key(document.body, 'keydown', 'Space');
      key(document.body, 'keydown', 'KeyW');
    });
    select.focus();
    const spaceUp = key(select, 'keyup', 'Space');
    const pitchUp = key(select, 'keyup', 'KeyW');

    expect(controls.deadman.current).toBe(false);
    expect(controls.keys.current.has('KeyW')).toBe(false);
    expect(spaceUp.defaultPrevented).toBe(false);
    expect(pitchUp.defaultPrevented).toBe(false);
    select.remove();
  });

  it('releases deadman and suppresses a click if Space began outside the button', () => {
    act(() => root.render(<Harness onEmergencyStop={vi.fn()} />));
    const button = document.createElement('button');
    document.body.append(button);

    act(() => key(document.body, 'keydown', 'Space'));
    expect(controls.deadman.current).toBe(true);
    button.focus();
    const up = key(button, 'keyup', 'Space');

    expect(up.defaultPrevented).toBe(true);
    expect(controls.deadman.current).toBe(false);
    button.remove();
  });
});
