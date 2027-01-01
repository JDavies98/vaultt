# Vaultt for Fire TV

A player for your own IPTV playlists and media servers, made for Fire TV and Android TV remotes.

**Vaultt has no channels, films or subscriptions in it.** You add your own Xtream login, M3U link, or Plex, Jellyfin or Emby server. Only use services you have the right to watch.

This is an early test version, so expect some bugs.

## Install

Download [Vaultt.apk](https://github.com/JDavies98/vaultt/raw/main/Vaultt.apk), or enter that link in the Downloader app on your Fire TV. You will need to allow Downloader to install unknown apps. It needs Fire OS 6 or newer, or Android 6 or newer on other boxes. Fire TV models that run Vega OS can't install it.

## Build

You need JDK 21, Gradle 8.14 and the Android SDK (platform 36).

    gradle assembleRelease

To sign a release, put your own keystore in `keys/vaultt.jks` (alias `vaultt`) and its password in `keys/pass.txt`. That folder is never committed.

## Licence

GPL-3.0, see [LICENSE](LICENSE). Vaultt uses AndroidX Media3, OkHttp and Coil (Apache 2.0), the Jellyfin FFmpeg decoder for Media3 (GPL-3.0) and the Inter font (SIL Open Font License 1.1).

## Windows version

The source for the Windows app is in [`windows/`](windows/). Both versions are under the same GPL-3 licence.
