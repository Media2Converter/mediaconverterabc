import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { joinConvertedSegments } from './mediaSegmentJoiner';

beforeAll(() => vi.stubGlobal('Blob', NodeBlob));
afterAll(() => vi.unstubAllGlobals());

function pcmWave(samples: number[]): Blob {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return new Blob([buffer], { type: 'audio/wav' });
}

describe('converted segment joining', () => {
  it('keeps encoded audio packets in the original segment order', async () => {
    const expected = [100, 200, 300, 400, 1100, 1200, 1300, 1400];
    const joined = await joinConvertedSegments([
      pcmWave(expected.slice(0, 4)),
      pcmWave(expected.slice(4)),
    ], 'WAV');

    const input = new Input({ source: new BlobSource(joined), formats: ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    expect(track).not.toBeNull();
    const actual: number[] = [];
    for await (const packet of new EncodedPacketSink(track!).packets()) {
      const view = new DataView(packet.data.buffer, packet.data.byteOffset, packet.data.byteLength);
      for (let offset = 0; offset + 1 < packet.data.byteLength; offset += 2) {
        actual.push(view.getInt16(offset, true));
      }
    }
    input.dispose();
    expect(actual).toEqual(expected);
  });
});
