# Changelog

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
