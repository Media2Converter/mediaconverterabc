# Roadmap

## External Render FFmpeg server
- [x] Request `https://ffmpegsaba.onrender.com/` when the site opens and show the sending spinner, then 準備完了.
- [x] Route conversion to `/convert` and sample repair to `/repair`, including media files and current settings; remove browser FFmpeg calls from the active UI.
- [x] Show conversion and repair failures in a native alert as エラーが発生しました。 followed by the returned error code.
- [ ] Confirm the endpoint and multipart field names against the server's API specification when supplied.
- [ ] Exercise the real Render server and downloads later; omitted in this change at the user's request to save credits.
