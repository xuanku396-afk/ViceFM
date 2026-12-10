const wrapIndex = (index, total) => ((index % total) + total) % total;

function makeStationRing() {
  const namespace = "http://www.w3.org/2000/svg";
  const ring = document.createElementNS(namespace, "svg");
  ring.classList.add("station-ring");
  ring.setAttribute("aria-hidden", "true");
  const stroke = document.createElementNS(namespace, "rect");
  stroke.setAttribute("width", "100%");
  stroke.setAttribute("height", "100%");
  stroke.setAttribute("rx", "22%");
  stroke.setAttribute("vector-effect", "non-scaling-stroke");
  ring.append(stroke);
  return ring;
}

export function createStationDeck(deck, { select, preview, face, describe }) {
  const background = document.querySelectorAll(".masthead, .listening, .radio-status");
  let buttons = [];
  let labels = [];
  let lastPreview;
  let activeId;
  let focus = 0;
  let expanded = false;
  let committing = false;
  let held = false;
  let gesture;
  let previousFocus;
  let suppressClickUntil = 0;
  let step = 60;
  let width = innerWidth;
  let height = innerHeight;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const animationByTile = new WeakMap();
  const tileGeometry = new WeakMap();
  const easing = getComputedStyle(document.documentElement).getPropertyValue("--spring").trim();

  function nearest(index) {
    const half = Math.floor(buttons.length / 2);
    return focus + wrapIndex(index - focus + half, buttons.length) - half;
  }

  function indexOf(id) {
    return buttons.findIndex(button => button.dataset.station === id);
  }

  function featherAt(left, size, width, feather) {
    if (left < feather) return "linear-gradient(90deg, transparent " + -left + "px, #000 " + (feather - left) + "px)";
    const overflow = left + size - width;
    if (overflow > -feather) return "linear-gradient(270deg, transparent " + overflow + "px, #000 " + (feather + overflow) + "px)";
    return "none";
  }

  function paint(position = focus, duration = 208) {
    if (!buttons.length) return;
    const compact = width < 670;
    const base = compact ? 46 : 54;
    const targetSize = expanded ? Math.min(125, Math.max(75, width * .092)) : base;
    const leading = expanded || compact ? 0 : Math.max(168, Math.min(75, width * .041) + 145);
    const center = (width + leading) / 2;
    const y = expanded ? height * .455 : compact ? 92 : 59;
    const feather = compact ? 38 : 57;
    step = targetSize + (expanded ? compact ? 17 : 30 : compact ? 11 : 14);
    // A settled tile is at its last painted geometry. Only interrupted animations
    // need a layout read to start the next interpolation from their actual position.
    const animate = duration > 0 && !motion.matches;
    const previous = animate ? buttons.map(button => {
      const animation = animationByTile.get(button);
      if (animation?.pending || animation?.playState === "running" || animation?.playState === "paused") {
        return button.getBoundingClientRect();
      }
      return tileGeometry.get(button) ?? button.getBoundingClientRect();
    }) : [];
    const moveTime = duration + "ms";
    if (deck.style.getPropertyValue("--move-time") !== moveTime) deck.style.setProperty("--move-time", moveTime);
    const tuning = expanded ? "1.0000" : "0.0000";
    if (document.body.style.getPropertyValue("--tune") !== tuning) document.body.style.setProperty("--tune", tuning);
    const labelWidth = Math.round(step - 5);
    const labelTop = Math.round(y + targetSize * .55 + (compact ? 13 : 16));
    const edgePadding = expanded || compact ? feather : 0;
    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index];
      const label = labels[index];
      const distance = wrapIndex(index - position + buttons.length / 2, buttons.length) - buttons.length / 2;
      const centerX = center + distance * step;
      const foremost = button.classList.contains("is-selected");
      const size = Math.round(targetSize * (foremost ? 1.075 : 1));
      const fromEdge = Math.min(centerX - leading + edgePadding * .44, width - centerX + edgePadding * .44);
      const edgeOpacity = Math.max(0, Math.min(1, fromEdge / feather));
      const x = Math.round(centerX - size / 2);
      const top = Math.round(y - size / 2);
      const before = previous[index];
      tileGeometry.set(button, { x, y: top, width: size, left: x, right: x + size });
      const wrapped = before && ((before.right <= 0 && x >= width)
        || (before.left >= width && x + size <= 0));
      // Even offscreen tiles keep animating vertically so a reversal can bring them in at the same height.
      const initialX = wrapped && x < 0 ? Math.min(x, -before.width) : wrapped ? x : before?.x;
      button.classList.toggle("position-wrap", Boolean(wrapped));
      const finalTransform = "translate(" + x + "px," + top + "px)";
      animationByTile.get(button)?.cancel();
      button.style.setProperty("--tile", size + "px");
      button.style.transform = finalTransform;
      if (before && (Math.abs(initialX - x) > .5 ||
          Math.abs(before.y - top) > .5 || Math.abs(before.width - size) > .5)) {
        const scale = before.width / size;
        const initialTransform = "translate(" + initialX + "px," + before.y + "px) scale(" + scale + ")";
        const start = { transformOrigin: "top left", transform: initialTransform };
        const end = { transformOrigin: "top left", transform: finalTransform };
        if (foremost) {
          // Counter the tile's scale for the ring spacing. Its SVG stroke stays in screen pixels.
          start["--station-ring-unit"] = String(1 / scale);
          end["--station-ring-unit"] = "1";
        }
        const animation = button.animate([start, end], { duration, easing });
        animation.startTime = document.timeline.currentTime;
        animationByTile.set(button, animation);
      }
      button.style.opacity = (edgeOpacity * (foremost ? 1 : .91)).toFixed(3);
      const blur = expanded ? Math.max(0, 1 - fromEdge / feather) * 1.25 : 0;
      button.classList.toggle("near-edge", blur > 0);
      button.style.setProperty("--edge-blur", blur.toFixed(2) + "px");
      button.style.maskImage = expanded ? featherAt(x, size, width, feather) : "none";
      // Keep the labels in the chooser while they fade. Only the icons return to the top.
      if (!expanded) continue;
      label.classList.toggle("position-wrap", Boolean(wrapped));
      label.style.setProperty("--label-width", labelWidth + "px");
      const labelY = button.classList.contains("has-no-picture") ? Math.round(y - 13) : labelTop;
      label.style.setProperty("--label-top", labelY + "px");
      const labelLeft = Math.round(centerX - labelWidth / 2);
      label.style.setProperty("--label-left", labelLeft + "px");
      label.style.maskImage = featherAt(labelLeft, labelWidth, width, feather);
      label.style.setProperty("--label-opacity", edgeOpacity.toFixed(3));
    }
  }

  function notifyPreview() {
    const id = expanded ? buttons[wrapIndex(focus, buttons.length)]?.dataset.station : undefined;
    if (id === lastPreview) return;
    lastPreview = id;
    preview?.(id);
  }

  function updateButtons() {
    if (!buttons.length) return;
    const focused = wrapIndex(focus, buttons.length);
    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index];
      const selected = button.dataset.station === activeId;
      const current = String(selected);
      if (button.getAttribute("aria-current") !== current) button.setAttribute("aria-current", current);
      button.classList.toggle("is-focused", expanded && focused === index);
      button.classList.toggle("is-selected", expanded ? focused === index : selected);
      const tab = index === focused ? 0 : -1;
      if (button.tabIndex !== tab) button.tabIndex = tab;
    }
  }

  function focusAt(index, moveFocus = false, duration = 208) {
    if (!buttons.length) return;
    focus = index;
    updateButtons();
    paint(focus, duration);
    notifyPreview();
    if (moveFocus) buttons[wrapIndex(index, buttons.length)].focus({ preventScroll: true });
  }

  function open(index = focus, keyboard = false) {
    if (!buttons.length) return;
    if (!expanded) previousFocus = document.activeElement;
    expanded = true;
    document.body.classList.add("is-tuning");
    for (const element of background) element.inert = true;
    focusAt(index, keyboard, 310);
  }

  function close(commit) {
    if (!expanded) return;
    const next = buttons[wrapIndex(focus, buttons.length)];
    expanded = false;
    document.body.classList.remove("is-tuning");
    for (const element of background) element.inert = false;
    if (commit && next) {
      // Selection can synchronously call sync(); draw the return once the focus is resolved.
      committing = true;
      try { select(next.dataset.station); }
      finally { committing = false; }
    } else {
      const original = indexOf(activeId);
      if (original >= 0) focus = nearest(original);
    }
    updateButtons();
    paint(focus, 310);
    notifyPreview();
    if (previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  }

  function sync(id) {
    if (activeId === id) return;
    activeId = id;
    const index = indexOf(id);
    if (index < 0) return;
    if (committing) focus = nearest(index);
    else focusAt(nearest(index));
  }

  function setStations(stations, selected) {
    const current = stations.findIndex(station => station.id === selected);
    labels = [];
    buttons = stations.map(station => {
      const button = document.createElement("button");
      button.className = "station";
      button.type = "button";
      button.dataset.station = station.id;
      button.setAttribute("aria-label", station.name);
      const mark = face(station);
      button.classList.toggle("has-no-picture", !station.logo);
      const fallback = document.createElement("span");
      fallback.className = "station-fallback";
      fallback.textContent = station.name;
      fallback.setAttribute("aria-hidden", "true");
      const copy = document.createElement("span");
      copy.className = "station-copy";
      copy.setAttribute("aria-hidden", "true");
      const name = document.createElement("strong");
      name.textContent = station.name;
      const subtitle = document.createElement("small");
      subtitle.textContent = describe(station);
      copy.append(name, subtitle);
      labels.push(copy);
      button.append(mark, fallback, makeStationRing());
      return button;
    });
    deck.replaceChildren(...buttons.flatMap((button, index) => [button, labels[index]]));
    focus = Math.max(0, current);
    activeId = selected;
    updateButtons();
    paint(focus, 0);
  }

  motion.addEventListener("change", () => paint(focus, 0));
  window.addEventListener("resize", () => {
    width = innerWidth;
    height = innerHeight;
    paint(focus, 0);
  });

  document.addEventListener("keydown", event => {
    const control = event.target.closest("input,textarea,select,[contenteditable=true],dialog");
    if (control || event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
    if (event.key.toLowerCase() === "q" && buttons.length) {
      event.preventDefault();
      if (!held && !event.repeat) {
        held = true;
        open(focus, true);
      }
    } else if (expanded && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      focusAt(focus + (event.key === "ArrowRight" ? 1 : -1), true);
    } else if (expanded && event.key === "Escape") {
      event.preventDefault();
      held = false;
      close(false);
    }
  });
  document.addEventListener("keyup", event => {
    if (event.key.toLowerCase() !== "q" || !held) return;
    held = false;
    close(true);
  });
  window.addEventListener("blur", () => {
    held = false;
    if (expanded && !gesture) close(false);
  });

  deck.addEventListener("click", event => {
    const button = event.target.closest("button[data-station]");
    if (!button || performance.now() < suppressClickUntil) return;
    const index = indexOf(button.dataset.station);
    if (index < 0) return;
    if (expanded) {
      focus = nearest(index);
      close(true);
    } else {
      select(button.dataset.station);
      focusAt(nearest(index));
    }
  });

  deck.addEventListener("contextmenu", event => {
    if (gesture) event.preventDefault();
  });

  deck.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || !event.target.closest("button")) return;
    gesture = { id: event.pointerId, start: event.clientX, startY: event.clientY,
      at: performance.now(), x: event.clientX, position: focus, speed: 0, dragged: false };
    if (event.pointerType === "touch") {
      gesture.timer = setTimeout(() => {
        if (gesture && !gesture.dragged) open();
      }, 240);
    }
  });
  window.addEventListener("pointermove", event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const displacement = event.clientX - gesture.start;
    if (!gesture.dragged && Math.abs(event.clientY - gesture.startY) > 10 && Math.abs(displacement) < 7) {
      clearTimeout(gesture.timer);
      return;
    }
    if (!gesture.dragged && Math.abs(displacement) < 7) return;
    const started = !gesture.dragged;
    if (started) {
      clearTimeout(gesture.timer);
      gesture.dragged = true;
    }
    const now = performance.now();
    const movement = event.clientX - gesture.x;
    const speed = movement / Math.max(8, now - gesture.at);
    gesture.speed = gesture.speed * .54 + speed * .46;
    gesture.x = event.clientX;
    gesture.at = now;
    gesture.position -= movement / step;
    focus = Math.round(gesture.position);
    if (started && !expanded) open(focus);
    else {
      updateButtons();
      paint(gesture.position, 95);
      notifyPreview();
    }
  }, { passive: true });

  function finishGesture(event, commit) {
    if (!gesture || event.pointerId !== gesture.id) return;
    clearTimeout(gesture.timer);
    const previous = gesture;
    gesture = null;
    if (!expanded || (!previous.dragged && held)) return;
    if (previous.dragged) {
      const inertia = performance.now() - previous.at < 125
        ? Math.max(-2.2, Math.min(2.2, previous.speed * .65)) : 0;
      focus = Math.round(previous.position - inertia);
      if (held) focusAt(focus);
    }
    suppressClickUntil = performance.now() + 280;
    if (!held) close(commit);
  }
  window.addEventListener("pointerup", event => finishGesture(event, true), { passive: true });
  window.addEventListener("pointercancel", event => finishGesture(event, false), { passive: true });

  deck.addEventListener("wheel", event => {
    if (!buttons.length || (!expanded && Math.abs(event.deltaX) < 1)) return;
    event.preventDefault();
    const delta = Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(delta) < 8) return;
    focusAt(focus + Math.sign(delta));
  }, { passive: false });

  return { setStations, sync };
}

