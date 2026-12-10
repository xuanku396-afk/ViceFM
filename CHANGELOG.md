# Changelog

## v0.1.1 · Safari compatibility / Safari 兼容性

- Safari uses indexed Opus byte ranges for accurate seeking and feeds decoded audio into the existing analyser. Original recordings and matched captions are reused.
- The station selector restores smooth poster blur when Canvas 2D filtering is unavailable.
- The service worker activates after caching the complete new shell. Reloading or reopening the app then loads the new version.
- Safari 通过 Opus 字节范围索引准确定位，并将解码后的声音送入原有律动分析器。沿用原录音与同版双语字幕。
- 在 Canvas 2D 滤镜不可用时，Q 键选台仍能平滑虚化海报。
- Service Worker 完整缓存新版后激活，刷新或重新打开应用即可加载新版本。

## v0.1.0 · First online release

- The public listener starts with a maintainer-configured catalog, preserving all 29 original station IDs and order.
- Public controls cover listening and station selection. Private library management stays in the shared player's private edition.
- A loopback-only preview connects the real private library over HTTP Range from a separate origin.
- Remote tuning limits speculative audio requests and backs off after temporary failures.
- R2 operations include checked incremental uploads, private streaming verification and an emergency public-access shutdown.
- The release build requires a complete HTTPS manifest. GitHub Pages verifies CORS, byte ranges, MIME types and matching sidecars before deployment.
- The settings menu and tracklist share one panel with continuous artwork blur. The tracklist opens at the current track and keeps the listener's scroll position.

## Earlier private snapshot

Restored the original station catalog and local package matching. Added a public asset audit and a clean source release snapshot.
