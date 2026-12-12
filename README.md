# ViceFM

[简体中文](README.zh-CN.md) · [Listening guide](docs/USAGE.md) · [Hosting](docs/HOSTING.md)

ViceFM is an independent web radio player with 24 stations and mixes, five podcasts, dedicated station artwork, and bilingual captions. Each station has its own virtual broadcast clock, so returning to a station picks up its live position.

## Listen

Open the hosted player and select a station. A browser may require your first click to start audio. Hold **Q** and use the arrow keys to browse. Release **Q** to tune. On a touch screen, long-press and swipe the station dial. Settings include caption language and timing, the current tracklist, and playback options.

When a browser offers app installation, use its **Install app** or **Add to Home Screen** command. The service worker keeps the player interface available offline. Hosted recordings stream from the configured media host. The private edition uses the same player with its local media library.

[Listen to ViceFM](https://vicefm.dpdns.org/)

### Offline and fullscreen / 离线与全屏

Open **ViceFM → 离线资源** to download individual stations or the complete lineup. A complete download includes the recording, its bilingual captions, track list and artwork. The app shell is saved separately, so a later visit can open offline. The fullscreen control next to the volume slider follows the browser's capabilities and preserves the active station and listening position.

点击左上角 **ViceFM → 离线资源**，可单台或批量下载。已下载的录音优先从本机读取，其他频道继续联网播放。点击音量旁的全屏按钮或按 F 切换全屏。全屏可用性及系统导航栏是否隐藏由浏览器和车机系统决定。

Offline downloads need HTTPS, Service Worker, Cache Storage and an origin-private file system. ViceFM streams audio to disk and requests persistent storage where supported. A browser can still clear site data. Valid downloads survive site updates. If the recording is unchanged, **更新** refreshes the attachments while reusing the recording. **清空资源** removes station downloads and keeps the offline app shell.

离线功能需要 HTTPS 及浏览器存储支持。浏览器仍可清理站点数据。站点更新会保留与清单匹配的本地录音，字幕或美术更新可在菜单里单独补齐。「清空资源」移除下载的频道资源，保留网页外壳。

## How it works

The player uses browser-native ES modules, CSS and Web Audio. GitHub Pages serves the app and its versioned Media Manifest. R2 serves the recordings, artwork, logos, and matching track and caption timelines over HTTPS. The browser requests audio byte ranges, preloads up to two nearby sources, and keeps the previous station playing while a new one buffers. The service worker versions the app shell and manifest together.

## Develop and deploy

A maintainer with the private media library can preview the public listener through two loopback origins. Chrome uses native Opus playback. On Safari with Opus WebCodecs support, v0.1.1 uses indexed byte ranges for accurate seeking and restores smooth blur in the station selector. After a new PWA update installs, reload the site or reopen the installed app. [Release notes](https://github.com/xuanku396-afk/ViceFM/releases/tag/v0.1.1)

```sh
./Start-ViceFM.command --preview ../ViceFM
```

Open the [local preview](http://127.0.0.1:3014/ViceFM/). Build a release with a complete, approved `vicefm.media/1` catalog. The manual GitHub Actions workflow verifies the media endpoints and deploys the audited build. [Build and test](docs/PUBLISH.md) · [Hosting](docs/HOSTING.md) · [R2 operations](docs/R2-OPERATIONS.md)

The code is MIT. Fonts and the application mark retain their own licenses. ViceFM is independent and unaffiliated with Rockstar Games or Take-Two. [Code license](LICENSE) · [Media policy](MEDIA-LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)
