# Roadmap

## External Render FFmpeg server
- [x] Request `https://ffmpegsaba.onrender.com/` when the site opens and show the sending spinner, then 準備完了.
- [x] Remove browser FFmpeg calls from the active UI and send sample repair to `/repair` with input and reference files.
- [x] Match the supplied conversion API: POST to `/` with only `file` and lowercase `format`, and download the returned Blob.
- [x] Show conversion and repair failures in a native alert as エラーが発生しました。 followed by the returned error code.
- [ ] Confirm the sample repair endpoint and multipart field names; blocked on the server's repair API specification.
- Runtime checks are omitted at the user's request. Detailed conversion settings are sent in named multipart fields and FFmpeg args.

## Selected pixel format and detail-settings accessibility
- [x] Send the selected `pixelFormat` as `pix_fmt` and replace any generated `-pix_fmt` argument with that same selection.
- [x] Remove the detail settings full-screen overlay close button and make the background inert and hidden from VoiceOver.
- [x] Pixel-format unit tests pass; real-server and VoiceOver device checks are omitted to save credits.

## Memory-aware segmented conversion
- [x] Estimate conversion RAM in the frontend and select 1, 2, 4 or 8 time-based segments at the 320/384/480MB thresholds.
- [x] Convert segments sequentially on the external server and join returned encoded packets in order without browser FFmpeg or re-encoding; unsupported formats/codecs remain unsplit as confirmed by the user.
- [ ] Add focused tests for thresholds, segment ranges and joining order; omit real-server runtime checks to save credits.
