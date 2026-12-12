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
  let touch;
  let touchFrame;
  let touchProgress;
  let resizeFrame;
  let mobileInsets;
  const gestureSurface = document.createElement("span");
  gestureSurface.className = "dial-gesture-surface";
  gestureSurface.setAttribute("aria-hidden", "true");
  let previousFocus;
  let suppressClickUntil = 0;
  let step = 60;
  let width = innerWidth;
  let height = innerHeight;
  const mobile = matchMedia("(hover: none) and (pointer: coarse)");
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

  // Reserve matching space for the wordmark and controls on both ends.
  // On narrow screens the dock sits on its own row, below the masthead.
  function dockLayout() {
    const stacked = width < 740 && height > 480;
    const small = height <= 480 || width < 740;
    const tools = small ? 128 + width * .037 : 164 + width * .037;
    const inset = stacked ? 0 : Math.min(width / 2 - 42, Math.max(tools, (width - 680) / 2));
    return { inset, size: small ? 42 : 48, spacing: small ? 54 : 64,
      y: stacked ? 88 : small ? 35 : 46 };
  }

  function measureMobileDeck() {
    const style = getComputedStyle(deck);
    const insets = {
      left: parseFloat(style.paddingLeft) || 0, right: parseFloat(style.paddingRight) || 0,
      top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0,
    };
    const nextWidth = deck.clientWidth || innerWidth;
    const nextHeight = deck.clientHeight || innerHeight;
    const changed = !mobileInsets || width !== nextWidth || height !== nextHeight ||
      Object.keys(insets).some(side => insets[side] !== mobileInsets[side]);
    mobileInsets = insets;
    width = nextWidth;
    height = nextHeight;
    return changed;
  }

  function paintMobile(position, duration) {
    const compact = width < 670;
    const dock = dockLayout();
    const dockSize = dock.size;
    const openSize = Math.min(125, Math.max(75, width * .092));
    const openStep = openSize + (compact ? 17 : 30);
    const progress = touchProgress ?? Number(expanded);
    const { left, right, top, bottom } = mobileInsets;
    const size = dockSize + (openSize - dockSize) * progress;
    const center = (width + left - right) / 2;
    const usableHeight = height - top - bottom;
    const dockY = top + dock.y;
    const openY = top + usableHeight * .455;
    const y = dockY + (openY - dockY) * progress;
    const feather = compact ? 38 : 57;
    const margin = dock.inset * (1 - progress);
    step = dock.spacing * (1 - progress) + openStep * progress;
    const moveTime = duration + "ms";
    if (deck.style.getPropertyValue("--move-time") !== moveTime) deck.style.setProperty("--move-time", moveTime);
    const tuning = progress.toFixed(4);
    const body = document.body.style;
    if (body.getPropertyValue("--tune") !== tuning) body.setProperty("--tune", tuning);
    const labelWidth = Math.round(openStep - 5);
    const labelY = Math.round(y + size * .55 + (compact ? 13 : 16));
    const animate = duration > 0 && !motion.matches;
    // An interrupted snap needs its live bounds once. During a drag there are
    // no geometry reads and only tiles intersecting the deck receive writes.
    const previous = animate ? buttons.map(button => {
      if (button.style.visibility === "hidden") return undefined;
      const animation = animationByTile.get(button);
      return animation?.pending || animation?.playState === "running" || animation?.playState === "paused"
        ? button.getBoundingClientRect() : tileGeometry.get(button);
    }) : [];

    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index];
      const label = labels[index];
      const delta = wrapIndex(index - position + buttons.length / 2, buttons.length) - buttons.length / 2;
      const centerX = center + delta * step;
      const selected = button.classList.contains("is-selected");
      const tile = Math.round(size * (selected ? 1.075 : 1));
      const x = Math.round(centerX - tile / 2);
      const tileY = Math.round(y - tile / 2);
      const offscreen = x + tile < left - feather || x > width - right + feather;
      if (offscreen && button.style.visibility === "hidden") continue;
      const before = previous[index];
      animationByTile.get(button)?.cancel();
      animationByTile.delete(button);
      if (offscreen && !before) {
        button.style.visibility = "hidden";
        label.style.visibility = "hidden";
        continue;
      }

      if (button.style.visibility) button.style.visibility = "";
      if (label.style.visibility) label.style.visibility = "";
      const factor = tile / dockSize;
      const transform = "translate(" + x + "px," + tileY + "px) scale(" + factor + ")";
      tileGeometry.set(button, { x, y: tileY, width: tile });
      const dockPixels = dockSize + "px";
      if (button.style.getPropertyValue("--tile") !== dockPixels) button.style.setProperty("--tile", dockPixels);
      button.style.transform = transform;
      const ringUnit = 1 / factor;
      if (selected) button.style.setProperty("--station-ring-unit", ringUnit);
      if (before && (Math.abs(before.x - x) > .5 || Math.abs(before.y - tileY) > .5 ||
          Math.abs(before.width - tile) > .5)) {
        const start = { transform: "translate(" + before.x + "px," + before.y + "px) scale(" + before.width / dockSize + ")" };
        const end = { transform };
        if (selected) {
          start["--station-ring-unit"] = dockSize / before.width;
          end["--station-ring-unit"] = ringUnit;
        }
        const animation = button.animate([start, end], { duration, easing });
        animation.startTime = document.timeline.currentTime;
        animationByTile.set(button, animation);
      }
      const edge = Math.min(centerX - left, width - right - centerX) - margin + (margin ? 0 : feather * .44);
      const opacity = Math.max(0, Math.min(1, edge / feather));
      button.style.opacity = (opacity * (selected ? 1 : .82 + progress * .09)).toFixed(3);
      button.style.pointerEvents = opacity ? "" : "none";
      const blur = progress * Math.max(0, 1 - edge / feather) * 1.25;
      button.classList.toggle("near-edge", blur > 0);
      if (blur > 0) button.style.setProperty("--edge-blur", blur.toFixed(2) + "px");
      button.style.maskImage = progress ? featherAt(x - left, tile, width - left - right, feather) : "none";
      label.style.opacity = (opacity * progress).toFixed(3);
      if (!progress) continue;
      const labelX = Math.round(centerX - labelWidth / 2);
      const labelPixels = labelWidth + "px";
      if (label.style.getPropertyValue("--label-width") !== labelPixels) label.style.setProperty("--label-width", labelPixels);
      label.style.transform = "translate(" + labelX + "px," + labelY + "px)";
      label.style.maskImage = featherAt(labelX - left, labelWidth, width - left - right, feather);
    }
  }

  function paint(position = focus, duration = 208) {
    if (!buttons.length || document.hidden) return;
    if (mobile.matches) {
      paintMobile(position, duration);
      return;
    }
    const compact = width < 670;
    const dock = dockLayout();
    const targetSize = expanded ? Math.min(125, Math.max(75, width * .092)) : dock.size;
    const leading = expanded ? 0 : dock.inset;
    const center = width / 2;
    const y = expanded ? height * .455 : dock.y;
    const feather = compact ? 38 : 57;
    step = expanded ? targetSize + (compact ? 17 : 30) : dock.spacing;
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
    const edgePadding = leading ? 0 : feather;
    for (let index = 0; index < buttons.length; index += 1) {
      const button = buttons[index];
      const label = labels[index];
      const distance = wrapIndex(index - position + buttons.length / 2, buttons.length) - buttons.length / 2;
      const centerX = center + distance * step;
      const foremost = button.classList.contains("is-selected");
      const size = Math.round(targetSize * (foremost ? 1.075 : 1));
      const fromEdge = Math.min(centerX, width - centerX) - leading + edgePadding * .44;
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
      if (button.style.visibility) button.style.visibility = "";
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
      button.style.opacity = (edgeOpacity * (foremost ? 1 : expanded ? .91 : .82)).toFixed(3);
      button.style.pointerEvents = edgeOpacity ? "" : "none";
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

  function close(commit, preservePlayback = false) {
    if (!expanded) return;
    const next = buttons[wrapIndex(focus, buttons.length)];
    expanded = false;
    document.body.classList.remove("is-tuning");
    for (const element of background) element.inert = false;
    if (commit && next) {
      // Selection can synchronously call sync(); draw the return once the focus is resolved.
      committing = true;
      try { select(next.dataset.station, preservePlayback); }
      finally { committing = false; }
    } else {
      const original = indexOf(activeId);
      if (original >= 0) focus = nearest(original);
    }
    updateButtons();
    paint(focus, 310);
    notifyPreview();
    if (previousFocus?.matches(".station")) {
      buttons[wrapIndex(focus, buttons.length)].focus({ preventScroll: true });
    } else if (previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    } else if (deck.contains(document.activeElement)) {
      document.activeElement.blur();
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
      button.title = [station.name, describe(station)].filter(Boolean).join(" · ");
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
    deck.replaceChildren(gestureSurface, ...buttons.flatMap((button, index) => [button, labels[index]]));
    if (mobile.matches) measureMobileDeck();
    focus = Math.max(0, current);
    activeId = selected;
    updateButtons();
    paint(focus, 0);
  }

  motion.addEventListener("change", () => paint(focus, 0));
  function resize(force = false) {
    if (resizeFrame || document.hidden) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (mobile.matches) {
        if (!measureMobileDeck() && force !== true) return;
        finishTouch(false);
      } else {
        width = innerWidth;
        height = innerHeight;
        for (const label of labels) {
          label.style.removeProperty("visibility");
          label.style.removeProperty("opacity");
          label.style.removeProperty("transform");
        }
      }
      paint(focus, 0);
    });
  }
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", () => { if (mobile.matches) resize(); });
  mobile.addEventListener("change", () => resize(true));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
      cancelAnimationFrame(touchFrame);
      touchFrame = 0;
      finishTouch(false);
    } else {
      updateButtons();
      notifyPreview();
      resize(true);
    }
  });

  document.addEventListener("keydown", event => {
    const control = event.target.closest("input:not([type=range]),textarea,select,[contenteditable=true],dialog");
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
    finishTouch(false);
    if (expanded && !gesture) close(false);
  });

  deck.addEventListener("click", event => {
    const button = event.target.closest("button[data-station]");
    if (!button || performance.now() < suppressClickUntil) return;
    const index = indexOf(button.dataset.station);
    if (index < 0) return;
    if (expanded) {
      focus = nearest(index);
      close(true, mobile.matches);
    } else {
      select(button.dataset.station);
      focusAt(nearest(index));
    }
  });

  deck.addEventListener("contextmenu", event => {
    if (gesture || touch) event.preventDefault();
  });

  function beginTouch(event) {
    if (!event.isPrimary || event.button !== 0 || held && !expanded || document.querySelector("dialog[open]")) return;
    if (!event.target.closest(".station, .dial-gesture-surface")) return;
    const { left, right } = mobileInsets;
    if (event.clientX < Math.max(24, left) || event.clientX > width - Math.max(24, right)) return;
    touch = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
      dx: 0, dy: 0, speed: 0, at: performance.now(), from: focus, spacing: step, opened: expanded };
  }

  function drawTouch() {
    touchFrame = 0;
    if (!touch || document.hidden) return;
    if (touch.axis === "x") {
      const position = touch.from - touch.dx / touch.spacing;
      const next = Math.round(position);
      if (next !== focus) {
        focus = next;
        updateButtons();
        notifyPreview();
      }
      paint(position, 0);
    } else if (touch.axis === "y") {
      const travel = Math.min(250, Math.max(105, height * .29));
      touchProgress = Math.max(0, Math.min(1, Number(touch.opened) + touch.dy / travel));
      paint(focus, 0);
    }
  }

  function moveTouch(event) {
    const dx = event.clientX - touch.startX;
    const dy = event.clientY - touch.startY;
    if (!touch.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
      touch.moved = true;
      if (Math.abs(dx) > Math.abs(dy) * 1.22) touch.axis = touch.opened ? "x" : "ignore";
      else if (Math.abs(dy) > Math.abs(dx) * 1.22) touch.axis = "y";
      else return;
      if (touch.axis !== "ignore") {
        if (event.isTrusted) deck.setPointerCapture(event.pointerId);
        document.body.classList.add("is-touch-dragging");
      }
    }
    const now = performance.now();
    const change = touch.axis === "x" ? dx - touch.dx : dy - touch.dy;
    const speed = change / Math.max(8, now - touch.at);
    touch.speed = touch.speed * .5 + speed * .5;
    touch.dx = dx;
    touch.dy = dy;
    touch.at = now;
    if (touch.axis !== "ignore" && !touchFrame) touchFrame = requestAnimationFrame(drawTouch);
  }

  function finishTouch(commit) {
    if (!touch) return;
    cancelAnimationFrame(touchFrame);
    if (touchFrame) drawTouch();
    touchFrame = 0;
    const previous = touch;
    touch = null;
    if (previous.moved) suppressClickUntil = performance.now() + 125;
    if (!previous.axis) return;
    touchProgress = undefined;
    document.body.classList.remove("is-touch-dragging");
    if (previous.axis === "ignore") return;
    if (document.hidden) {
      if (previous.axis === "x") focus = previous.from;
      return;
    }
    const speed = performance.now() - previous.at < 120 ? previous.speed : 0;
    if (previous.axis === "x") {
      const drift = Math.max(-1.75, Math.min(1.75, speed * 105 / previous.spacing));
      const index = commit ? Math.round(previous.from - previous.dx / previous.spacing - drift) : previous.from;
      focusAt(index, false, 240);
      return;
    }
    const direction = previous.opened ? -1 : 1;
    const distance = previous.dy * direction;
    if (commit && (distance > 50 || (distance > 23 && speed * direction > .35))) {
      if (previous.opened) close(true, true);
      else open();
    } else paint(focus, 240);
  }

  deck.addEventListener("pointerdown", event => {
    if (event.pointerType === "touch" && mobile.matches) {
      beginTouch(event);
      return;
    }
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
    if (touch?.id === event.pointerId) {
      moveTouch(event);
      return;
    }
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
    if (touch?.id === event.pointerId) {
      finishTouch(commit);
      return;
    }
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

