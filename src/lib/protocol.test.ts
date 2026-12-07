import { describe, expect, it } from 'vitest';
import {
  CONTROL_FLAG_ARM,
  CONTROL_FLAG_DEADMAN,
  CONTROL_MAGIC,
  FLIGHT_MAGIC,
  RAW_MAGIC,
  crc16Ccitt,
  decodeFlight,
  decodeRaw,
  encodeControl,
} from './protocol';

function packet(magic: number): DataView {
  const bytes = new Uint8Array(20);
  bytes[0] = magic;
  bytes[1] = 1;
  return new DataView(bytes.buffer);
}

describe('CRC-16/CCITT', () => {
  it('matches the standard check vector', () => {
    expect(crc16Ccitt(new TextEncoder().encode('123456789'))).toBe(0x29b1);
  });
});

describe('control encoding', () => {
  it('encodes normalized axes, flags, modes, sequence and CRC', () => {
    const bytes = encodeControl(
      {
        roll: 1,
        pitch: -1,
        yaw: 0.5,
        throttle: -0.25,
        arm: true,
        deadman: true,
        emergencyStop: false,
        controlMode: 0,
        altitudeMode: 4,
      },
      0x17f,
    );
    const view = new DataView(bytes.buffer);
    expect(bytes).toHaveLength(20);
    expect(bytes[0]).toBe(CONTROL_MAGIC);
    expect(bytes[1]).toBe(1);
    expect(bytes[2]).toBe(0x7f);
    expect(bytes[3]).toBe(CONTROL_FLAG_ARM | CONTROL_FLAG_DEADMAN);
    expect(view.getInt16(4, true)).toBe(1000);
    expect(view.getInt16(6, true)).toBe(-1000);
    expect(view.getInt16(8, true)).toBe(500);
    expect(view.getInt16(10, true)).toBe(-250);
    expect(bytes[12]).toBe(0);
    expect(bytes[13]).toBe(4);
    expect(view.getUint16(18, true)).toBe(crc16Ccitt(bytes, 18));
  });

  it('clamps axes and turns non-finite input into neutral', () => {
    const bytes = encodeControl(
      {
        roll: 9,
        pitch: -9,
        yaw: Number.NaN,
        throttle: Number.POSITIVE_INFINITY,
        arm: false,
        deadman: false,
        emergencyStop: true,
        controlMode: 1,
        altitudeMode: 5,
      },
      1,
    );
    const view = new DataView(bytes.buffer);
    expect(view.getInt16(4, true)).toBe(1000);
    expect(view.getInt16(6, true)).toBe(-1000);
    expect(view.getInt16(8, true)).toBe(0);
    expect(view.getInt16(10, true)).toBe(0);
    expect(bytes[12]).toBe(1);
    expect(bytes[13]).toBe(5);
  });
});

describe('telemetry decoding', () => {
  it('decodes little-endian signed flight values', () => {
    const data = packet(FLIGHT_MAGIC);
    data.setUint8(2, 42);
    data.setUint8(3, 2);
    data.setUint8(4, 0x19);
    data.setUint8(5, 17);
    data.setInt16(6, -1234, true);
    data.setInt16(8, 5678, true);
    data.setInt16(10, -9000, true);
    data.setUint16(12, 1234, true);
    data.setUint16(14, 3950, true);
    data.setInt16(16, -250, true);
    data.setUint16(18, 40, true);
    expect(decodeFlight(data)).toEqual({
      sequence: 42,
      mode: 2,
      flags: 0x19,
      lastControlSequence: 17,
      roll: -12.34,
      pitch: 56.78,
      yaw: -90,
      altitude: 1.234,
      voltage: 3.95,
      verticalSpeed: -0.25,
      linkAgeMs: 40,
    });
  });

  it('decodes raw sensor vectors and ranges', () => {
    const data = packet(RAW_MAGIC);
    data.setUint8(2, 7);
    [1000, -500, 250].forEach((value, index) => data.setInt16(4 + index * 2, value, true));
    [16000, -16000, 900].forEach((value, index) => data.setInt16(10 + index * 2, value, true));
    data.setUint16(16, 800, true);
    data.setUint16(18, 1200, true);
    expect(decodeRaw(data)).toEqual({
      sequence: 7,
      acceleration: [1, -0.5, 0.25],
      gyro: [1600, -1600, 90],
      bottomRange: 800,
      frontRange: 1200,
    });
  });

  it('rejects invalid magic, version and packet length', () => {
    const badMagic = packet(0);
    expect(decodeFlight(badMagic)).toBeNull();
    const badVersion = packet(FLIGHT_MAGIC);
    badVersion.setUint8(1, 2);
    expect(decodeFlight(badVersion)).toBeNull();
    expect(decodeRaw(new DataView(new ArrayBuffer(19)))).toBeNull();
  });
});
