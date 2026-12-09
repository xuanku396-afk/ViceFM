# ViceFM

[简体中文](README.zh-CN.md) · [Listening guide](docs/USAGE.md) · [Hosting](docs/HOSTING.md)

ViceFM is an independent web radio player with 24 stations and mixes, five podcasts, dedicated station artwork, and bilingual captions. Each station has its own virtual broadcast clock, so returning to a station picks up its live position.

## Listen

Open the hosted player and select a station. A browser may require your first click to start audio. Hold **Q** and use the arrow keys to browse. Release **Q** to tune. On a touch screen, long-press and swipe the station dial. Settings include caption language and timing, the current tracklist, and playback options.

When a browser offers app installation, use its **Install app** or **Add to Home Screen** command. The service worker keeps the player interface available offline. Hosted recordings stream from the configured media host. The private edition uses the same player with its local media library.

The public listening address will be added after the media and deployment are approved.

## How it works

The player uses browser-native ES modules, CSS and Web Audio. GitHub Pages serves the app and its versioned Media Manifest. R2 serves the recordings, artwork, logos, and matching track and caption timelines over HTTPS. The browser requests audio byte ranges, preloads up to two nearby sources, and keeps the previous station playing while a new one buffers. The service worker versions the app shell and manifest together.

## Develop and deploy

A maintainer with the private media library can preview the public listener through two loopback origins. Chrome is the reference browser for the existing Opus recordings.

```sh
./Start-ViceFM.command --preview ../ViceFM
```

Open the [local preview](http://127.0.0.1:3014/ViceFM/). Build a release with a complete, approved `vicefm.media/1` catalog. The manual GitHub Actions workflow verifies the media endpoints and deploys the audited build. [Build and test](docs/PUBLISH.md) · [Hosting](docs/HOSTING.md) · [R2 operations](docs/R2-OPERATIONS.md)

The code is MIT. Fonts and the application mark retain their own licenses. ViceFM is independent and unaffiliated with Rockstar Games or Take-Two. [Code license](LICENSE) · [Media policy](MEDIA-LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)
