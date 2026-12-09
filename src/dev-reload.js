(function () {
  const revision = document.currentScript.dataset.revision;

  // Reload once when the development worker takes over from the offline worker.
  const worker = navigator.serviceWorker;
  if (worker?.controller) {
    worker.addEventListener("controllerchange", () => location.reload(), { once: true });
  }

  async function check() {
    try {
      const response = await fetch("./__vicefm_revision", { cache: "no-store" });
      if (response.ok && await response.text() !== revision) {
        location.reload();
        return;
      }
    } catch { /* The development server may be restarting. */ }
    setTimeout(check, 1000);
  }

  setTimeout(check, 1000);
})();
