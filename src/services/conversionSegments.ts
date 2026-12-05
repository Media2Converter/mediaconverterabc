import { CODEC_MAP, type ConvertSettings } from '@/constants/converterOptions';

export const RAM_MiB = 1024 * 1024;
export const RAM_SPLIT_THRESHOLDS = [320, 384, 480] as const;

const JOINABLE_FORMATS = new Set(['MP4', 'M4V', 'MOV', '3G2', '3GP', 'OPUS', 'MP3', 'WAV', 'OGG', 'AAC', 'FLAC']);
const JOINABLE_VIDEO_CODECS = new Set(['AV1', 'H.265', 'H.264']);
const JOINABLE_AUDIO_CODECS = new Set([
  'OPUS', 'EAC3', 'AC3', 'AAC', 'AAC_HE_V1', 'AAC_HE_V2', 'MP3', 'OGG', 'FLAC',
  'WAV', 'RAW', 'PCM_U4', 'PCM_U8', 'PCM_S16LE', 'PCM_S16BE', 'PCM_S24LE',
  'PCM_S32LE', 'PCM_G.711', 'LPCM',
]);

/** Strictly greater-than thresholds, in the user's requested 2/4/8-way steps. */
export function segmentCountForRam(estimatedBytes: number): 1 | 2 | 4 | 8 {
  if (estimatedBytes > RAM_SPLIT_THRESHOLDS[2] * RAM_MiB) return 8;
  if (estimatedBytes > RAM_SPLIT_THRESHOLDS[1] * RAM_MiB) return 4;
  if (estimatedBytes > RAM_SPLIT_THRESHOLDS[0] * RAM_MiB) return 2;
  return 1;
}

function numeric(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.match(/[\d.]+/)?.[0]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function pixelBytes(pixelFormat: string): number {
  const value = pixelFormat.toLowerCase();
  let bytes = /420|nv12|nv21/.test(value) ? 1.5 : /422/.test(value) ? 2 : /rgba|bgra/.test(value) ? 4 : 3;
  if (/10|12|16/.test(value)) bytes *= 2;
  return bytes;
}

/** A deterministic upper-bound estimate; no browser memory probe is required. */
export function estimateConversionRamBytes(fileSize: number, settings: ConvertSettings, isVideo: boolean): number {
  const fps = numeric(settings.framerate, 30);
  const sampleRate = numeric(settings.frequency, 48_000);
  const channels = settings.channels === 'モノラル' ? 1 : settings.channels === 'ステレオ' ? 2 : numeric(settings.channels, 2);
  const audioBitrate = numeric(settings.audioBitrate, 128);
  const videoBitrate = numeric(settings.videoBitrate, 5120);
  const audioBuffers = settings.audioEnabled && settings.audioCodec !== 'none'
    ? sampleRate * channels * 4 * 8 + audioBitrate * 1000
    : 0;
  const inputAllowance = Math.max(0, fileSize) * (isVideo ? 0.25 : 0.5);
  if (!isVideo) return 48 * RAM_MiB + inputAllowance + audioBuffers;

  const complexCodec = settings.videoCodec === 'H.265' || settings.videoCodec === 'AV1';
  const frameBuffers = 16 + (complexCodec ? 8 : 0) + (fps > 30 ? 4 : 0) + (settings.scanType === 'インターレース方式' ? 4 : 0);
  const frameRam = Math.max(1, settings.resolutionW) * Math.max(1, settings.resolutionH)
    * pixelBytes(settings.pixelFormat) * frameBuffers;
  const bitrateQueues = (videoBitrate + audioBitrate) * 1000;
  return 64 * RAM_MiB + inputAllowance + frameRam + bitrateQueues + audioBuffers;
}

/** Unsupported container/codec combinations stay unsplit rather than producing a corrupt join. */
export function canJoinConversion(format: string, settings: ConvertSettings, isVideo: boolean): boolean {
  const normalized = format.trim().toUpperCase();
  if (!JOINABLE_FORMATS.has(normalized)) return false;
  if (isVideo && (!JOINABLE_VIDEO_CODECS.has(settings.videoCodec) || settings.videoCodec === 'copy')) return false;
  if (settings.audioEnabled && settings.audioCodec !== 'none') {
    if (settings.audioCodec === 'copy' || !JOINABLE_AUDIO_CODECS.has(settings.audioCodec)) return false;
    if (!isVideo && (settings.audioCodec === 'AC3' || settings.audioCodec === 'EAC3')) return false;
  }
  return true;
}

export interface TimedSegmentSettings {
  settings: ConvertSettings;
  startTime: number;
  endTime: number;
}

/** Split only the selected time range, retaining every other user setting verbatim. */
export function createSegmentSettings(
  settings: ConvertSettings,
  duration: number,
  count: 2 | 4 | 8,
): TimedSegmentSettings[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('ERR_MEDIA_DURATION_UNKNOWN');
  const selectionStart = Math.max(0, Math.min(settings.startTime || 0, duration));
  const requestedEnd = settings.endTime > 0 ? Math.min(settings.endTime, duration) : duration;
  const selectionEnd = Math.max(selectionStart, requestedEnd);
  const selectionDuration = selectionEnd - selectionStart;
  if (selectionDuration <= 0) throw new Error('ERR_MEDIA_TIME_RANGE_EMPTY');
  const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
  return Array.from({ length: count }, (_, index) => {
    const startTime = round(selectionStart + selectionDuration * index / count);
    const endTime = round(selectionStart + selectionDuration * (index + 1) / count);
    return { settings: { ...settings, startTime, endTime }, startTime, endTime };
  });
}

/** Exposed for diagnostics: these are the FFmpeg codec values sent for each segment. */
export function segmentCodecSummary(settings: ConvertSettings): { video?: string; audio?: string } {
  return {
    video: settings.videoCodec === 'copy' ? 'copy' : CODEC_MAP[settings.videoCodec] || settings.videoCodec.toLowerCase(),
    audio: settings.audioCodec === 'copy' ? 'copy' : CODEC_MAP[settings.audioCodec] || settings.audioCodec.toLowerCase(),
  };
}
