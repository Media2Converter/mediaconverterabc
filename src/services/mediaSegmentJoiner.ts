import type {
  EncodedAudioPacketSource, EncodedVideoPacketSource, Input, InputAudioTrack, InputVideoTrack,
  OutputFormat,
} from 'mediabunny';
import { FORMAT_MIME } from '@/constants/converterOptions';
import { FfmpegServerError, FfmpegRequestCancelled } from './ffmpegServer';

type MediaModule = typeof import('mediabunny');

function outputFormat(media: MediaModule, format: string): OutputFormat {
  switch (format.toUpperCase()) {
    case 'MOV': return new media.MovOutputFormat();
    case 'MP3': return new media.Mp3OutputFormat();
    case 'WAV': return new media.WavOutputFormat({ large: true });
    case 'OGG':
    case 'OPUS': return new media.OggOutputFormat();
    case 'FLAC': return new media.FlacOutputFormat();
    case 'AAC': return new media.AdtsOutputFormat();
    default: return new media.Mp4OutputFormat();
  }
}

/** Join already-encoded packets in sequence; no decoder, encoder, FFmpeg or worker is created. */
export async function joinConvertedSegments(
  blobs: Blob[],
  format: string,
  isCancelled: () => boolean = () => false,
): Promise<Blob> {
  if (blobs.length < 2) throw new FfmpegServerError('ERR_JOIN_SEGMENT_COUNT');
  const media = await import('mediabunny');
  const inputs: Input[] = [];
  let output: InstanceType<MediaModule['Output']> | undefined;
  try {
    for (const blob of blobs) {
      if (!blob.size) throw new FfmpegServerError('ERR_JOIN_EMPTY_SEGMENT');
      inputs.push(new media.Input({ source: new media.BlobSource(blob), formats: media.ALL_FORMATS }));
    }
    const firstVideo = await inputs[0].getPrimaryVideoTrack();
    const firstAudio = await inputs[0].getPrimaryAudioTrack();
    if (!firstVideo && !firstAudio) throw new FfmpegServerError('ERR_JOIN_NO_TRACKS');
    const videoCodec = firstVideo ? await firstVideo.getCodec() : null;
    const audioCodec = firstAudio ? await firstAudio.getCodec() : null;
    if (firstVideo && !videoCodec || firstAudio && !audioCodec) throw new FfmpegServerError('ERR_JOIN_CODEC_UNKNOWN');
    const videoDecoderConfig = firstVideo ? await firstVideo.getDecoderConfig() : null;
    const audioDecoderConfig = firstAudio ? await firstAudio.getDecoderConfig() : null;
    if (firstVideo && !videoDecoderConfig) throw new FfmpegServerError('ERR_JOIN_DECODER_CONFIG');

    // Sparse 4 MiB blocks avoid one additional contiguous ArrayBuffer for large results.
    const blockSize = 4 * 1024 * 1024;
    const blocks = new Map<number, Uint8Array<ArrayBuffer>>();
    let outputSize = 0;
    const writable = new WritableStream<import('mediabunny').StreamTargetChunk>({
      write: ({ data, position }) => {
        let sourceOffset = 0;
        while (sourceOffset < data.byteLength) {
          const absolute = position + sourceOffset;
          const blockIndex = Math.floor(absolute / blockSize);
          const blockOffset = absolute % blockSize;
          let block = blocks.get(blockIndex);
          if (!block) {
            block = new Uint8Array(blockSize);
            blocks.set(blockIndex, block);
          }
          const length = Math.min(data.byteLength - sourceOffset, blockSize - blockOffset);
          block.set(data.subarray(sourceOffset, sourceOffset + length), blockOffset);
          sourceOffset += length;
          outputSize = Math.max(outputSize, position + sourceOffset);
        }
      },
    });
    const target = new media.StreamTarget(writable, { chunked: true, chunkSize: blockSize });
    const selectedFormat = outputFormat(media, format);
    for (const codec of [videoCodec, audioCodec]) {
      if (codec && !selectedFormat.getSupportedCodecs().includes(codec)) {
        throw new FfmpegServerError('ERR_JOIN_CODEC_UNSUPPORTED');
      }
    }
    output = new media.Output({ format: selectedFormat, target });
    const videoSource = firstVideo && videoCodec ? new media.EncodedVideoPacketSource(videoCodec) : undefined;
    const audioSource = firstAudio && audioCodec ? new media.EncodedAudioPacketSource(audioCodec) : undefined;
    if (videoSource) output.addVideoTrack(videoSource, videoDecoderConfig ? { decoderConfig: videoDecoderConfig } : undefined);
    if (audioSource) output.addAudioTrack(audioSource, audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined);
    await output.start();

    let timelineOffset = 0;
    let videoSequence = 0;
    let audioSequence = 0;
    let firstVideoPacket = true;
    let firstAudioPacket = true;

    for (let segmentIndex = 0; segmentIndex < inputs.length; segmentIndex++) {
      if (isCancelled()) throw new FfmpegRequestCancelled();
      const input = inputs[segmentIndex];
      const videoTrack = await input.getPrimaryVideoTrack();
      const audioTrack = await input.getPrimaryAudioTrack();
      if (Boolean(videoTrack) !== Boolean(firstVideo) || Boolean(audioTrack) !== Boolean(firstAudio)) {
        throw new FfmpegServerError('ERR_JOIN_TRACK_MISMATCH');
      }
      if (videoTrack && await videoTrack.getCodec() !== videoCodec || audioTrack && await audioTrack.getCodec() !== audioCodec) {
        throw new FfmpegServerError('ERR_JOIN_CODEC_MISMATCH');
      }
      const tracks = [videoTrack, audioTrack].filter((track): track is InputVideoTrack | InputAudioTrack => Boolean(track));
      const starts = await Promise.all(tracks.map(track => track.getFirstTimestampOrNull()));
      const validStarts = starts.filter((value): value is number => value !== null && Number.isFinite(value));
      if (!validStarts.length) throw new FfmpegServerError('ERR_JOIN_EMPTY_SEGMENT');
      const segmentStart = Math.min(...validStarts);
      let segmentDuration = 0;

      const addVideo = async (track: InputVideoTrack, source: EncodedVideoPacketSource) => {
        let firstInSegment = true;
        for await (const packet of new media.EncodedPacketSink(track).packets()) {
          if (isCancelled()) throw new FfmpegRequestCancelled();
          if (segmentIndex > 0 && firstInSegment && packet.type !== 'key') {
            throw new FfmpegServerError('ERR_JOIN_SEGMENT_KEYFRAME');
          }
          firstInSegment = false;
          const timestamp = packet.timestamp - segmentStart + timelineOffset;
          segmentDuration = Math.max(segmentDuration, packet.timestamp - segmentStart + packet.duration);
          await source.add(
            packet.clone({ timestamp, sequenceNumber: videoSequence++ }),
            firstVideoPacket && videoDecoderConfig ? { decoderConfig: videoDecoderConfig } : undefined,
          );
          firstVideoPacket = false;
        }
      };
      const addAudio = async (track: InputAudioTrack, source: EncodedAudioPacketSource) => {
        for await (const packet of new media.EncodedPacketSink(track).packets()) {
          if (isCancelled()) throw new FfmpegRequestCancelled();
          const timestamp = packet.timestamp - segmentStart + timelineOffset;
          segmentDuration = Math.max(segmentDuration, packet.timestamp - segmentStart + packet.duration);
          await source.add(
            packet.clone({ timestamp, sequenceNumber: audioSequence++ }),
            firstAudioPacket && audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined,
          );
          firstAudioPacket = false;
        }
      };

      if (videoTrack && videoSource) await addVideo(videoTrack, videoSource);
      if (audioTrack && audioSource) await addAudio(audioTrack, audioSource);
      if (!(segmentDuration > 0)) throw new FfmpegServerError('ERR_JOIN_EMPTY_SEGMENT');
      timelineOffset += segmentDuration;
      input.dispose();
    }
    videoSource?.close();
    audioSource?.close();
    await output.finalize();
    const normalized = format.toUpperCase();
    const parts: BlobPart[] = [];
    for (let index = 0; index < Math.ceil(outputSize / blockSize); index++) {
      const length = Math.min(blockSize, outputSize - index * blockSize);
      parts.push((blocks.get(index) || new Uint8Array(length)).subarray(0, length));
    }
    return new Blob(parts, { type: FORMAT_MIME[normalized] || selectedFormat.mimeType });
  } catch (error) {
    if (output && output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    if (error instanceof FfmpegServerError || error instanceof FfmpegRequestCancelled) throw error;
    console.error('Segment join diagnostic:', error);
    throw new FfmpegServerError('ERR_JOIN_FAILED');
  } finally {
    for (const input of inputs) if (!input.disposed) input.dispose();
  }
}
