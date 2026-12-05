# Project Decisions

- Keep update confirmation at the App entry point and accepted versions in local storage, because it must precede page-specific workflows.
- Run conversion and sample repair only through the external FFmpeg server at `https://ffmpegsaba.onrender.com`; never execute FFmpeg, ffmpeg.wasm, or a media worker in the browser. Wake the server with a request to `/` when the site opens.
- Send conversions as multipart POST requests to `/convert` (per the server OpenAPI) with `format` (required, non-empty lowercase output extension), `settings` (detail settings as JSON) and `file`; download the returned binary Blob. Send sample repairs separately to `/repair` with `file`, `sample`, `operation=sample_repair`, `streamCopy=true`, and `outputFilename`, accepting media or a JSON download URL until a repair API specification is supplied.
- Show server processing errors as `エラーが発生しました。` followed only by the returned error code, without translating or decorating that code.
- Keep explicit sample repair separate from conversion and propagate failures, because unchanged input must never be presented as a repaired result.
- Treat repair input and reference sample separately. The server must stream-copy only input video/audio packets into the reference container with reference global/track metadata, brand, track timescale and matching codec tags, without dropping packets and with regenerated, non-negative timestamps.
- Hold a best-effort Screen Wake Lock for each server conversion or repair, reacquire it when visible, and release it on every exit; iOS still controls background suspension.
- For memory-heavy joinable conversions, split the selected time range into ordered server requests and remux returned encoded packets in the frontend with Mediabunny; never decode or re-encode in the browser, and leave unsupported formats/codecs unsplit.
