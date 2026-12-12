import { supportsOffline } from "./offline-library.mjs";

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const size = bytes => number.format(bytes / (bytes >= 1e9 ? 1e9 : 1e6)) + (bytes >= 1e9 ? " GB" : " MB");

export function installDownloads({ menu, dialog, library, stations, changed }) {
  const title = document.getElementById("settings-title");
  const make = (tag, text, parent, className) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  };
  const entry = make("button", "离线资源", menu, "settings-row settings-action download-entry");
  menu.insertBefore(entry, document.getElementById("stop-radio"));
  entry.type = "button";
  const panel = make("section", "", menu.parentNode, "download-panel");
  panel.hidden = true;
  const controls = make("div", "", panel, "download-controls");
  const summary = make("p", "", panel, "download-summary");
  const feedback = make("p", "", panel, "download-feedback");
  feedback.setAttribute("role", "status");
  const list = make("ul", "", panel, "download-list");
  const failures = new Map();
  const enabled = supportsOffline();
  const decoder = document.createElement("audio");
  let job;
  let removing = false;
  let confirmClear = false;
  let persistent;

  function button(text, parent, action) {
    const item = make("button", text, parent, "settings-header-button");
    item.type = "button";
    item.addEventListener("click", action);
    return item;
  }

  function leave(focus) {
    panel.hidden = true;
    menu.hidden = false;
    title.textContent = "设置";
    confirmClear = false;
    if (focus) entry.focus();
  }

  function variantFor(station) {
    const variants = station.variants ?? [];
    const saved = library.entry(station);
    return (saved.valid && variants.find(variant => variant.sha256 === saved.saved.cachedVariant.sha256)) ||
      variants.find(variant => !variant.query || decoder.canPlayType(variant.query)) || variants[0];
  }

  button("返回", controls, () => leave(true));
  const all = button("下载全部", controls, () => download(stations().filter(station => !library.entry(station).current)));
  const cancel = button("取消剩余下载", controls, () => {
    job.cancelled = true;
    job.controller?.abort();
  });
  const clear = button("清空资源", controls, () => {
    if (!confirmClear) {
      confirmClear = true;
      clear.textContent = "确认清空";
      feedback.textContent = "将移除所有已下载的电台资源。";
    } else remove();
  });

  function render() {
    if (panel.hidden) return;
    const rows = stations().filter(variantFor);
    const saved = rows.filter(station => library.entry(station).current).length;
    const busy = Boolean(job || removing);
    const total = rows.reduce((bytes, station) => bytes + (variantFor(station)?.bytes || 0), 0);
    summary.textContent = saved + " / " + rows.length + " 台可离线 · 已保存 " + size(library.bytesUsed()) +
      " · 全部录音约 " + size(total) +
      (persistent === false ? " · 系统可能回收存储" : "");
    all.disabled = !enabled || busy || saved === rows.length;
    clear.disabled = !enabled || busy || !rows.some(station => library.entry(station).saved);
    clear.textContent = confirmClear ? "确认清空" : "清空资源";
    cancel.hidden = !job;
    const content = document.createDocumentFragment();
    for (const station of rows) {
      const row = make("li", "", content, "download-row");
      const detail = make("div", "", row, "download-detail");
      make("strong", station.name, detail);
      const record = library.entry(station);
      const processing = job?.id === station.id;
      const state = processing ? "下载中" : failures.has(station.id) ? "下载失败" :
        record.current ? "可离线" : record.complete ? "可离线 · 有附件更新" :
          record.valid ? "仅录音已保存 · 可补齐附件" : record.saved ? "副本已失效" : "未下载";
      make("small", state + " · 录音 " + size(variantFor(station).bytes) +
        (record.file ? " · 已保存 " + size(record.file.size + record.saved.assets.reduce((sum, asset) => sum + asset.bytes, 0)) : ""), detail);
      if (processing) {
        const progress = make("progress", "", detail);
        progress.max = variantFor(station).bytes;
        progress.setAttribute("aria-label", station.name + " 下载进度");
        if (job.received !== undefined) progress.value = job.received;
        job.progress = progress;
        job.progressLabel = make("small", job.received === undefined ? "正在校验字幕与美术…" :
          size(job.received) + " / " + size(progress.max), detail);
        button("取消", row, () => job.controller?.abort());
      } else {
        if (!record.current) button(failures.has(station.id) ? "重试" : record.valid ? "更新" : "下载",
          row, () => download([station])).disabled = busy || !enabled;
        if (record.saved) button("删除", row, () => remove([station.id])).disabled = busy;
      }
    }
    list.replaceChildren(content);
  }

  async function download(selected) {
    if (job || removing || !selected.length || !enabled) return;
    navigator.storage.persist?.().then(result => { persistent = result; }).catch(() => {});
    job = { cancelled: false };
    confirmClear = false;
    let completed = 0, failed = 0, cancelled = 0;
    try {
      const bytes = selected.reduce((total, station) => total +
        (library.entry(station).valid ? 0 : variantFor(station).bytes), 0);
      const { quota, usage } = await navigator.storage.estimate?.().catch(() => ({})) ?? {};
      if (Number.isFinite(quota) && Number.isFinite(usage) && bytes > quota - usage)
        throw new DOMException("浏览器剩余空间不足，可分批下载。", "QuotaExceededError");
      for (const station of selected) {
        if (job.cancelled) break;
        const controller = new AbortController();
        job.id = station.id;
        job.controller = controller;
        job.received = undefined;
        job.progress = undefined;
        job.progressLabel = undefined;
        render();
        feedback.textContent = selected.length > 1 ? "正在下载 " + (completed + failed + cancelled + 1) + " / " + selected.length : "";
        let previous = -Infinity;
        try {
          await library.save(station, variantFor(station), controller.signal, (received, total) => {
            const now = performance.now();
            if (now - previous < 100 && received !== total) return;
            previous = now;
            job.received = received;
            if (job.progress?.isConnected) {
              job.progress.value = received;
              job.progressLabel.textContent = size(received) + " / " + size(total);
            }
          });
          failures.delete(station.id);
          completed++;
          changed();
        } catch (error) {
          if (controller.signal.aborted) cancelled++;
          else {
            failed++;
            failures.set(station.id, error.message);
          }
        }
      }
      const latest = [...failures.values()].at(-1);
      feedback.textContent = "完成 " + completed + " 台" + (failed ? " · 失败 " + failed + " 台 · " + latest : "") +
        (job.cancelled || cancelled ? " · 已取消部分下载" : "");
    } catch (error) { feedback.textContent = error.message; }
    finally { job = undefined; render(); }
  }

  async function remove(ids) {
    if (job || removing) return;
    removing = true;
    confirmClear = false;
    render();
    try {
      await library.remove(ids);
      for (const id of ids ?? failures.keys()) failures.delete(id);
      changed();
      feedback.textContent = ids ? "已删除本地副本。" : "已清空电台下载。";
    } catch (error) { feedback.textContent = error.message; }
    finally { removing = false; render(); }
  }

  entry.addEventListener("click", () => {
    panel.hidden = false;
    menu.hidden = true;
    title.textContent = "离线资源";
    if (!enabled) feedback.textContent = "当前浏览器不支持离线存储。请使用 HTTPS 和支持本地下载的浏览器。";
    render();
    controls.firstElementChild.focus();
  });
  dialog.addEventListener("close", () => { if (!panel.hidden) leave(false); });
}
