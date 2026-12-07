/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualJoystick, type JoystickValue } from './VirtualJoystick';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  Object.defineProperties(HTMLElement.prototype, {
    setPointerCapture: { configurable: true, value: vi.fn() },
    releasePointerCapture: { configurable: true, value: vi.fn() },
    hasPointerCapture: { configurable: true, value: vi.fn(() => true) },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, x: 0, y: 0,
    toJSON: () => ({}),
  }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'releasePointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture');
});

function pointer(target: Element, type: string, pointerId: number, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId, pointerType: 'touch', button: 0, clientX, clientY });
  act(() => target.dispatchEvent(event));
}

function pads() {
  return container.querySelectorAll<HTMLElement>('.joystick-pad');
}

describe('virtual dual joysticks', () => {
  it('tracks two fingers independently and releases only the spring axes', () => {
    const left = vi.fn<(value: JoystickValue) => void>();
    const right = vi.fn<(value: JoystickValue) => void>();
    act(() => root.render(<>
      <VirtualJoystick label="Left stick" xLabel="Yaw" yLabel="Throttle" latchY onChange={left} />
      <VirtualJoystick label="Right stick" xLabel="Roll" yLabel="Pitch" onChange={right} />
    </>));
    const [leftPad, rightPad] = pads();

    pointer(leftPad, 'pointerdown', 1, 100, 100);
    pointer(rightPad, 'pointerdown', 2, 100, 100);
    pointer(leftPad, 'pointermove', 1, 100, 0);
    pointer(rightPad, 'pointermove', 2, 200, 0);
    expect(left).toHaveBeenLastCalledWith({ x: 0, y: 1 });
    expect(right.mock.lastCall?.[0].x).toBeCloseTo(Math.SQRT1_2);
    expect(right.mock.lastCall?.[0].y).toBeCloseTo(Math.SQRT1_2);

    pointer(leftPad, 'pointerup', 1, 100, 0);
    pointer(rightPad, 'pointercancel', 2, 200, 0);
    expect(left).toHaveBeenLastCalledWith({ x: 0, y: 1 }); // Yaw centers; throttle remains at 100%.
    expect(right).toHaveBeenLastCalledWith({ x: 0, y: 0 });
  });

  it('displays throttle from bottom to top and resets when disabled', () => {
    const onChange = vi.fn();
    act(() => root.render(
      <VirtualJoystick label="Left stick" xLabel="Yaw" yLabel="Throttle" latchY throttleDisplay onChange={onChange} />,
    ));
    const pad = pads()[0];
    expect(container.querySelector('.joystick-values')?.textContent).toContain('Throttle 0%');

    pointer(pad, 'pointerdown', 1, 100, 0);
    pointer(pad, 'pointerup', 1, 100, 0);
    expect(container.querySelector('.joystick-values')?.textContent).toContain('Throttle 100%');

    act(() => root.render(
      <VirtualJoystick label="Left stick" xLabel="Yaw" yLabel="Throttle" latchY throttleDisplay disabled onChange={onChange} />,
    ));
    expect(container.querySelector('.joystick-values')?.textContent).toContain('Throttle 0%');
  });
});
