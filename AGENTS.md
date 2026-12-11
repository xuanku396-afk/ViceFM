# ViceFM public workspace

Native ES modules, CSS and Web Audio. Keep the station-deck DOM and motion timings stable. State changes should update subtitles from the audio that is actually on air. Keep an existing station audible while a candidate buffers. Test keyboard, touch and reduced motion before changing this behavior.

The same files under src/ build the public and private editions. Keep private recordings, posters, logos, soundtracks, subtitle exports, historical repository metadata, absolute personal paths, and credentials outside this repository. Add public assets only with explicit provenance and an audited checksum. Open each site from an HTTP origin during tests.

Use the tests and packaging commands in README.md. Public deployment requires a manual workflow run. The public build accepts only its audited assets.

Use the shared station IDs, names, categories and order in `src/channel-catalog.mjs`. The private profile supplements these fields with reference data. In public builds, require a complete maintainer-configured HTTPS Media Manifest and keep user-managed offline downloads in the existing settings menu. Keep media import and source configuration private. The loopback-only preview may use existing private assets to verify browser playback. Keep its manifest, screenshots, and recordings outside the release. [Hosting and resource decisions](docs/HOSTING.md)

When interacting with Cloudflare, use the cf CLI unless the project has a Wrangler configuration file.
