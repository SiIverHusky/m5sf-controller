import { useCallback, useEffect, useRef, useState } from 'react';
import { StampFlyBle } from './lib/ble';
import {
  FLIGHT_FLAG_ANGLE_MODE,
  FLIGHT_FLAG_ARMED,
  FLIGHT_FLAG_AUTO_ALTITUDE,
  FLIGHT_FLAG_DEADMAN,
  FLIGHT_FLAG_ESTOP,
  FLIGHT_FLAG_OVER_G,
  FLIGHT_FLAG_UNDER_VOLTAGE,
  FLIGHT_MODES,
  encodeControl,
  type FlightTelemetry,
  type RawTelemetry,
} from './lib/protocol';
import { useKeyboardControls } from './hooks/useKeyboardControls';
import { VirtualJoystick } from './components/VirtualJoystick';

function controlErrorMessage(reason: unknown, fallback: string): string {
  const message = reason instanceof Error ? reason.message : fallback;
  if (/Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent) && /GATT|pair|NetworkError/i.test(message)) {
    return `${message} No PIN or OS pairing is required. On Linux, ensure Web Bluetooth is enabled and no other app is connected.`;
  }
  return message;
}

function fixed(value: number | undefined, digits = 2): string {
  return value === undefined ? '—' : value.toFixed(digits);
}

function vector(values: [number, number, number] | undefined, digits: number, unit: string): string {
  return values ? values.map((value) => value.toFixed(digits)).join(' / ') + ` ${unit}` : '—';
}

export default function App() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [estop, setEstop] = useState(true);
  const [controlMode, setControlMode] = useState<0 | 1>(0);
  const [altitudeMode, setAltitudeMode] = useState<4 | 5>(5);
  const [touchControlEnabled, setTouchControlEnabled] = useState(false);
  const [controlLandingLockout, setControlLandingLockout] = useState(false);
  const [flight, setFlight] = useState<FlightTelemetry | null>(null);
  const [raw, setRaw] = useState<RawTelemetry | null>(null);
  const [lastFlightAt, setLastFlightAt] = useState(0);
  const [lastRawAt, setLastRawAt] = useState(0);
  const armPulseRequested = useRef(false);
  const lastArmRequestAt = useRef(0);
  const flightMode = useRef(0);
  const controlSequence = useRef(0);
  const writeInFlight = useRef<Promise<void> | null>(null);
  const connectionGeneration = useRef(0);
  const stopping = useRef(true);
  const smoothAxes = useRef({ roll: 0, pitch: 0, yaw: 0, vertical: 0 });
  const manualThrottle = useRef(0);
  const touchAxes = useRef({ roll: 0, pitch: 0, yaw: 0, vertical: 0 });

  const bleRef = useRef<StampFlyBle | null>(null);
  if (!bleRef.current) {
    bleRef.current = new StampFlyBle({
      onConnectionChange: (value) => {
        connectionGeneration.current += 1;
        setConnected(value);
        if (!value) {
          stopping.current = true;
          setTouchControlEnabled(false);
          setControlLandingLockout(false);
          flightMode.current = 0;
          touchAxes.current = { roll: 0, pitch: 0, yaw: 0, vertical: 0 };
          manualThrottle.current = 0;
          setEstop(true);
          setFlight(null);
          setRaw(null);
          setLastFlightAt(0);
          setLastRawAt(0);
        }
      },
      onFlightTelemetry: (telemetry) => {
        flightMode.current = telemetry.mode;
        setFlight(telemetry);
        setLastFlightAt(Date.now());
      },
      onRawTelemetry: (telemetry) => {
        setRaw(telemetry);
        setLastRawAt(Date.now());
      },
    });
  }
  const ble = bleRef.current;
  const requestArm = () => {
    const now = performance.now();
    if (flightMode.current === 5) {
      setError('Auto-landing is in progress. Wait for PARKING before arming again.');
      return;
    }
    if (now - lastArmRequestAt.current < 500) return;
    lastArmRequestAt.current = now;
    armPulseRequested.current = true;
  };

  const emergencyStop = useCallback(async () => {
    stopping.current = true;
    setTouchControlEnabled(false);
    setControlLandingLockout(false);
    touchAxes.current = { roll: 0, pitch: 0, yaw: 0, vertical: 0 };
    manualThrottle.current = 0;
    setEstop(true);
    if (!ble.connected) return;
    const packet = encodeControl(
      {
        roll: 0,
        pitch: 0,
        yaw: 0,
        throttle: 0,
        arm: false,
        deadman: false,
        emergencyStop: true,
        controlMode,
        altitudeMode,
      },
      controlSequence.current++,
    );
    try {
      await ble.writeControl(packet, true);
    } catch (reason: unknown) {
      // Keep the connection alive so periodic emergency frames can retry.
      setError(controlErrorMessage(reason, 'Emergency-stop write failed.'));
    }
  }, [ble, controlMode, altitudeMode]);
  const { keys, deadman, armUntil, clear } = useKeyboardControls({
    onArmPulse: requestArm,
    onEmergencyStop: emergencyStop,
  });

  useEffect(() => () => ble.disconnect(), [ble]);

  useEffect(() => {
    if (!connected) {
      writeInFlight.current = null;
      clear();
      return;
    }

    const generation = connectionGeneration.current;
    const timer = window.setInterval(() => {
      const now = performance.now();
      if (armPulseRequested.current) {
        armPulseRequested.current = false;
        if ((!deadman.current && !touchControlEnabled) || estop || controlLandingLockout) {
          setError(touchControlEnabled
            ? 'Enable requires safety stop reset. Center the joysticks, then tap Arm / disarm.'
            : 'Arming needs safety stop reset and Space held, or touch control enabled.');
        } else {
          setError(null);
          armUntil.current = now + 250;
        }
      }

      const stopped = estop || stopping.current;
      if (!deadman.current && !touchControlEnabled && controlLandingLockout) {
        setControlLandingLockout(false);  // A fresh Space press or touch enable is required after landing lockout.
      }
      const active = (deadman.current || touchControlEnabled) && !stopped && !controlLandingLockout;
      const axes = smoothAxes.current;
      const limitAxis = (value: number) => Math.max(-1, Math.min(1, value));
      const targetRoll = active ? limitAxis(
        Number(keys.current.has('KeyD')) - Number(keys.current.has('KeyA')) + touchAxes.current.roll,
      ) : 0;
      const targetPitch = active ? limitAxis(
        Number(keys.current.has('KeyW')) - Number(keys.current.has('KeyS')) + touchAxes.current.pitch,
      ) : 0;
      const targetYaw = active ? limitAxis(
        Number(keys.current.has('ArrowRight')) - Number(keys.current.has('ArrowLeft')) + touchAxes.current.yaw,
      ) : 0;
      const targetVertical = active && altitudeMode === 4 ? limitAxis(
        Number(keys.current.has('ArrowUp')) - Number(keys.current.has('ArrowDown')) + touchAxes.current.vertical,
      ) : 0;
      const alpha = controlMode === 0 ? 0.2 : 0.35;
      axes.roll += (targetRoll - axes.roll) * alpha;
      axes.pitch += (targetPitch - axes.pitch) * alpha;
      axes.yaw += (targetYaw - axes.yaw) * alpha;
      axes.vertical += (targetVertical * 0.5 - axes.vertical) * alpha;

      if (!active) manualThrottle.current = 0;
      if (active && altitudeMode === 5) {
        const direction = Number(keys.current.has('ArrowUp')) - Number(keys.current.has('ArrowDown'));
        manualThrottle.current = Math.max(0, Math.min(1, manualThrottle.current + direction * 0.012));
      }

      const packet = encodeControl(
        {
          roll: axes.roll,
          pitch: axes.pitch,
          yaw: axes.yaw,
          throttle: altitudeMode === 4 ? axes.vertical : manualThrottle.current,
          arm: active && now < armUntil.current,
          deadman: active,
          emergencyStop: stopped,
          controlMode,
          altitudeMode,
        },
        controlSequence.current++,
      );

      // Never queue stale control writes. The next interval sends fresh state.
      if (writeInFlight.current) return;
      const write = ble.writeControl(packet, stopped);
      writeInFlight.current = write;
      void write
        .catch((reason: unknown) => {
          // A late failure from an obsolete connection must not disconnect its replacement.
          if (generation !== connectionGeneration.current) return;
          setError(controlErrorMessage(reason, 'Control write failed.'));
          stopping.current = true;
          setEstop(true);
          ble.disconnect();
        })
        .finally(() => {
          if (writeInFlight.current === write) writeInFlight.current = null;
        });
    }, 20);

    return () => window.clearInterval(timer);
  }, [connected, estop, touchControlEnabled, controlLandingLockout, controlMode, altitudeMode, ble, keys, deadman, armUntil, clear, emergencyStop]);

  const connect = async () => {
    setConnecting(true);
    setError(null);
    try {
      await ble.connect();
    } catch (reason: unknown) {
      setError(controlErrorMessage(reason, 'Could not connect to StampFly.'));
      ble.disconnect();
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    clear();
    let timeout = 0;
    try {
      await Promise.race([
        emergencyStop(),
        new Promise<void>((resolve) => {
          timeout = window.setTimeout(resolve, 300);
        }),
      ]);
    } finally {
      window.clearTimeout(timeout);
      ble.disconnect();
    }
  };

  const toggleTouchControl = () => {
    touchAxes.current = { roll: 0, pitch: 0, yaw: 0, vertical: 0 };
    manualThrottle.current = 0;
    armUntil.current = 0;
    setControlLandingLockout(touchControlEnabled); // Disabling touch lands even if Space remains held.
    setTouchControlEnabled(!touchControlEnabled);
    setError(null);
  };

  const changeAltitudeMode = (mode: 4 | 5) => {
    touchAxes.current = { roll: 0, pitch: 0, yaw: 0, vertical: 0 };
    smoothAxes.current = { roll: 0, pitch: 0, yaw: 0, vertical: 0 };
    manualThrottle.current = 0;
    armUntil.current = 0;
    setAltitudeMode(mode);
  };

  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [connected]);

  const supported = Boolean(navigator.bluetooth);
  const modeName = flight ? (FLIGHT_MODES[flight.mode] ?? `Unknown (${flight.mode})`) : '—';
  const telemetryLive = lastFlightAt > 0 && clock - lastFlightAt < 500;
  const rawLive = lastRawAt > 0 && clock - lastRawAt < 500;

  return (
    <main className="shell">
      <header className="hero">
        <div>
          <p className="eyebrow">M5 StampFly · Web Bluetooth</p>
          <h1>Flight deck</h1>
          <p className="subtitle">Dual-stick touch control, keyboard control, and live telemetry. No radio dongle required.</p>
        </div>
        <div className="connection-actions">
          <span className={`status-pill ${connected ? 'online' : ''}`}>
            <span className="status-dot" />{connected ? 'Connected' : 'Disconnected'}
          </span>
          {connected ? (
            <button className="secondary" onClick={() => { void disconnect(); }}>Disconnect</button>
          ) : (
            <button className="primary" disabled={!supported || connecting} onClick={connect}>
              {connecting ? 'Connecting…' : 'Connect StampFly'}
            </button>
          )}
        </div>
      </header>

      {!supported && (
        <section className="banner warning">
          Web Bluetooth is unavailable. Use Chrome or Edge on desktop or Android. Safari and Firefox are not supported.
          Localhost or HTTPS is required.
        </section>
      )}
      {error && <section className="banner error" role="alert">{error}</section>}

      <section className={`safety-panel ${estop ? 'stopped' : 'ready'}`}>
        <div>
          <p className="eyebrow">Safety interlock</p>
          <h2>{estop ? 'Emergency stop latched' : touchControlEnabled ? 'Touch controls enabled' : 'Controls enabled when Space is held'}</h2>
          <p>
            Emergency stop commands PARKING and immediate motor cutoff. Releasing Space or disabling touch control requests normal auto-landing.
            Losing valid commands for 250 ms also triggers the firmware failsafe.
          </p>
        </div>
        <div className="safety-actions">
          <button className="danger" onClick={() => { clear(); emergencyStop(); }}>Emergency stop <kbd>Esc</kbd></button>
          <button className="secondary" disabled={!connected || !estop} onClick={() => { stopping.current = false; setEstop(false); setError(null); }}>
            Reset safety stop
          </button>
        </div>
      </section>

      <div className="dashboard-grid">
        <section className="card controls-card">
          <div className="card-heading">
            <div><p className="eyebrow">Mode 2 · touch + keyboard</p><h2>Flight controls</h2></div>
            <button className="arm-button" disabled={!connected || estop || flight?.mode === 5} onClick={requestArm}>
              {flight?.mode === 5 ? 'Landing…' : 'Arm / disarm'} <kbd>R</kbd>
            </button>
          </div>
          <ol className="arm-steps">
            <li>Remove propellers for bench testing. Reset safety stop.</li>
            <li>For touch: enable touch control, center the sticks, then tap Arm. For keyboard: hold <kbd>Space</kbd> and tap <kbd>R</kbd>.</li>
            <li>Tap Arm again for normal auto-landing. Emergency stop always cuts motors immediately.</li>
          </ol>
          <div className="touch-toolbar">
            <button
              className={`touch-enable ${touchControlEnabled ? 'active' : ''}`}
              disabled={!connected || estop}
              onClick={toggleTouchControl}
            >
              {touchControlEnabled ? 'Disable touch control' : 'Enable touch control'}
            </button>
            <span>Touch stays enabled until you disable it, disconnect, or stop.</span>
          </div>
          <div className="joystick-grid">
            <VirtualJoystick
              key={`left-${altitudeMode}`}
              label="Left stick"
              xLabel="Yaw"
              yLabel={altitudeMode === 5 ? 'Throttle' : 'Vertical'}
              latchY={altitudeMode === 5}
              throttleDisplay={altitudeMode === 5}
              disabled={!connected || estop || !touchControlEnabled}
              onChange={({ x, y }) => {
                touchAxes.current.yaw = x;
                if (altitudeMode === 5) manualThrottle.current = (1 + y) / 2;
                else touchAxes.current.vertical = y;
              }}
            />
            <VirtualJoystick
              key={`right-${altitudeMode}`}
              label="Right stick"
              xLabel="Roll"
              yLabel="Pitch"
              disabled={!connected || estop || !touchControlEnabled}
              onChange={({ x, y }) => {
                touchAxes.current.roll = x;
                touchAxes.current.pitch = y;
              }}
            />
          </div>
          <p className="joystick-help">Drag with one or two fingers. Left: throttle / yaw. Right: pitch / roll. Throttle holds its position; other axes return to center.</p>
          <div className="key-grid">
            <div><span><kbd>W</kbd><kbd>S</kbd></span><p>Pitch forward / back</p></div>
            <div><span><kbd>A</kbd><kbd>D</kbd></span><p>Roll left / right</p></div>
            <div><span><kbd>←</kbd><kbd>→</kbd></span><p>Yaw left / right</p></div>
            <div><span><kbd>↑</kbd><kbd>↓</kbd></span><p>Throttle / vertical speed</p></div>
            <div><span><kbd>Space</kbd></span><p>Hold-to-control deadman</p></div>
            <div><span><kbd>Esc</kbd></span><p>Latched emergency stop</p></div>
          </div>
          <div className="selectors">
            <label>Attitude control
              <select value={controlMode} onChange={(event) => setControlMode(Number(event.target.value) as 0 | 1)}>
                <option value={0}>Angle — stabilized</option>
                <option value={1}>Rate — acrobatic</option>
              </select>
            </label>
            <label>Throttle control
              <select value={altitudeMode} onChange={(event) => changeAltitudeMode(Number(event.target.value) as 4 | 5)}>
                <option value={5}>Manual throttle</option>
                <option value={4}>Auto altitude</option>
              </select>
            </label>
          </div>
          <p className="fine-print">Commands stream at 50 Hz with sequence and CRC-16 validation. Browser tab blur stops control and latches emergency stop.</p>
        </section>

        <section className="card telemetry-card">
          <div className="card-heading">
            <div><p className="eyebrow">20 Hz notifications</p><h2>Flight telemetry</h2></div>
            <span className={`stream-state ${telemetryLive ? 'live' : ''}`}>{telemetryLive ? 'Live' : 'Waiting'}</span>
          </div>
          <div className="mode-display">
            <span>{modeName}</span>
            <strong className={flight && (flight.flags & FLIGHT_FLAG_ARMED) ? 'armed' : ''}>
              {flight && (flight.flags & FLIGHT_FLAG_ARMED) ? 'ARMED' : 'DISARMED'}
            </strong>
          </div>
          <div className="metrics">
            <div><span>Roll</span><strong>{fixed(flight?.roll)}°</strong></div>
            <div><span>Pitch</span><strong>{fixed(flight?.pitch)}°</strong></div>
            <div><span>Yaw</span><strong>{fixed(flight?.yaw)}°</strong></div>
            <div><span>Altitude</span><strong>{fixed(flight?.altitude, 3)} m</strong></div>
            <div><span>Battery</span><strong>{fixed(flight?.voltage)} V</strong></div>
            <div><span>Vertical speed</span><strong>{fixed(flight?.verticalSpeed, 3)} m/s</strong></div>
            <div><span>Command link age</span><strong>{flight ? `${flight.linkAgeMs} ms` : '—'}</strong></div>
            <div><span>Telemetry / control seq</span><strong>{flight ? `${flight.sequence} / ${flight.lastControlSequence}` : '—'}</strong></div>
          </div>
          {flight && (
            <div className="flag-row">
              <span className={flight.flags & FLIGHT_FLAG_UNDER_VOLTAGE ? 'flag bad' : 'flag'}>Low voltage</span>
              <span className={flight.flags & FLIGHT_FLAG_OVER_G ? 'flag bad' : 'flag'}>Over-G</span>
              <span className={flight.flags & FLIGHT_FLAG_ANGLE_MODE ? 'flag active' : 'flag'}>Angle</span>
              <span className={flight.flags & FLIGHT_FLAG_AUTO_ALTITUDE ? 'flag active' : 'flag'}>Auto altitude</span>
              <span className={flight.flags & FLIGHT_FLAG_DEADMAN ? 'flag active' : 'flag'}>Deadman</span>
              <span className={flight.flags & FLIGHT_FLAG_ESTOP ? 'flag bad' : 'flag'}>E-stop</span>
            </div>
          )}
        </section>

        <section className="card raw-card">
          <div className="card-heading">
            <div><p className="eyebrow">IMU + ranging</p><h2>Raw sensors</h2></div>
            <span className={`stream-state ${rawLive ? 'live' : ''}`}>{rawLive ? 'Live' : 'Waiting'}</span>
          </div>
          <div className="raw-grid">
            <div><span>Acceleration X / Y / Z</span><strong>{vector(raw?.acceleration, 3, 'g')}</strong></div>
            <div><span>Gyro X / Y / Z</span><strong>{vector(raw?.gyro, 1, '°/s')}</strong></div>
            <div><span>Downward range</span><strong>{raw ? `${raw.bottomRange} mm` : '—'}</strong></div>
            <div><span>Forward range</span><strong>{raw ? `${raw.frontRange} mm` : '—'}</strong></div>
          </div>
        </section>
      </div>

      <footer>Bench-test without propellers first. Verify arming, link-loss behavior, range, and motor response before flight.</footer>
    </main>
  );
}
