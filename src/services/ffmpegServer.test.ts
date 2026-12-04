import { describe, expect, it } from 'vitest';
import { defaultSettings } from '@/constants/converterOptions';
import { withSelectedPixelFormat } from './ffmpegServer';

describe('conversion pixel format request', () => {
  it('uses the selected pixel format instead of a previously generated yuvj420p value', () => {
    for (const pixelFormat of ['yuv420p', 'yuv422p', 'yuv444p', 'nv12']) {
      const result = withSelectedPixelFormat(
        ['-pix_fmt', 'yuvj420p', 'converted.mp4'],
        { ...defaultSettings, pixelFormat },
      );
      expect(result.pixelFormat).toBe(pixelFormat);
      expect(result.args[result.args.indexOf('-pix_fmt') + 1]).toBe(pixelFormat);
    }
  });

  it('omits an explicit pixel format when automatic selection is chosen', () => {
    const args = ['converted.mp4'];
    const result = withSelectedPixelFormat(args, { ...defaultSettings, pixelFormat: 'auto' });
    expect(result.pixelFormat).toBeUndefined();
    expect(result.args).toEqual(args);
  });
});

import { withSupportedSampleRate } from './ffmpegServer';
describe('aac sample rate', () => {
  it('snaps 10000 Hz to 11025 Hz for aac', () => {
    const r = withSupportedSampleRate(['-c:a', 'aac', '-ar', '10000', 'o.mp4']);
    expect(r[3]).toBe('11025');
  });
});
