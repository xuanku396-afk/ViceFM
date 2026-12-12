export function installFullscreen(button, notify, onChange) {
  const root = document.documentElement;
  const supported = () => Boolean((document.fullscreenEnabled !== false && root.requestFullscreen) ||
    (document.webkitFullscreenEnabled !== false && root.webkitRequestFullscreen));
  const active = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  function update() {
    const full = active();
    button.setAttribute("aria-pressed", String(full));
    button.setAttribute("aria-label", full ? "退出全屏" : "全屏");
    button.title = button.getAttribute("aria-label") + " (F)";
    onChange(full);
  }
  function unavailable() { notify("当前浏览器无法全屏，可使用车机浏览器的全屏菜单。"); }
  button.addEventListener("click", async () => {
    if (!supported()) { unavailable(); return; }
    try {
      if (active()) await (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
      else if (root.requestFullscreen && document.fullscreenEnabled !== false)
        await root.requestFullscreen({ navigationUI: "hide" });
      else await root.webkitRequestFullscreen();
    } catch { unavailable(); }
  });
  for (const event of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(event, update);
  button.hidden = !supported();
  update();
}
