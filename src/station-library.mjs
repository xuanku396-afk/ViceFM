import { stationFace, stationGenre } from "./vice-view.mjs";
import { formatTime } from "./player-controls.mjs";

const $ = id => document.getElementById(id);
const normalized = value => value.normalize("NFKD").replace(/[\p{M}\p{P}\p{Z}]/gu, "").toLowerCase();

function line(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export function createLibrary({ stations, current, settings, save, tune, prepareTracks }) {
  const dialog = $("library");
  const search = $("search");
  const filters = $("filters");
  const results = $("matches");
  const channels = $("channels");
  const favorites = new Set(settings.favorites);
  const keywords = new WeakMap();
  const more = $("more");
  let matches = [];
  let filter = "all";
  let controller;
  let timer;
  let loading;
  let incomplete;

  function mark(button, station) {
    if (!station) return;
    const saved = favorites.has(station.id);
    if (button.getAttribute("aria-pressed") === String(saved) && button.dataset.id === station.id) return;
    button.dataset.id = station.id;
    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute("aria-label", "收藏 " + station.name);
    button.title = saved ? "取消收藏" : "收藏电台";
  }

  function toggle(station, button) {
    if (favorites.has(station.id)) favorites.delete(station.id);
    else favorites.add(station.id);
    settings.favorites = [...favorites];
    save();
    mark($("favorite"), current());
    if (button) mark(button, station);
    if (filter === "saved" && dialog.open) {
      render();
      filters.querySelector("[aria-pressed=true]").focus();
    }
  }

  $("favorite").addEventListener("click", () => {
    if (current()) toggle(current());
  });

  function row(station, track) {
    const item = document.createElement("div");
    item.className = "channel";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "channel-select";
    if (station === current() && !track) button.setAttribute("aria-current", "true");
    const copy = document.createElement("span");
    const title = track?.title ?? station.name;
    const detail = track ? [track.artist, station.name].filter(Boolean).join(" · ") : stationGenre(station);
    copy.append(line("strong", title), line("small", detail));
    if (station.logo) button.append(stationFace(station));
    button.append(copy);
    button.title = title + " · " + detail;
    button.addEventListener("click", () => {
      dialog.close();
      tune(station, track?.start);
    });
    item.append(button);
    if (track) button.append(line("time", formatTime(track.start)));
    else {
      const like = $("favorite").cloneNode(true);
      like.removeAttribute("id");
      mark(like, station);
      like.addEventListener("click", () => toggle(station, like));
      item.append(like);
    }
    return item;
  }

  function eligible(station) {
    if (filter === "saved") return favorites.has(station.id);
    if (filter === "music") return ["music", "mixtape"].includes(station.kind);
    return filter === "all" || station.kind === filter;
  }

  function appendMatches() {
    const start = results.childElementCount;
    const batch = matches.slice(start, start + 36).map(([station, track]) => row(station, track));
    results.append(...batch);
    more.hidden = results.childElementCount === matches.length;
    if (start) batch[0]?.firstElementChild.focus();
  }
  more.addEventListener("click", appendMatches);

  function renderMatches() {
    const query = normalized(search.value);
    matches = [];
    if (query) {
      for (const station of stations().filter(eligible)) {
        for (const segment of station.segments ?? []) {
          if (!keywords.has(segment)) keywords.set(segment, normalized([segment.title, segment.artist].join(" ")));
          if (keywords.get(segment).includes(query)) matches.push([station, segment]);
        }
      }
    }
    $("matches-heading").hidden = !matches.length;
    $("matches-heading").textContent = "曲目 · " + matches.length;
    results.replaceChildren();
    appendMatches();
    let hint = "";
    if (query && loading) hint = "正在查找曲目…";
    else if (query && incomplete) hint = "部分电台的曲目单暂时无法读取";
    else if (!channels.childElementCount && !matches.length) {
      hint = filter === "saved" && !query ? "点击电台旁的心形按钮，把常听的电台放在这里" : "没有匹配的电台或曲目";
    }
    $("library-hint").textContent = hint;
  }

  function render() {
    const query = normalized(search.value);
    const items = [];
    for (const [index, station] of stations().entries()) {
      const code = String(index + 1).padStart(2, "0");
      if (eligible(station) && (!query || code === query ||
          normalized([station.name, stationGenre(station)].join(" ")).includes(query))) {
        items.push(row(station));
      }
    }
    channels.replaceChildren(...items);
    channels.parentElement.scrollTop = 0;
    renderMatches();
  }

  // Start only after a real search. Fetch small version-checked track lists,
  // never the audio or caption files of every station.
  async function indexTracks(signal) {
    const queue = stations().filter(station => !station.segments && station.sidecars?.tracks);
    async function worker() {
      while (queue.length && !signal.aborted) {
        const station = queue.shift();
        await prepareTracks(station, signal);
        if (!signal.aborted && !station.segments) incomplete = true;
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    if (!signal.aborted) {
      loading = false;
      renderMatches();
    }
  }

  function cancelSearch() {
    clearTimeout(timer);
    controller?.abort();
    controller = undefined;
    loading = incomplete = false;
  }

  search.addEventListener("input", () => {
    if (!normalized(search.value)) cancelSearch();
    else if (!controller) {
      clearTimeout(timer);
      loading = true;
      timer = setTimeout(() => {
        controller = new AbortController();
        indexTracks(controller.signal);
      }, 170);
    }
    render();
  });

  function setFilter(value) {
    filter = value;
    for (const item of filters.children) item.setAttribute("aria-pressed", String(item.dataset.filter === value));
    render();
  }
  filters.addEventListener("click", event => {
    const value = event.target.closest("button")?.dataset.filter;
    if (value) setFilter(value);
  });
  dialog.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.target === search && event.key === "Enter") {
      event.preventDefault();
      dialog.querySelector(".channel-select")?.click();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const choices = [search, ...dialog.querySelectorAll(".channel-select")];
    const next = choices.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1);
    choices[(next + choices.length) % choices.length].focus();
  });

  function open(focusSearch = false) {
    if (dialog.open || !current()) return;
    search.value = "";
    setFilter("all");
    dialog.showModal();
    if (focusSearch) search.focus();
    else $("library-close").focus({ preventScroll: true });
  }
  $("library-open").addEventListener("click", () => open());
  $("library-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  dialog.addEventListener("close", () => {
    cancelSearch();
    matches = [];
    channels.replaceChildren();
    results.replaceChildren();
  });
  return { open, update: station => mark($("favorite"), station) };
}
