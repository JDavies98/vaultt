# Vaultt
A TV and media player for Windows. Plays your own playlists: Xtream, M3U, Plex, Jellyfin and Emby.

    npm install
    npm start          run it
    npm run dist       build the installer into dist/ (electron-builder, on Windows)

Put a Windows build of FFmpeg at `vendor/win/ffmpeg.exe` first:
https://github.com/eugeneware/ffmpeg-static/releases (ffmpeg-win32-x64)

- `src/main` window, tray, file dialogs
- `src/backend` library, playlist import, TV guide, video engine, recordings, sync
- `src/ui` the interface
- `src/brand.json`, `build/icon.svg` name and icon
- `test/mock.js` stand-in servers. `test/backend.js` and `test/ui.js` run against them. They need `ffmpeg` on the path and sample videos in `test/media`.
