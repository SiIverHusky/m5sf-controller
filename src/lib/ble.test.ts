import { afterEach, describe, expect, it, vi } from 'vitest';
import { StampFlyBle } from './ble';
import { AUTH_SUCCESS, AUTH_UUID, CONTROL_UUID, FLIGHT_UUID, RAW_UUID } from './protocol';

function events() {
  return {
    onConnectionChange: vi.fn(),
    onFlightTelemetry: vi.fn(),
    onRawTelemetry: vi.fn(),
  };
}

function fakeDevice() {
  const control = new EventTarget() as EventTarget & {
    writeValue: ReturnType<typeof vi.fn>;
    writeValueWithoutResponse: ReturnType<typeof vi.fn>;
  };
  control.writeValue = vi.fn(async () => undefined);
  control.writeValueWithoutResponse = vi.fn(async () => undefined);
  const flight = Object.assign(new EventTarget(), { startNotifications: vi.fn(async () => undefined) });
  const raw = Object.assign(new EventTarget(), { startNotifications: vi.fn(async () => undefined) });
  const auth = {
    readValue: vi.fn()
      .mockResolvedValueOnce(new DataView(new Uint8Array(16).buffer))
      .mockResolvedValueOnce(new DataView(Uint8Array.of(AUTH_SUCCESS).buffer)),
    writeValue: vi.fn(async (_response: Uint8Array) => undefined),
  };
  const service = {
    getCharacteristic: vi.fn(async (uuid: string) => {
      if (uuid === CONTROL_UUID) return control;
      if (uuid === FLIGHT_UUID) return flight;
      if (uuid === RAW_UUID) return raw;
      if (uuid === AUTH_UUID) return auth;
      throw new Error(`Unexpected characteristic ${uuid}`);
    }),
  };
  const server = { getPrimaryService: vi.fn(async () => service) };
  const device = new EventTarget() as EventTarget & {
    gatt: { connected: boolean; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
  };
  const gatt = {
    connected: false,
    connect: vi.fn(async () => {
      gatt.connected = true;
      return server;
    }),
    disconnect: vi.fn(() => {
      gatt.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    }),
  };
  device.gatt = gatt;
  return { device: device as unknown as BluetoothDevice, gatt, service, control, flight, raw, auth };
}

afterEach(() => vi.unstubAllGlobals());

describe('StampFlyBle', () => {
  it('answers the application challenge before accepting controls', async () => {
    const mock = fakeDevice();
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => mock.device) } });
    const ble = new StampFlyBle(events());
    await ble.connect();

    expect(mock.auth.readValue).toHaveBeenCalledTimes(2);
    expect(mock.auth.writeValue).toHaveBeenCalledOnce();
    expect(mock.auth.writeValue.mock.calls[0][0]).toHaveLength(32);
    expect(mock.flight.startNotifications).toHaveBeenCalledOnce();
    ble.disconnect();
  });

  it('serializes characteristic discovery and notification subscriptions', async () => {
    const mock = fakeDevice();
    let discoveryActive = 0;
    let maxDiscoveryActive = 0;
    const discover = mock.service.getCharacteristic.getMockImplementation();
    mock.service.getCharacteristic.mockImplementation(async (uuid: string) => {
      ++discoveryActive;
      maxDiscoveryActive = Math.max(maxDiscoveryActive, discoveryActive);
      await Promise.resolve();
      try {
        return await discover!(uuid);
      } finally {
        --discoveryActive;
      }
    });
    let notificationActive = 0;
    let maxNotificationActive = 0;
    const subscribe = async () => {
      ++notificationActive;
      maxNotificationActive = Math.max(maxNotificationActive, notificationActive);
      await Promise.resolve();
      --notificationActive;
      return undefined;
    };
    mock.flight.startNotifications.mockImplementation(subscribe);
    mock.raw.startNotifications.mockImplementation(subscribe);
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => mock.device) } });
    const ble = new StampFlyBle(events());

    await ble.connect();

    expect(maxDiscoveryActive).toBe(1);
    expect(maxNotificationActive).toBe(1);
    ble.disconnect();
  });

  it('does not report connected when firmware rejects authentication', async () => {
    const mock = fakeDevice();
    mock.auth.readValue.mockReset();
    mock.auth.readValue
      .mockResolvedValueOnce(new DataView(new Uint8Array(16).buffer))
      .mockResolvedValueOnce(new DataView(new Uint8Array(16).buffer));
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => mock.device) } });
    const eventHandlers = events();
    const ble = new StampFlyBle(eventHandlers);

    await expect(ble.connect()).rejects.toThrow('rejected the application authentication');
    expect(eventHandlers.onConnectionChange).not.toHaveBeenCalledWith(true);
    expect(mock.flight.startNotifications).not.toHaveBeenCalled();
    ble.disconnect();
  });

  it('keeps normal and emergency writes in submission order', async () => {
    const mock = fakeDevice();
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => mock.device) } });
    const ble = new StampFlyBle(events());
    await ble.connect();

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const written: number[] = [];
    mock.control.writeValueWithoutResponse = vi.fn(async (packet: Uint8Array) => {
      written.push(packet[0]);
      if (packet[0] === 1) await firstGate;
    });

    const normal = ble.writeControl(new Uint8Array([1]));
    const emergency = ble.writeControl(new Uint8Array([2]));
    await vi.waitFor(() => expect(mock.control.writeValueWithoutResponse).toHaveBeenCalledOnce());
    expect(written).toEqual([1]);

    releaseFirst();
    await normal;
    await emergency;
    expect(written).toEqual([1, 2]);
    ble.disconnect();
  });

  it('uses an acknowledged write for emergency-stop requests', async () => {
    const mock = fakeDevice();
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => mock.device) } });
    const ble = new StampFlyBle(events());
    await ble.connect();

    const emergencyPacket = new Uint8Array(20);
    emergencyPacket[3] = 1 << 2;
    await ble.writeControl(emergencyPacket);

    expect(mock.control.writeValue).toHaveBeenCalledOnce();
    expect(mock.control.writeValueWithoutResponse).not.toHaveBeenCalled();
    ble.disconnect();
  });

  it('rejects a browser selection that resolves after cancellation', async () => {
    const mock = fakeDevice();
    let selectDevice!: (device: BluetoothDevice) => void;
    const selection = new Promise<BluetoothDevice>((resolve) => { selectDevice = resolve; });
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(() => selection) } });
    const ble = new StampFlyBle(events());

    const pending = ble.connect();
    ble.disconnect();
    selectDevice(mock.device);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock.gatt.connect).not.toHaveBeenCalled();
    expect(mock.gatt.disconnect).toHaveBeenCalledOnce();
  });
});
