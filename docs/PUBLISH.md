# Build and acceptance / 构建和验收

## 本机代码与在线播放验收

```sh
python3 -m pip install --require-hashes -r requirements.lock
python3 -m playwright install chromium
node tests/check_digest.mjs
node tests/check_network.mjs
python3 tools/audit_release.py --source-only
python3 tests/check_public.py
python3 tests/check_public.py --private-root ../ViceFM
```

测试需要 FFmpeg 生成临时测试录音。`--private-root` 使用已有库进行 29 台的逐台跨域收听检验。通过 `VICEFM_CHROMIUM` 可选择系统安装的 Chrome。WebKit 的 AAC 路径可用 `--engine webkit` 测试。`tests/check_install.py --headed` 验证 Chrome PWA 安装。公开代码候选的历史可加 `--history` 审计。

## 生产清单获准之后

```sh
python3 tools/build.py --media-manifest /path/to/approved-media-manifest.json
python3 tools/check_media_host.py dist/media-manifest.json --site-origin https://your-account.github.io
python3 tools/audit_release.py --history
python3 tools/build.py --check --zip release/ViceFM-online.zip
```

构建需要 29 项的可定位录音和原版美术映射，并使用公开 HTTPS 对象地址。The Vault Radio 沿用文字标识，5 个播客沿用共用背景。时长和音频哈希取自同版录音。主机检查以少量范围请求验证音频首尾和字节长度，并校验实际曲目及字幕的 SHA-256。完整音频的 SHA-256 应在准备对象时核对。预览的回环清单不能用于生产 ZIP。

在获准发布后，从洁净的公开源码候选仓库发布。按托管清单配置公开媒体入口并填写两个 GitHub 变量，再手动触发 Pages 工作流。 [托管配置](HOSTING.md) · [R2 防护和运维](R2-OPERATIONS.md)在真正的 Pages 地址使用全新配置的浏览器，检查首屏图标、海报、一次点击播放、虚拟时钟与 Q 切台。记录 CDN 域名的 Range 结果、客户端兼容性与资源许可。最后附上经审计的轻量 ZIP 和校验和。

Use patch versions for fixes, minor versions for backwards-compatible features, and major versions for changes that break Media Manifest compatibility. Keep release notes in [CHANGELOG.md](../CHANGELOG.md).
