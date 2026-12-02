# Roadmap

## External Render FFmpeg server
- [x] Request `https://ffmpegsaba.onrender.com/` when the site opens and show the sending spinner, then 準備完了.
- [x] Remove browser FFmpeg calls from the active UI and send sample repair to `/repair` with input and reference files.
- [x] Match the supplied conversion API: POST to `/` with only `file` and lowercase `format`, and download the returned Blob.
- [x] Show conversion and repair failures in a native alert as エラーが発生しました。 followed by the returned error code.
- [ ] Confirm the sample repair endpoint and multipart field names; blocked on the server's repair API specification.
- Runtime checks are omitted at the user's request. Detailed conversion settings are not sent because the supplied API accepts only `file` and `format`.
