import { describe, expect, it } from 'vitest';
import { defaultSettings } from '@/constants/converterOptions';
import {
  canJoinConversion, createSegmentSettings, estimateConversionRamBytes, RAM_MiB, segmentCountForRam,
} from './conversionSegments';

describe('RAM-based segment count', () => {
  it.each([
    [320, 1], [320 + 1 / RAM_MiB, 2],
    [384, 2], [384 + 1 / RAM_MiB, 4],
    [480, 4], [480 + 1 / RAM_MiB, 8],
  ] as const)('uses the strict threshold at %d MiB', (megabytes, expected) => {
    expect(segmentCountForRam(megabytes * RAM_MiB)).toBe(expected);
  });

  it('raises the estimate for larger frames and richer pixels', () => {
    const base = { ...defaultSettings, resolutionW: 1920, resolutionH: 1080, pixelFormat: 'yuv420p' };
    const high = { ...base, resolutionW: 7680, resolutionH: 4320, pixelFormat: 'yuv444p10le' };
    expect(estimateConversionRamBytes(0, high, true)).toBeGreaterThan(estimateConversionRamBytes(0, base, true));
  });
});

describe('time-based segment settings', () => {
  it.each([2, 4, 8] as const)('creates %i ordered, contiguous ranges without changing other settings', count => {
    const original = { ...defaultSettings, videoBitrate: '20000KBPS', startTime: 10, endTime: 70 };
    const segments = createSegmentSettings(original, 100, count);
    expect(segments).toHaveLength(count);
    expect(segments[0].startTime).toBe(10);
    expect(segments[count - 1].endTime).toBe(70);
    for (let i = 0; i < count; i++) {
      expect(segments[i].settings.videoBitrate).toBe('20000KBPS');
      expect(segments[i].endTime).toBeGreaterThan(segments[i].startTime);
      if (i > 0) expect(segments[i].startTime).toBe(segments[i - 1].endTime);
    }
    expect(original.startTime).toBe(10);
    expect(original.endTime).toBe(70);
  });

  it('uses the full duration when no end time is set', () => {
    const segments = createSegmentSettings({ ...defaultSettings, startTime: 0, endTime: 0 }, 61, 2);
    expect(segments.map(segment => [segment.startTime, segment.endTime])).toEqual([[0, 30.5], [30.5, 61]]);
  });
});

describe('safe join fallback', () => {
  it('leaves AVI unsplit', () => {
    expect(canJoinConversion('AVI', defaultSettings, true)).toBe(false);
  });

  it('leaves codecs that the packet joiner cannot represent unsplit', () => {
    expect(canJoinConversion('MP4', { ...defaultSettings, videoCodec: 'MJPEG' }, true)).toBe(false);
    expect(canJoinConversion('MOV', { ...defaultSettings, audioCodec: 'ALAC' }, true)).toBe(false);
  });

  it('allows ordinary H.264/AAC MP4 conversion', () => {
    expect(canJoinConversion('MP4', defaultSettings, true)).toBe(true);
  });
});
