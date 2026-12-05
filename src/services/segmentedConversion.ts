import { FORMAT_EXT, type ConvertSettings } from '@/constants/converterOptions';
import {
  convertWithFFmpeg, FfmpegRequestCancelled, FfmpegServerError, getRequestAbortVersion,
  type ServerMediaResult,
} from './ffmpegServer';
import {
  canJoinConversion, createSegmentSettings, estimateConversionRamBytes, RAM_MiB, segmentCountForRam,
} from './conversionSegments';
import { joinConvertedSegments } from './mediaSegmentJoiner';

interface ConversionCallbacks {
  onProgress?: (percent: number) => void;
  onLog?: (message: string) => void;
  onStatus?: (status: string) => void;
  onCommand?: (command: string) => void;
}

export function readMediaDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const media = document.createElement(file.type.startsWith('audio/') ? 'audio' : 'video');
    let settled = false;
    const finish = (duration?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(url);
      if (duration && Number.isFinite(duration)) resolve(duration);
      else reject(new FfmpegServerError('ERR_MEDIA_DURATION_UNKNOWN'));
    };
    const timer = setTimeout(() => finish(), 20_000);
    media.preload = 'metadata';
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = () => finish();
    media.src = url;
  });
}

/** Convert sequentially by time range, then remux the returned packets in their original order. */
export async function convertWithMemorySegments(
  file: File,
  format: string,
  settings: ConvertSettings,
  isVideo: boolean,
  knownDuration?: number,
  callbacks: ConversionCallbacks = {},
): Promise<ServerMediaResult> {
  const { onProgress, onLog, onStatus, onCommand } = callbacks;
  const estimatedBytes = estimateConversionRamBytes(file.size, settings, isVideo);
  const count = segmentCountForRam(estimatedBytes);
  if (count === 1 || !canJoinConversion(format, settings, isVideo)) {
    return convertWithFFmpeg(file, format, settings, isVideo, onProgress, onLog, onStatus, onCommand);
  }

  const abortVersion = getRequestAbortVersion();
  const assertActive = () => {
    if (getRequestAbortVersion() !== abortVersion) throw new FfmpegRequestCancelled();
  };
  const duration = knownDuration && Number.isFinite(knownDuration) && knownDuration > 0
    ? knownDuration
    : await readMediaDuration(file);
  assertActive();
  const segments = createSegmentSettings(settings, duration, count);
  const estimatedMiB = Math.ceil(estimatedBytes / RAM_MiB);
  onStatus?.(`予測RAM ${estimatedMiB}MBのため、${count}分割で変換します。`);
  const results: ServerMediaResult[] = [];
  try {
    for (let index = 0; index < segments.length; index++) {
      assertActive();
      const result = await convertWithFFmpeg(
        file,
        format,
        segments[index].settings,
        isVideo,
        percent => onProgress?.(((index + percent / 100) / count) * 90),
        onLog,
        status => onStatus?.(`分割 ${index + 1}/${count}: ${status}`),
        onCommand,
      );
      results.push(result);
    }
    assertActive();
    onStatus?.('変換したファイルを順番に結合中...');
    onProgress?.(92);
    const blobs: Blob[] = [];
    for (const result of results) {
      assertActive();
      const response = await fetch(result.url);
      if (!response.ok) throw new FfmpegServerError('ERR_JOIN_READ');
      blobs.push(await response.blob());
    }
    const joined = await joinConvertedSegments(blobs, format, () => getRequestAbortVersion() !== abortVersion);
    assertActive();
    const extension = (FORMAT_EXT[format.toUpperCase()] || format.toLowerCase()).replace(/^\./, '');
    onProgress?.(100);
    onStatus?.('変換完了！');
    return { url: URL.createObjectURL(joined), filename: `converted.${extension}` };
  } finally {
    for (const result of results) URL.revokeObjectURL(result.url);
  }
}
