export const SERVICE_UUID = '9b3c0000-7f3d-4c6e-9e0f-6f1e2d3c4b5a';
export const CONTROL_UUID = '9b3c0001-7f3d-4c6e-9e0f-6f1e2d3c4b5a';
export const FLIGHT_UUID = '9b3c0002-7f3d-4c6e-9e0f-6f1e2d3c4b5a';
export const RAW_UUID = '9b3c0003-7f3d-4c6e-9e0f-6f1e2d3c4b5a';
export const AUTH_UUID = '9b3c0004-7f3d-4c6e-9e0f-6f1e2d3c4b5a';

// Application-level access gate, not a substitute for BLE link encryption.
export const APPLICATION_KEY = new TextEncoder().encode('StampFly-WebBLE-application-key!');
export const CHALLENGE_SIZE = 16;
export const RESPONSE_SIZE = 32;
export const AUTH_SUCCESS = 0xa5;

export const PACKET_SIZE = 20;
export const PROTOCOL_VERSION = 1;
export const CONTROL_MAGIC = 0x43;
export const FLIGHT_MAGIC = 0x46;
export const RAW_MAGIC = 0x52;

export const CONTROL_FLAG_ARM = 1 << 0;
export const CONTROL_FLAG_DEADMAN = 1 << 1;
export const CONTROL_FLAG_ESTOP = 1 << 2;
export const CONTROL_FLAG_AHRS_RESET = 1 << 3;

export const FLIGHT_FLAG_ARMED = 1 << 0;
export const FLIGHT_FLAG_UNDER_VOLTAGE = 1 << 1;
export const FLIGHT_FLAG_OVER_G = 1 << 2;
export const FLIGHT_FLAG_ANGLE_MODE = 1 << 3;
export const FLIGHT_FLAG_AUTO_ALTITUDE = 1 << 4;
export const FLIGHT_FLAG_DEADMAN = 1 << 5;
export const FLIGHT_FLAG_ESTOP = 1 << 6;

export const FLIGHT_MODES: Record<number, string> = {
  0: 'Initializing',
  1: 'Calibrating',
  2: 'Flying',
  3: 'Parked',
  4: 'Logging',
  5: 'Auto landing',
  6: 'Flip',
};

export interface ControlFrame {
  roll: number;
  pitch: number;
  yaw: number;
  throttle: number;
  arm: boolean;
  deadman: boolean;
  emergencyStop: boolean;
  ahrsReset?: boolean;
  controlMode: 0 | 1;
  altitudeMode: 4 | 5;
}

export interface FlightTelemetry {
  sequence: number;
  mode: number;
  flags: number;
  lastControlSequence: number;
  roll: number;
  pitch: number;
  yaw: number;
  altitude: number;
  voltage: number;
  verticalSpeed: number;
  linkAgeMs: number;
}

export interface RawTelemetry {
  sequence: number;
  acceleration: [number, number, number];
  gyro: [number, number, number];
  bottomRange: number;
  frontRange: number;
}

export function crc16Ccitt(data: Uint8Array, length = data.length): number {
  let crc = 0xffff;
  for (let index = 0; index < length; index += 1) {
    crc ^= data[index] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function normalized(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

export function encodeControl(frame: ControlFrame, sequence: number): Uint8Array {
  const packet = new Uint8Array(PACKET_SIZE);
  const view = new DataView(packet.buffer);
  packet[0] = CONTROL_MAGIC;
  packet[1] = PROTOCOL_VERSION;
  packet[2] = sequence & 0xff;
  packet[3] =
    (frame.arm ? CONTROL_FLAG_ARM : 0) |
    (frame.deadman ? CONTROL_FLAG_DEADMAN : 0) |
    (frame.emergencyStop ? CONTROL_FLAG_ESTOP : 0) |
    (frame.ahrsReset ? CONTROL_FLAG_AHRS_RESET : 0);
  view.setInt16(4, Math.round(normalized(frame.roll) * 1000), true);
  view.setInt16(6, Math.round(normalized(frame.pitch) * 1000), true);
  view.setInt16(8, Math.round(normalized(frame.yaw) * 1000), true);
  view.setInt16(10, Math.round(normalized(frame.throttle) * 1000), true);
  packet[12] = frame.controlMode;
  packet[13] = frame.altitudeMode;
  view.setUint16(18, crc16Ccitt(packet, 18), true);
  return packet;
}

function validPacket(data: DataView, magic: number): boolean {
  return data.byteLength === PACKET_SIZE && data.getUint8(0) === magic && data.getUint8(1) === PROTOCOL_VERSION;
}

export function decodeFlight(data: DataView): FlightTelemetry | null {
  if (!validPacket(data, FLIGHT_MAGIC)) return null;
  return {
    sequence: data.getUint8(2),
    mode: data.getUint8(3),
    flags: data.getUint8(4),
    lastControlSequence: data.getUint8(5),
    roll: data.getInt16(6, true) / 100,
    pitch: data.getInt16(8, true) / 100,
    yaw: data.getInt16(10, true) / 100,
    altitude: data.getUint16(12, true) / 1000,
    voltage: data.getUint16(14, true) / 1000,
    verticalSpeed: data.getInt16(16, true) / 1000,
    linkAgeMs: data.getUint16(18, true),
  };
}

export function decodeRaw(data: DataView): RawTelemetry | null {
  if (!validPacket(data, RAW_MAGIC)) return null;
  return {
    sequence: data.getUint8(2),
    acceleration: [
      data.getInt16(4, true) / 1000,
      data.getInt16(6, true) / 1000,
      data.getInt16(8, true) / 1000,
    ],
    gyro: [data.getInt16(10, true) / 10, data.getInt16(12, true) / 10, data.getInt16(14, true) / 10],
    bottomRange: data.getUint16(16, true),
    frontRange: data.getUint16(18, true),
  };
}
