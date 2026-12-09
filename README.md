# ViceFM

[简体中文](README.zh-CN.md) · [Hosting guide](docs/HOSTING.md)

ViceFM is an independent radio player with 24 stations and mixes, five podcasts, bilingual captions, and a live broadcast dial. Choose a station and start listening. Hold **Q** and use the arrow keys to browse. Release **Q** to tune. On a touch screen, long-press and swipe the station dial.

The online edition automatically connects the maintainer's catalog. Audio and artwork come from a separate media host. The private edition uses the same player and keeps its local library controls.

## Preview with an existing library

A maintainer with the private ViceFM library can run the exact online interface against a second local HTTP origin. Use Chrome for the existing Opus recordings.

```sh
./Start-ViceFM.command --preview ../ViceFM
```

Open the [local online preview](http://127.0.0.1:3014/ViceFM/). Select a station or click the on-air label once to start playback. In the web app, use settings to change caption language or view the current station's tracklist.

## Maintain the online edition

Build from a complete, approved `vicefm.media/1` Media Manifest. Each channel entry declares seekable audio, visual assets, and the matching track and subtitle data. The build includes the catalog and player. Versioned recordings, artwork, and sidecars live on the media host.

```sh
python3 tools/build.py --media-manifest /path/to/media-manifest.json
./Start-ViceFM.command 3000 --base-path /ViceFM
```

GitHub Pages serves the frontend. A manual GitHub Actions workflow verifies the media endpoints and publishes the audited site once the maintainer enables it. [Hosting and release checklist](docs/HOSTING.md) · [Resource audit](docs/CONTENT-AUDIT.md) · [R2 operations](docs/R2-OPERATIONS.md)

The player code uses MIT. Fonts and the application mark have separate licensing terms. ViceFM is an independent project with no affiliation with Rockstar Games or Take-Two. [Code license](LICENSE) · [Media terms](MEDIA-LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)
