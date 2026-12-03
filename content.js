if (!globalThis.__imageTrayLoaded) {
  globalThis.__imageTrayLoaded = true;
  installTrayDrop();
}

function installTrayDrop() {
  const TRAY_TYPE = "application/x-image-tray";
  const port = chrome.runtime.connect({ name: "image-tray" });
  let active = null;
  let hint = null;

  port.onMessage.addListener((message) => {
    if (message?.type === "start" && message.id) {
      active = { id: message.id, name: message.name || "image" };
      showHint(active.name);
      return;
    }
    if (message?.type === "end") {
      active = null;
      hideHint();
    }
  });

  window.addEventListener(
    "dragover",
    (event) => {
      if (!isTrayDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    },
    true,
  );

  window.addEventListener(
    "drop",
    (event) => {
      if (!isTrayDrag(event)) return;
      if (hasRealNativeFile(event.dataTransfer)) {
        active = null;
        hideHint();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const id = idFromEvent(event) || active?.id;
      const point = { x: event.clientX, y: event.clientY, target: event.target };
      active = null;
      hideHint();
      if (!id) return;
      deliverTrayFile(id, point);
    },
    true,
  );

  function isTrayDrag(event) {
    if (active?.id) return true;
    const types = event.dataTransfer?.types;
    if (!types) return false;
    for (const type of types) {
      if (type === TRAY_TYPE) return true;
    }
    return false;
  }

  function idFromEvent(event) {
    try {
      return event.dataTransfer?.getData(TRAY_TYPE) || "";
    } catch {
      return "";
    }
  }

  function showHint(name) {
    if (!isTopFrame()) return;
    if (!hint) {
      hint = document.createElement("div");
      hint.setAttribute("role", "status");
      hint.style.cssText = [
        "position:fixed",
        "left:16px",
        "bottom:16px",
        "z-index:2147483647",
        "max-width:min(360px, calc(100vw - 32px))",
        "padding:10px 12px",
        "border-radius:10px",
        "background:#1b1c1f",
        "color:#fff",
        "font:600 13px/1.4 Segoe UI, system-ui, sans-serif",
        "box-shadow:0 8px 24px rgba(0,0,0,.28)",
        "pointer-events:none",
      ].join(";");
      (document.documentElement || document.body).append(hint);
    }
    hint.textContent = `Drop to upload ${name}`;
  }

  function hideHint() {
    hint?.remove();
    hint = null;
  }
}

function isTopFrame() {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

function hasRealNativeFile(dataTransfer) {
  const files = dataTransfer?.files;
  if (!files) return false;
  for (const file of files) {
    if (file.size > 1024) return true;
  }
  return false;
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function deliverTrayFile(id, point) {
  const transfer = chrome.runtime.connect({ name: "image-tray-file" });
  const parts = [];
  let meta = null;
  let received = 0;
  let settled = false;

  const timeout = setTimeout(() => {
    report({ status: "failed", error: "Reading the image took too long." });
  }, 120000);

  function report(status) {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    try {
      transfer.postMessage(status);
    } catch {
      // The panel already stopped the transfer.
    }
  }

  transfer.onMessage.addListener((message) => {
    if (!message || settled) return;
    if (message.error) {
      settled = true;
      clearTimeout(timeout);
      try {
        transfer.disconnect();
      } catch {
        // Already closed.
      }
      return;
    }
    if (message.name) meta = message;
    if ("chunk" in message) {
      if (typeof message.chunk !== "string") {
        report({ status: "failed", error: "The image bytes arrived in the wrong format." });
        return;
      }
      const bytes = base64ToBytes(message.chunk);
      received += bytes.byteLength;
      parts.push(bytes);
      try {
        transfer.postMessage({ ack: true });
      } catch {
        report({ status: "failed", error: "The image transfer stopped." });
      }
      return;
    }
    if (!message.done) return;
    if (!meta?.name) {
      report({ status: "failed", error: "The image name was missing." });
      return;
    }
    if (received !== meta.size) {
      report({
        status: "failed",
        error: `The image arrived incomplete (${received} bytes of ${meta.size}). Try the drop again.`,
      });
      return;
    }
    const file = new File(parts, meta.name, {
      type: meta.type || "application/octet-stream",
      lastModified: meta.lastModified || Date.now(),
    });
    parts.length = 0;
    if (file.size !== meta.size) {
      report({
        status: "failed",
        error: `The image arrived incomplete (${file.size} bytes of ${meta.size}). Try the drop again.`,
      });
      return;
    }
    try {
      placeFile(file, point);
    } catch {
      report({ status: "failed", error: "The page did not accept the image." });
      return;
    }
    report({ status: "delivered", name: file.name });
  });

  transfer.postMessage({ id });
}

function placeFile(file, point) {
  const input = fileInputAt(point);
  if (input) {
    const list = new DataTransfer();
    list.items.add(file);
    input.files = list.files;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return;
  }

  const target = dropTargetAt(point);
  for (const type of ["dragenter", "dragover", "drop"]) {
    target.dispatchEvent(fileDragEvent(type, file, point));
  }
}

function fileInputAt(point) {
  const seen = [];
  const hit = document.elementFromPoint(point.x, point.y);
  if (hit) seen.push(hit);
  if (point.target instanceof Element) seen.push(point.target);
  for (const element of seen) {
    if (element instanceof HTMLInputElement && element.type === "file" && !element.disabled) {
      return element;
    }
    const control = element.closest?.("label")?.control;
    if (control instanceof HTMLInputElement && control.type === "file" && !control.disabled) {
      return control;
    }
  }
  return null;
}

function dropTargetAt(point) {
  return (
    document.elementFromPoint(point.x, point.y) ||
    (point.target instanceof Element ? point.target : null) ||
    document.body ||
    document.documentElement
  );
}

function fileDragEvent(type, file, point) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  try {
    dataTransfer.effectAllowed = "copy";
  } catch {
    // Some DataTransfer objects freeze effectAllowed. The file is still attached.
  }
  return new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    dataTransfer,
    clientX: point.x,
    clientY: point.y,
  });
}
