import { FORMAT_EXT, type ConvertSettings } from '@/constants/converterOptions';
import { keepConversionAwake } from './conversionWakeLock';
import { buildFFmpegArgs } from './ffmpegConverter';

export const FFMPEG_SERVER_URL = 'https://ffmpegsaba.onrender.com';
const API_ROOT = FFMPEG_SERVER_URL.replace(/\/+$/, '');

type ProgressCallback = (percent: number) => void;
type StatusCallback = (status: string) => void;
type CommandCallback = (request: string) => void;

/** Keep the user's pixel format authoritative in both request fields and FFmpeg args. */
export function withSelectedPixelFormat(args: string[], settings: ConvertSettings) {
  const value = settings.pixelFormat?.trim();
  const pixelFormat = value && value !== 'auto' ? value : undefined;
  const nextArgs = [...args];
  if (pixelFormat) {
    const index = nextArgs.lastIndexOf('-pix_fmt');
    if (index >= 0 && index + 1 < nextArgs.length) nextArgs[index + 1] = pixelFormat;
  }
  return { args: nextArgs, pixelFormat };
}

const AAC_RATES = [7350, 8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 64000, 88200, 96000];

/** AAC rejects rates outside its table (e.g. 10000); snap -ar to the nearest supported rate. */
export function withSupportedSampleRate(args: string[]): string[] {
  const next = [...args];
  const c = next.lastIndexOf('-c:a') >= 0 ? next.lastIndexOf('-c:a') : next.lastIndexOf('-acodec');
  const codec = c >= 0 ? next[c + 1]?.toLowerCase() : '';
  const i = next.lastIndexOf('-ar');
  if (!codec || !/aac/.test(codec) || i < 0) return next;
  const rate = Number(next[i + 1]);
  if (!rate || AAC_RATES.includes(rate)) return next;
  next[i + 1] = String(AAC_RATES.reduce((a, b) => Math.abs(b - rate) < Math.abs(a - rate) ? b : a));
  return next;
}

export interface ServerMediaResult {
  url: string;
  filename: string;
}

/** The code is deliberately kept verbatim so the UI can show the server's response unchanged. */
export class FfmpegServerError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'FfmpegServerError';
    this.code = code;
  }
}

export class FfmpegRequestCancelled extends Error {
  constructor() {
    super('キャンセル');
    this.name = 'FfmpegRequestCancelled';
  }
}

let activeCancel: (() => void) | null = null;
let conversionActive = false;
let abortVersion = 0;

export function requestAbort(): void {
  abortVersion++;
  activeCancel?.();
}

/** Lets the frontend joining phase observe the same cancellation as server requests. */
export function getRequestAbortVersion(): number {
  return abortVersion;
}

export function isFfmpegRequestCancelled(error: unknown): boolean {
  return error instanceof FfmpegRequestCancelled
    || (error instanceof Error && /キャンセル|abort/i.test(error.message));
}

export function getFfmpegServerErrorCode(error: unknown): string {
  if (error instanceof FfmpegServerError) return error.code;
  if (error && typeof error === 'object') {
    const value = error as Record<string, unknown>;
    const code = value.error_code ?? value.errorCode ?? value.code;
    if (typeof code === 'string' || typeof code === 'number') return String(code);
  }
  if (error instanceof TypeError) return 'ERR_NETWORK';
  if (error instanceof Error && error.message) return error.message;
  return 'ERR_UNKNOWN';
}

function scalarCode(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

/** Extract only an error code, without translating or decorating it. */
function errorCodeFromPayload(payload: unknown, fallback: string): string {
  if (typeof payload === 'string') return payload.trim() || fallback;
  if (typeof payload === 'number') return String(payload);
  if (!payload || typeof payload !== 'object') return fallback;
  const body = payload as Record<string, unknown>;
  const nestedError = body.error && typeof body.error === 'object'
    ? body.error as Record<string, unknown>
    : undefined;
  return scalarCode(body.error_code)
    ?? scalarCode(body.errorCode)
    ?? scalarCode(body.code)
    ?? scalarCode(nestedError?.code)
    ?? scalarCode(body.error)
    ?? scalarCode(body.detail)
    ?? fallback;
}

async function responseErrorCode(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}`;
  const text = await response.text();
  if (!text.trim()) return fallback;
  try {
    return errorCodeFromPayload(JSON.parse(text), text.trim() || fallback);
  } catch {
    return text.trim();
  }
}

/** Wake the Render instance. Any successful HTTP response means that it is ready. */
export async function checkFfmpegServer(): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_ROOT}/`, { method: 'GET', cache: 'no-store' });
  } catch {
    throw new FfmpegServerError('ERR_NETWORK');
  }
  if (!response.ok) throw new FfmpegServerError(await responseErrorCode(response));
}

/** With no browser-side engine left, initialization means cancelling stale work and reconnecting. */
export async function resetFFmpeg(): Promise<void> {
  requestAbort();
  await checkFfmpegServer();
}

function headerFilename(header: string | null): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded.replace(/^"|"$/g, '')); } catch { /* use the plain filename */ }
  }
  return /filename="?([^";]+)"?/i.exec(header)?.[1];
}

function resultUrlFromJson(payload: Record<string, unknown>): string | undefined {
  const nested = payload.data && typeof payload.data === 'object'
    ? payload.data as Record<string, unknown>
    : undefined;
  const value = payload.download_url ?? payload.downloadUrl ?? payload.url
    ?? nested?.download_url ?? nested?.downloadUrl ?? nested?.url;
  return typeof value === 'string' && value ? new URL(value, `${API_ROOT}/`).href : undefined;
}

async function downloadResult(url: string, fallbackFilename: string): Promise<ServerMediaResult> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new FfmpegServerError('ERR_RESULT_DOWNLOAD');
  }
  if (!response.ok) throw new FfmpegServerError(await responseErrorCode(response));
  const blob = await response.blob();
  if (!blob.size) throw new FfmpegServerError('ERR_EMPTY_RESPONSE');
  return {
    url: URL.createObjectURL(blob),
    filename: headerFilename(response.headers.get('Content-Disposition')) || fallbackFilename,
  };
}

async function parseXhrResponse(xhr: XMLHttpRequest, fallbackFilename: string): Promise<ServerMediaResult> {
  const blob = xhr.response as Blob;
  if (xhr.status < 200 || xhr.status >= 300) {
    const text = blob ? await blob.text() : '';
    if (!text.trim()) throw new FfmpegServerError(`HTTP ${xhr.status}`);
    try {
      throw new FfmpegServerError(errorCodeFromPayload(JSON.parse(text), text.trim()));
    } catch (error) {
      if (error instanceof FfmpegServerError) throw error;
      throw new FfmpegServerError(text.trim());
    }
  }
  if (!blob || !blob.size) throw new FfmpegServerError('ERR_EMPTY_RESPONSE');

  const contentType = xhr.getResponseHeader('Content-Type') || blob.type;
  if (/json/i.test(contentType)) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(await blob.text()) as Record<string, unknown>;
    } catch {
      throw new FfmpegServerError('ERR_INVALID_RESPONSE');
    }
    const downloadUrl = resultUrlFromJson(payload);
    if (!downloadUrl) {
      const hasError = payload.success === false || payload.error !== undefined
        || payload.error_code !== undefined || payload.errorCode !== undefined;
      throw new FfmpegServerError(errorCodeFromPayload(payload, hasError ? `HTTP ${xhr.status}` : 'ERR_INVALID_RESPONSE'));
    }
    return downloadResult(downloadUrl, fallbackFilename);
  }

  return {
    url: URL.createObjectURL(blob),
    filename: headerFilename(xhr.getResponseHeader('Content-Disposition')) || fallbackFilename,
  };
}

function postMedia(
  path: string,
  form: FormData,
  fallbackFilename: string,
  processingStatus: string,
  onProgress?: ProgressCallback,
  onStatus?: StatusCallback,
): Promise<ServerMediaResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = () => {
      if (activeCancel === cancel) activeCancel = null;
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      finish();
      reject(error);
    };
    const cancel = () => xhr.abort();
    activeCancel = cancel;

    xhr.open('POST', `${API_ROOT}${path}`);
    xhr.responseType = 'blob';
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable) return;
      onProgress?.(5 + (event.loaded / event.total) * 25);
    };
    xhr.upload.onload = () => {
      onProgress?.(35);
      onStatus?.(processingStatus);
    };
    xhr.onerror = () => fail(new FfmpegServerError('ERR_NETWORK'));
    xhr.ontimeout = () => fail(new FfmpegServerError('ERR_TIMEOUT'));
    xhr.onabort = () => fail(new FfmpegRequestCancelled());
    xhr.onload = () => {
      onProgress?.(90);
      onStatus?.('処理結果を受け取り中...');
      void parseXhrResponse(xhr, fallbackFilename).then(result => {
        if (settled) {
          URL.revokeObjectURL(result.url);
          return;
        }
        settled = true;
        finish();
        onProgress?.(100);
        resolve(result);
      }).catch(fail);
    };
    onProgress?.(5);
    onStatus?.('ファイルをサーバーへ送信中...');
    xhr.send(form);
  });
}

export async function convertWithFFmpeg(
  file: File,
  format: string,
  settings: ConvertSettings,
  _isVideo: boolean,
  onProgress?: ProgressCallback,
  _onLog?: (message: string) => void,
  onStatus?: StatusCallback,
  onCommand?: CommandCallback,
): Promise<ServerMediaResult> {
  if (conversionActive) throw new FfmpegServerError('ERR_ENGINE_BUSY');
  conversionActive = true;
  const stopKeepingAwake = keepConversionAwake();
  const requested = (format || '').trim();
  const outputFormat = (FORMAT_EXT[requested.toUpperCase()] || requested.toLowerCase()).replace(/^\./, '');
  const outputName = `converted.${outputFormat}`;
  try {
    if (!outputFormat) throw new FfmpegServerError('ERR_FORMAT_MISSING');
    // Standard, widely playable container metadata first; the user's own settings always win.
    const standardMetadata = {
      playbackCompatible: true,
      movflags: outputFormat === 'mp4' || outputFormat === 'mov' || outputFormat === 'm4a' ? '+faststart' : undefined,
      videoTag: outputFormat === 'mp4' || outputFormat === 'mov' ? 'avc1' : undefined,
      brand: outputFormat === 'mp4' ? 'mp42' : undefined,
      mapMetadata: '-1',
    };
    const userSettings = { ...(settings ?? {}) };
    const baseArgs = buildFFmpegArgs(`input${file.name.match(/\.[^.]+$/)?.[0] ?? ''}`, outputName, settings, requested, _isVideo);
    const { args: pixArgs, pixelFormat: selectedPixelFormat } = withSelectedPixelFormat(baseArgs, settings);
    const ffmpegArgs = withSupportedSampleRate(pixArgs);
    const settingsJson = JSON.stringify({ ...standardMetadata, ...userSettings, ffmpegArgs });
    const form = new FormData();
    // Text fields first so the server always parses `format` even before the file body.
    form.append('format', outputFormat);
    form.append('settings', settingsJson);
    form.append('args', JSON.stringify(ffmpegArgs));
    // The server's OpenAPI accepts these named fields; send the user's choices in them.
    const argAfter = (...flags: string[]) => {
      for (const flag of flags) {
        const i = ffmpegArgs.lastIndexOf(flag);
        if (i >= 0 && i + 1 < ffmpegArgs.length) return ffmpegArgs[i + 1];
      }
      return undefined;
    };
    const s = settings ?? ({} as Partial<ConvertSettings>);
    const num = (v?: string) => v ? (v.match(/[\d.]+/)?.[0]) : undefined;
    const ch = s.channels === 'モノラル' ? '1' : s.channels === 'ステレオ' ? '2' : num(s.channels);
    const named: Record<string, string | undefined> = {
      vcodec: _isVideo ? argAfter('-c:v', '-vcodec') : undefined,
      pix_fmt: _isVideo ? selectedPixelFormat : undefined,
      aspect: _isVideo ? (argAfter('-aspect') ?? s.aspectRatio) : undefined,
      resolution: _isVideo && s.resolutionW && s.resolutionH ? `${s.resolutionW}x${s.resolutionH}` : undefined,
      video_bitrate: _isVideo ? argAfter('-b:v') : undefined,
      fps: _isVideo ? (argAfter('-r') ?? num(s.framerate)) : undefined,
      start_time: s.startTime ? String(s.startTime) : undefined,
      end_time: s.endTime ? String(s.endTime) : undefined,
      speed: s.speed && s.speed !== '1' ? num(s.speed) : undefined,
      acodec: argAfter('-c:a', '-acodec'),
      audio_bitrate: argAfter('-b:a'),
      channels: argAfter('-ac') ?? ch,
      sample_rate: argAfter('-ar') ?? num(s.frequency),
      volume: s.volume && s.volume !== 'none' ? s.volume.replace(/db/i, '').trim() : undefined,
    };
    for (const [key, value] of Object.entries(named)) if (value && value.trim()) form.append(key, value);
    form.append('file', file, file.name);
    onCommand?.(`POST ${API_ROOT}/convert\n\n${JSON.stringify({ file: file.name, format: outputFormat, ...named, settings: userSettings, args: ffmpegArgs }, null, 2)}`);
    const result = await postMedia('/convert', form, outputName, '外部FFmpegサーバーで変換中...', onProgress, onStatus);
    onStatus?.('変換完了！');
    return result;
  } finally {
    conversionActive = false;
    activeCancel = null;
    stopKeepingAwake();
  }
}

export async function repairSampleWithFFmpeg(
  file: File,
  reference: File,
  onProgress?: ProgressCallback,
  onStatus?: StatusCallback,
  onCommand?: CommandCallback,
): Promise<ServerMediaResult> {
  if (conversionActive) throw new FfmpegServerError('ERR_ENGINE_BUSY');
  conversionActive = true;
  const stopKeepingAwake = keepConversionAwake();
  const referenceExt = reference.name.split('.').pop()?.toLowerCase() || 'mkv';
  const outputName = `${file.name.replace(/\.[^.]+$/, '')}_repaired.${referenceExt}`;
  try {
    const form = new FormData();
    form.append('format', referenceExt);
    form.append('file', file, file.name);
    form.append('sample', reference, reference.name);
    form.append('operation', 'sample_repair');
    form.append('streamCopy', 'true');
    form.append('outputFilename', outputName);
    onCommand?.(`POST ${API_ROOT}/repair\n\n${JSON.stringify({ format: referenceExt, operation: 'sample_repair', streamCopy: true, outputFilename: outputName }, null, 2)}`);
    const result = await postMedia('/repair', form, outputName, '外部FFmpegサーバーで修復中...', onProgress, onStatus);
    onStatus?.('修復が完了しました。');
    return result;
  } finally {
    conversionActive = false;
    activeCancel = null;
    stopKeepingAwake();
  }
}
