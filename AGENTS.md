# Project Decisions

- Keep update confirmation at the App entry point and accepted versions in local storage, because it must precede page-specific workflows.
- Run conversion and sample repair only through the external FFmpeg server at `https://ffmpegsaba.onrender.com`; never execute FFmpeg, ffmpeg.wasm, or a media worker in the browser. Wake the server with a request to `/` when the site opens.
- Send conversions as multipart POST requests to `/` with only `file` and `format` (the lowercase output extension); download the returned binary Blob. Keep the existing UI call signature, but do not send detailed settings because the supplied conversion API does not support them. Send sample repairs separately to `/repair` with `file`, `sample`, `operation=sample_repair`, `streamCopy=true`, and `outputFilename`, accepting media or a JSON download URL until a repair API specification is supplied.
- Show server processing errors as `エラーが発生しました。` followed only by the returned error code, without translating or decorating that code.
- Keep explicit sample repair separate from conversion and propagate failures, because unchanged input must never be presented as a repaired result.
- Treat repair input and reference sample separately. The server must stream-copy only input video/audio packets into the reference container with reference global/track metadata, brand, track timescale and matching codec tags, without dropping packets and with regenerated, non-negative timestamps.
- Hold a best-effort Screen Wake Lock for each server conversion or repair, reacquire it when visible, and release it on every exit; iOS still controls background suspension.
