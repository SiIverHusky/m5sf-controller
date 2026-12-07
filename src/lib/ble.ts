import {
  APPLICATION_KEY,
  AUTH_SUCCESS,
  AUTH_UUID,
  CHALLENGE_SIZE,
  CONTROL_UUID,
  FLIGHT_UUID,
  RAW_UUID,
  RESPONSE_SIZE,
  SERVICE_UUID,
  decodeFlight,
  decodeRaw,
  type FlightTelemetry,
  type RawTelemetry,
} from './protocol';

async function bleStage<T>(stage: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (reason: unknown) {
    const detail = reason instanceof Error ? reason.message : String(reason);
    throw new Error(`${stage}: ${detail}`);
  }
}

interface BleEvents {
  onConnectionChange: (connected: boolean) => void;
  onFlightTelemetry: (telemetry: FlightTelemetry) => void;
  onRawTelemetry: (telemetry: RawTelemetry) => void;
}

export class StampFlyBle {
  private device: BluetoothDevice | null = null;
  private control: BluetoothRemoteGATTCharacteristic | null = null;
  private flight: BluetoothRemoteGATTCharacteristic | null = null;
  private raw: BluetoothRemoteGATTCharacteristic | null = null;
  private generation = 0;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(private readonly events: BleEvents) {}

  get connected(): boolean {
    return this.device?.gatt?.connected ?? false;
  }

  async connect(): Promise<void> {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is unavailable. Use Chrome or Edge on desktop or Android, over HTTPS or localhost.');
    }

    this.disconnect();
    const generation = this.generation;
    this.writeTail = Promise.resolve();
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }],
      optionalServices: [SERVICE_UUID],
    });
    if (generation !== this.generation) {
      device.gatt?.disconnect();
      throw new DOMException('Connection attempt cancelled.', 'AbortError');
    }

    this.device = device;
    device.addEventListener('gattserverdisconnected', this.handleDisconnect);
    const server = await bleStage('BLE GATT connection failed', () => device.gatt?.connect() ?? Promise.resolve(undefined));
    this.assertCurrent(generation, device);
    if (!server) throw new Error('No GATT server is available on this device.');

    const service = await bleStage('StampFly service discovery failed', () => server.getPrimaryService(SERVICE_UUID));
    this.assertCurrent(generation, device);
    // Serialize GATT discovery: Android Bluetooth stacks are less tolerant of
    // concurrent characteristic requests than desktop Chrome.
    const control = await bleStage('Control characteristic discovery failed', () => service.getCharacteristic(CONTROL_UUID));
    const flight = await bleStage('Flight characteristic discovery failed', () => service.getCharacteristic(FLIGHT_UUID));
    const raw = await bleStage('Raw characteristic discovery failed', () => service.getCharacteristic(RAW_UUID));
    const auth = await bleStage('Authentication characteristic discovery failed', () => service.getCharacteristic(AUTH_UUID));
    this.assertCurrent(generation, device);
    await this.authenticate(auth);
    this.assertCurrent(generation, device);
    this.control = control;
    this.flight = flight;
    this.raw = raw;

    flight.addEventListener('characteristicvaluechanged', this.handleFlight);
    raw.addEventListener('characteristicvaluechanged', this.handleRaw);
    // Start CCCD subscriptions one at a time for Android compatibility.
    await bleStage('Flight notification subscription failed', () => flight.startNotifications());
    await bleStage('Raw notification subscription failed', () => raw.startNotifications());
    this.assertCurrent(generation, device);
    this.events.onConnectionChange(true);
  }

  writeControl(packet: Uint8Array, reliable = false): Promise<void> {
    // Never silently downgrade an emergency frame to Write Without Response.
    reliable = reliable || (packet.length > 3 && (packet[3] & (1 << 2)) !== 0);
    const generation = this.generation;
    const device = this.device;
    const control = this.control;
    const write = async () => {
      if (generation !== this.generation || device !== this.device || control !== this.control || !this.connected) {
        throw new Error('StampFly connection changed before the control write.');
      }
      if (!control) throw new Error('StampFly is not connected.');
      if (!reliable && typeof control.writeValueWithoutResponse === 'function') {
        await control.writeValueWithoutResponse(packet);
      } else if (typeof control.writeValue === 'function') {
        await control.writeValue(packet);
      } else if (typeof control.writeValueWithoutResponse === 'function') {
        await control.writeValueWithoutResponse(packet);
      } else {
        throw new Error('This browser does not support GATT control writes.');
      }
    };

    // All normal and emergency writes share one ordered GATT writer.
    const result = this.writeTail.then(write, write);
    this.writeTail = result.catch(() => undefined);
    return result;
  }

  disconnect(): void {
    ++this.generation;
    const device = this.device;
    this.clearCharacteristics();
    if (device) device.removeEventListener('gattserverdisconnected', this.handleDisconnect);
    if (device?.gatt?.connected) device.gatt.disconnect();
    this.device = null;
    this.writeTail = Promise.resolve();
    this.events.onConnectionChange(false);
  }

  private async authenticate(auth: BluetoothRemoteGATTCharacteristic): Promise<void> {
    if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is required for StampFly application authentication.');
    const challenge = await bleStage('StampFly challenge read failed', () => auth.readValue());
    if (challenge.byteLength !== CHALLENGE_SIZE) throw new Error('StampFly returned an invalid authentication challenge.');
    const challengeBytes = new Uint8Array(CHALLENGE_SIZE);
    challengeBytes.set(new Uint8Array(challenge.buffer, challenge.byteOffset, challenge.byteLength));
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      APPLICATION_KEY,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const response = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, challengeBytes));
    if (response.byteLength !== RESPONSE_SIZE) throw new Error('StampFly authentication response generation failed.');
    await bleStage('StampFly authentication write failed', () => auth.writeValue(response));
    const acknowledgement = await bleStage('StampFly authentication acknowledgement read failed', () => auth.readValue());
    if (acknowledgement.byteLength !== 1 || acknowledgement.getUint8(0) !== AUTH_SUCCESS) {
      throw new Error('StampFly rejected the application authentication response. Reflash both firmware and web app.');
    }
  }

  private assertCurrent(generation: number, device: BluetoothDevice): void {
    if (generation === this.generation && device === this.device) return;
    if (device.gatt?.connected) device.gatt.disconnect();
    throw new DOMException('Connection attempt cancelled.', 'AbortError');
  }

  private clearCharacteristics(): void {
    this.flight?.removeEventListener('characteristicvaluechanged', this.handleFlight);
    this.raw?.removeEventListener('characteristicvaluechanged', this.handleRaw);
    this.control = null;
    this.flight = null;
    this.raw = null;
  }

  private readonly handleDisconnect = (event: Event): void => {
    const device = event.target as BluetoothDevice;
    if (device !== this.device) return;
    ++this.generation;
    this.clearCharacteristics();
    device.removeEventListener('gattserverdisconnected', this.handleDisconnect);
    this.device = null;
    this.writeTail = Promise.resolve();
    this.events.onConnectionChange(false);
  };

  private readonly handleFlight = (event: Event): void => {
    const characteristic = event.target as BluetoothRemoteGATTCharacteristic;
    if (!characteristic.value) return;
    const telemetry = decodeFlight(characteristic.value);
    if (telemetry) this.events.onFlightTelemetry(telemetry);
  };

  private readonly handleRaw = (event: Event): void => {
    const characteristic = event.target as BluetoothRemoteGATTCharacteristic;
    if (!characteristic.value) return;
    const telemetry = decodeRaw(characteristic.value);
    if (telemetry) this.events.onRawTelemetry(telemetry);
  };
}
