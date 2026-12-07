# StampFly Web Bluetooth Controller

React + TypeScript browser controller for the `esp32-s3-devkitc-1-ble` firmware environment. Uses the browser's native Web Bluetooth API: no BLE dongle or native companion app.

## Run

```sh
npm install
npm run dev
```

Open the Vite URL in **Chrome or Edge on desktop or Android**. Web Bluetooth requires `localhost` or HTTPS and a user-initiated connection. Safari, Firefox, and iOS browsers do not support this workflow. Linux support is partial and may require the experimental Web Platform feature described below.

```sh
npm test       # protocol unit tests
npm run build  # production output in dist/
npm run preview
```

For LAN/mobile access, `npm run dev` already listens on all interfaces. Use the Caddy HTTPS proxy below; plain LAN HTTP is not a secure context for Web Bluetooth.

## LAN HTTPS with Caddy

`Caddyfile` proxies HTTPS and Vite HMR WebSockets to `127.0.0.1:5173`. In this workspace, Caddy 2 is installed at `../.tools/caddy`. Start it from `web-controller/` after Vite:

```sh
XDG_DATA_HOME="$PWD/.caddy" ../.tools/caddy run --config Caddyfile
```

On a device connected to the same LAN:

1. Download `http://192.168.1.118:8080/caddy-root.crt` and install it as a trusted CA certificate. On Android, use Settings → Security → Encryption & credentials → Install a certificate → CA certificate; menu names vary by version. Only install this development CA on devices you control.
2. Open **https://192.168.1.118:8443** in Chrome or Edge. Do not use the plain HTTP Vite address for Web Bluetooth.

Caddy uses a private local CA stored under `.caddy/`; the certificate endpoint exposes only its public root certificate. If the workstation's DHCP address changes, replace `192.168.1.118` in `Caddyfile` and restart Caddy; the existing trusted root CA remains valid.

## Deploy to Vercel

This directory is an independent Git repository and Vercel project root. `vercel.json` selects the Vite framework, runs `npm run build`, and publishes `dist/`. Import the repository into Vercel with the root directory set to `.`; no environment variables are required. Vercel's HTTPS URL provides the secure context required by Web Bluetooth on Android.

```sh
git add .
git commit -m "Deploy StampFly Web Bluetooth controller"
git remote add origin <your-repository-url>
git push -u origin main
```

## Connection and application authentication

**No PIN, OS pairing, or `bluetoothctl` step is required.** Select `StampFly-BLE` in the browser picker and connect.

The web app automatically performs an application-level challenge/response handshake before enabling controls. The firmware generates a fresh 16-byte random challenge for each connection; the app returns its HMAC-SHA-256 response using the application key shared by the firmware and web code. The browser then reads an explicit success acknowledgement. Control writes are rejected until that response succeeds.

This gates controls to clients implementing the StampFly web protocol, but the shared key is present in both source trees. It is **not** protection against a determined attacker who reads the source, actively interferes, or captures traffic. Without BLE pairing, control traffic has no link-layer encryption or MITM protection.

If `StampFly-BLE` does not appear in Chrome's Linux device picker, enable `chrome://flags/#enable-experimental-web-platform-features`, restart Chrome, and retry. Linux Web Bluetooth remains less complete than Android, ChromeOS, macOS, and Windows support.

## Flight controls

The mobile-friendly **Mode 2 dual joysticks** support simultaneous multi-touch input:

| Virtual stick | Horizontal | Vertical | Release behavior |
| --- | --- | --- | --- |
| Left | Yaw | Manual throttle, or vertical speed in auto-altitude mode | Yaw centers; manual throttle holds its position |
| Right | Roll | Pitch | Both axes spring to center |

Tap **Enable touch control** after resetting the safety stop. Touch control remains enabled while flying so the left throttle can hold its position; disabling it requests normal auto-landing even if Space is still held, and requires fresh control activation afterward. Center the sticks and tap **Arm / disarm** to arm. The same button requests auto-landing while flying, then remains disabled until landing completes. Changing throttle mode resets all stick and throttle commands.

Keyboard input remains available:

| Input | Action |
| --- | --- |
| W / S | Pitch forward / backward |
| A / D | Roll left / right |
| Left / Right arrows | Yaw left / right |
| Up / Down arrows | Manual throttle, or vertical-speed command in auto-altitude mode |
| Hold Space | Enable controls (deadman) |
| Tap R while holding Space | Arm from PARKING; request normal auto-landing while flying |
| Escape | Latched emergency stop; immediate motor cutoff through INIT/motor-stop, then recalibration |

Arming from PARKING requires centered roll/pitch/yaw and zero throttle. Keyboard throttle ramps while Up/Down is held; virtual throttle is set directly by left-stick height. Throttle resets whenever controls are disabled. Angle mode smooths stick inputs; Rate mode is intentionally more responsive. Flips are not exposed over BLE.

**Remove propellers for initial bench tests.** On narrow mobile screens, emergency stop remains fixed at the bottom of the viewport. Reset the safety stop, then either hold Space and tap R or enable touch control and tap Arm. Releasing Space or disabling touch control requests normal auto-landing rather than an in-air motor cutoff. Closing/losing the browser connection or losing valid commands for 250 ms invokes firmware failsafe behavior. Emergency stop enters the INIT motor-stop path during flight and auto-landing, then performs a fresh 800-sample gyro calibration before returning to PARKING. PARKING already stops motors, so repeated latched stop frames do not restart calibration. Emergency stop also leaves an INIT/AVERAGE sequence already in progress intact; motors remain disarmed while calibration completes.

## Protocol

Custom GATT service `9b3c0000-7f3d-4c6e-9e0f-6f1e2d3c4b5a`:

- `...0001...`: 20-byte control writes, browser target 50 Hz.
- `...0002...`: 20-byte flight telemetry notifications, 20 Hz.
- `...0003...`: 20-byte raw telemetry notifications, 20 Hz.
- `...0004...`: 16-byte authentication challenge reads and 32-byte HMAC-SHA-256 response writes.

Control frames carry an 8-bit sequence, explicit arm/deadman/emergency-stop flags, normalized signed axes, control modes, and CRC-16/CCITT (`0x1021`, initial `0xffff`). Firmware rejects malformed, duplicate, and old frames. All multi-byte fields are little-endian. See `src/lib/protocol.ts` and `../src/ble_rc.cpp`.

## Safety architecture

- GATT callbacks validate and stage complete commands; the normal 400 Hz flight loop commits them under a critical section.
- Only valid packets refresh the 250 ms link watchdog. GATT connection alone does not keep the drone armed.
- Control writes require a successful per-connection application HMAC challenge/response; telemetry remains readable without control permission. BLE pairing and link encryption are intentionally disabled.
- Stale or lost commands neutralize controls before existing flight failsafe logic runs; releasing deadman while flying requests AUTO_LANDING.
- Browser control and emergency-stop writes share one ordered GATT writer. Emergency stop requests an acknowledged GATT write when available, and intentional disconnect awaits that write.
- Flight mode changes, including emergency stop, run in normal flight-loop context rather than BLE callback context.
- Telemetry is snapshotted at 20 Hz and queued to a separate BLE task, keeping notification work out of the control loop.

Compilation and protocol tests do not replace range, interference, link-loss, motor-response, or supervised flight testing.
