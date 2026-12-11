const plugin = globalThis.Capacitor?.Plugins?.ViceNative;
const stationId = value => value && "gta-vi:" + value;
const nativeId = value => value?.replace(/^gta-vi:/, "");

export const androidPlatform = {
  available: Boolean(plugin && globalThis.Capacitor.isNativePlatform()),
  manifestURL: async () => (await plugin.manifest()).url,
  createRadio,
  installResources,
};

function createRadio({ onChange, onFailure, onSelection }) {
  let current = {}, stamp = performance.now();
  let pending, generation = 0, live = true;
  let disposed = false, subscribed;
  let statusTimer, spectrumTimer, statusSampling = false, spectrumSampling = false, meterEnabled = false;
  const spectrum = new Float32Array(11);
  let peak = 0;

  function snapshot() {
    const elapsed = current.playing ? Math.min(.75, (performance.now() - stamp) / 1000) : 0;
    const time = Math.min(current.duration || 0, (current.time || 0) + elapsed);
    return {
      selected: stationId(current.selected), audible: current.ready ? stationId(current.audible) : undefined,
      ready: Boolean(current.ready), playing: Boolean(current.playing), intent: Boolean(current.intent),
      duration: current.duration || 0, time,
    };
  }

  function syncMeters() {
    const enabled = !disposed && !document.hidden && current.playing &&
      !motion.matches;
    if (Boolean(enabled) !== meterEnabled) {
      meterEnabled = Boolean(enabled);
      plugin.meter({ enabled: meterEnabled }).catch(() => {});
    }
    if (!enabled) {
      clearTimeout(spectrumTimer);
      spectrumTimer = undefined;
      spectrum.fill(0);
      peak = 0;
    } else if (spectrumTimer === undefined && !spectrumSampling) {
      spectrumTimer = setTimeout(readMeter, 0);
    }
  }

  async function readMeter() {
    spectrumTimer = undefined;
    spectrumSampling = true;
    try {
      const { levels } = await plugin.spectrum();
      if (meterEnabled && levels.length === spectrum.length) {
        spectrum.set(levels);
        peak = Math.max(...spectrum);
      }
    } catch { peak = 0; }
    spectrumSampling = false;
    if (meterEnabled) spectrumTimer = setTimeout(readMeter, 45);
  }

  function apply(next, notify = true) {
    if (disposed || pending !== undefined) return;
    const previous = current;
    current = next;
    stamp = performance.now();
    syncMeters();
    if (!notify) return;
    if (next.error && (previous.error !== next.error || previous.failed !== next.failed)) {
      onFailure(stationId(next.failed), next.playing ? stationId(next.audible) : undefined, next.error);
    } else if (next.selected && (!next.error || next.playing) &&
        (previous.selected !== next.selected || previous.intent !== next.intent)) {
      onSelection(stationId(next.selected), Boolean(next.intent));
    }
    onChange();
  }

  function takeSample() {
    statusTimer = undefined;
    if (document.hidden || disposed || statusSampling) return;
    statusSampling = true;
    const token = generation;
    plugin.snapshot().then(next => {
      if (token === generation) apply(next);
    }).catch(() => {}).finally(() => {
      statusSampling = false;
      if (!disposed && !document.hidden) statusTimer ??= setTimeout(takeSample, 220);
    });
  }

  function visible() {
    clearTimeout(statusTimer);
    statusTimer = undefined;
    syncMeters();
    if (!document.hidden) statusTimer = setTimeout(takeSample, 0);
  }

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change", syncMeters);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    disposed = true;
    clearTimeout(statusTimer);
    syncMeters();
    subscribed?.remove();
  });

  return {
    snapshot,
    async restore() {
      subscribed = await plugin.addListener("playback", update => apply(update));
      try { apply(await plugin.snapshot(), false); }
      finally { visible(); }
      return snapshot();
    },
    tune(station, time) {
      const token = ++generation;
      pending = token;
      plugin.tune({ id: nativeId(station.id), time, live }).then(next => {
        if (pending !== token) return;
        pending = undefined;
        apply(next);
      }).catch(error => {
        if (pending !== token) return;
        pending = undefined;
        onFailure(station.id, snapshot().audible, error.message || "录音暂时无法播放");
        onChange();
      });
      return true;
    },
    seekTo(time) {
      if (!current.audible) return;
      const token = ++generation;
      plugin.seek({ id: current.audible, time }).then(next => {
        if (token === generation) apply(next);
      }).catch(() => {});
    },
    stop() {
      const token = ++generation;
      pending = token;
      current = {};
      syncMeters();
      const finish = () => {
        if (pending !== token) return;
        pending = undefined;
        onChange();
      };
      plugin.stop().then(finish, finish);
    },
    warm() {},
    setMode(mode) {
      live = mode !== "resume";
      plugin.mode({ live }).catch(() => {});
    },
    readSpectrum(bands) {
      bands.set(spectrum);
      return peak;
    },
  };
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const statuses = {
  none: "未下载", queued: "等待下载", downloading: "下载中", downloaded: "可离线收听",
  paused: "已暂停", failed: "下载失败", "no-space": "空间不足", corrupt: "校验失败",
};
const size = value => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(value / 1048576) + " MB";

function installResources(menu, dialog) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "./android-resources.css";
  document.head.append(link);
  const entry = make("button", "资源管理", "settings-row settings-action");
  entry.type = "button";
  menu.insertBefore(entry, document.getElementById("stop-radio"));
  const section = make("section", "", "android-resources");
  section.hidden = true;
  menu.after(section);
  const title = document.getElementById("settings-title");
  let timer, refreshing = false, rows = [], busy = false;
  const selections = new Set();
  const items = new Map();

  function button(label, action) {
    const control = make("button", label, "settings-header-button");
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  }

  const controls = make("div", "", "resource-controls");
  const overview = make("p", "", "resource-overview");
  const message = make("p", "", "resource-feedback");
  message.setAttribute("role", "status");
  const wifiLabel = make("label", "仅 Wi-Fi 下载 ");
  const wifi = make("input");
  wifi.type = "checkbox";
  wifi.addEventListener("change", () => action("wifi", [], wifi.checked));
  wifiLabel.append(wifi);
  const list = make("ul", "", "resource-list");
  list.setAttribute("aria-label", "频道下载状态");
  const selected = () => [...selections];

  async function run(handler) {
    if (busy) return;
    busy = true;
    try {
      message.textContent = "";
      await handler();
    } catch (error) { message.textContent = error.message || "操作失败"; }
    finally { busy = false; }
  }

  function action(name, ids, wifi) {
    return run(async () => {
      if (name !== "wifi" && !ids.length) {
        message.textContent = "请先选择频道";
        return;
      }
      await plugin.downloads({ action: name, ids, wifi });
      await refresh();
    });
  }

  function leave(focus) {
    section.hidden = true;
    menu.hidden = false;
    title.textContent = "设置";
    clearTimeout(timer);
    if (focus) entry.focus();
  }

  controls.append(button("返回", () => leave(true)),
    button("下载所选", () => action("download", selected())),
    button("全部下载", () => action("download", rows.map(row => row.id))),
    button("暂停所选", () => action("pause", selected())),
    button("取消所选", () => action("cancel", selected())),
    button("删除所选", () => action("delete", selected())), wifiLabel,
    button("检查节目与字幕更新", () => run(async () => {
      message.textContent = "正在校验更新…";
      const { updated } = await plugin.updateCatalog();
      if (updated) location.reload();
      else message.textContent = "已经是最新版本";
    })));
  section.append(controls, overview, message, list);

  function itemFor(row) {
    if (items.has(row.id)) return items.get(row.id);
    const item = make("li", "", "resource-row");
    const select = make("input");
    select.type = "checkbox";
    select.setAttribute("aria-label", "选择 " + row.name);
    select.addEventListener("change", () => {
      if (select.checked) selections.add(row.id);
      else selections.delete(row.id);
    });
    const label = make("strong", row.name);
    const status = make("small");
    const progress = make("progress");
    progress.max = row.bytes;
    progress.setAttribute("aria-label", row.name + " 下载进度");
    const primary = button("下载", () => action(
      item.dataset.state === "downloading" || item.dataset.state === "queued" ? "pause" : "download", [row.id]));
    const remove = button("删除", () => action(item.dataset.state === "downloaded" ? "delete" : "cancel", [row.id]));
    const info = make("div");
    info.append(label, status, progress);
    item.append(select, info, primary, remove);
    list.append(item);
    const record = { item, status, progress, primary, remove };
    items.set(row.id, record);
    return record;
  }

  async function refresh() {
    if (refreshing || section.hidden || document.hidden) return;
    clearTimeout(timer);
    refreshing = true;
    try {
      const data = await plugin.resources();
      rows = data.stations;
      setText(overview, "已下载 " + size(data.downloaded) + " · 临时占用 " + size(data.temporary) + " · 可用 " + size(data.free));
      wifi.checked = data.wifi;
      for (const row of rows) {
        const { item, status, progress, primary, remove } = itemFor(row);
        item.dataset.state = row.state;
        setText(status, (!data.online && row.state === "none" ? "离线不可播放" : statuses[row.state])
          + " · " + size(row.bytes));
        progress.max = row.bytes;
        progress.value = row.received;
        progress.hidden = row.state === "none" || row.state === "downloaded";
        primary.hidden = row.state === "downloaded";
        setText(primary, ["downloading", "queued"].includes(row.state) ? "暂停" :
          row.state === "paused" ? "继续" : ["failed", "corrupt", "no-space"].includes(row.state) ? "重试" : "下载");
        remove.hidden = row.state === "none";
        setText(remove, row.state === "downloaded" ? "删除" : "取消");
      }
    } catch (error) { message.textContent = error.message; }
    finally {
      refreshing = false;
      if (!section.hidden && !document.hidden) timer = setTimeout(refresh, 850);
    }
  }

  entry.addEventListener("click", () => {
    section.hidden = false;
    menu.hidden = true;
    title.textContent = "资源管理";
    controls.firstElementChild.focus();
    refresh();
  });
  dialog.addEventListener("close", () => { if (!section.hidden) leave(false); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else refresh();
  });
}
