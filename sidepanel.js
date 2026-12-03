import { addHandles, getThumbnail, listEntries, putThumbnail, removeEntry, saveOrder } from "./db.js";

const PERMISSION = { mode: "read" };
const PERMISSION_TIMEOUT_MS = 4000;

const addButton = document.querySelector("#add");
const allowButton = document.querySelector("#allow");
const permissionBox = document.querySelector("#permission");
const permissionText = document.querySelector("#permission-text");
const toast = document.querySelector("#toast");
const list = document.querySelector("#list");
const empty = document.querySelector("#empty");
const ghost = document.querySelector("#ghost");

/** @type {Array<{id: string, handle: FileSystemFileHandle, addedAt: number}>} */
let entries = [];

/** @type {Map<string, {permission: string, file: File | null, size: number | null, status: string, message: string | null, thumbUrl: string | null, thumbFailed: boolean, thumbPromise: Promise<void> | null}>} */
const runtime = new Map();

let toastTimer = 0;

const pickerTypes = [
  {
    description: "Images",
    accept: {
      "image/*": [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif", ".tif", ".tiff"],
    },
  },
];

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 4000);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function displayName(entry) {
  return runtime.get(entry.id)?.file?.name || entry.handle?.name || "Image";
}

function ensureRuntime(id) {
  let info = runtime.get(id);
  if (!info) {
    info = {
      permission: "unknown",
      file: null,
      size: null,
      status: "checking",
      message: null,
      thumbUrl: null,
      thumbFailed: false,
      thumbPromise: null,
    };
    runtime.set(id, info);
  }
  return info;
}

function statusText(info) {
  if (info.status === "ready" || info.status === "asleep" || info.status === "checking") return "";
  if (info.status === "prompt") return "Needs permission";
  if (info.status === "denied") return "Access blocked. Remove it and add it again.";
  if (info.status === "missing") return "File not found. It may have been moved or deleted.";
  if (info.status === "stalled") return "Access check did not finish.";
  return info.message || "Couldn't open this file.";
}

function statusClass(status) {
  if (status === "ready") return "meta ready";
  if (status === "prompt" || status === "stalled" || status === "asleep" || status === "checking") {
    return "meta warn";
  }
  if (status === "denied" || status === "missing" || status === "error") return "meta bad";
  return "meta";
}

function releaseFiles() {
  for (const info of runtime.values()) {
    info.file = null;
    if (info.status === "ready") info.status = "asleep";
  }
}

function updatePermissionBanner() {
  const waiting = entries.filter((entry) => {
    const permission = runtime.get(entry.id)?.permission;
    return permission === "prompt" || permission === "denied";
  });
  if (waiting.length === 0) {
    permissionBox.hidden = true;
    return;
  }
  const first = displayName(waiting[0]);
  permissionText.textContent =
    waiting.length === 1
      ? `Edge needs permission to read ${first}.`
      : `${waiting.length} images need permission. Next: ${first}.`;
  permissionBox.hidden = false;
}

function glyph() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "glyph");
  svg.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", "3");
  rect.setAttribute("y", "4");
  rect.setAttribute("width", "18");
  rect.setAttribute("height", "16");
  rect.setAttribute("rx", "2");
  rect.setAttribute("fill", "none");
  rect.setAttribute("stroke", "currentColor");
  rect.setAttribute("stroke-width", "1.8");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M6 16l4-4 2.5 2.5L15 12l3 4");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.8");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(rect, path);
  return svg;
}

function applyState(row, entry) {
  const info = ensureRuntime(entry.id);
  const name = displayName(entry);
  const nameEl = row.querySelector(".name");
  nameEl.textContent = name;
  nameEl.title = name;
  const meta = row.querySelector(".meta");
  const text = statusText(info);
  meta.textContent = text;
  meta.hidden = text === "";
  meta.className = statusClass(info.status);
  fillPreview(row.querySelector(".preview"), info);
  const canDrag = info.status === "ready" && info.file instanceof File;
  row.draggable = canDrag;
  row.setAttribute("aria-label", canDrag ? `Drag ${name}` : name);
  row.querySelector(".retry").hidden = !["stalled", "error", "denied"].includes(info.status);
  row.querySelector(".remove").setAttribute(
    "aria-label",
    `Remove ${name} from the tray. The file stays on disk.`,
  );
  const index = entries.findIndex((item) => item.id === entry.id);
  const up = row.querySelector(".nudge-up");
  const down = row.querySelector(".nudge-down");
  up.disabled = index <= 0;
  down.disabled = index < 0 || index >= entries.length - 1;
  up.setAttribute("aria-label", `Move ${name} up`);
  down.setAttribute("aria-label", `Move ${name} down`);
}

function patchRow(id) {
  const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
  const entry = entries.find((item) => item.id === id);
  if (!row || !entry) return;
  applyState(row, entry);
}

function buildRow(entry) {
  const info = ensureRuntime(entry.id);
  const row = document.createElement("li");
  row.className = "row";
  row.dataset.id = entry.id;
  row.append(previewBox(info));

  const name = document.createElement("p");
  name.className = "name";
  row.append(name);

  const meta = document.createElement("p");
  meta.className = "meta";
  row.append(meta);

  const actions = document.createElement("div");
  actions.className = "actions";

  const nudge = document.createElement("div");
  nudge.className = "nudge";
  const up = document.createElement("button");
  up.type = "button";
  up.className = "nudge-up";
  up.textContent = "↑";
  const down = document.createElement("button");
  down.type = "button";
  down.className = "nudge-down";
  down.textContent = "↓";
  for (const button of [up, down]) {
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
  }
  up.addEventListener("click", () => moveEntry(entry.id, -1));
  down.addEventListener("click", () => moveEntry(entry.id, 1));
  nudge.append(up, down);

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "retry";
  retry.textContent = "Try again";
  retry.hidden = true;
  retry.addEventListener("pointerdown", (event) => event.stopPropagation());
  retry.addEventListener("click", () => retryEntry(entry));

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.textContent = "Remove";
  remove.title = "Removes it from this list. The file stays on disk.";
  remove.addEventListener("pointerdown", (event) => event.stopPropagation());
  remove.addEventListener("click", () => deleteEntry(entry.id));

  actions.append(nudge, retry, remove);
  row.append(actions);

  let dragStarted = false;
  row.addEventListener("pointerdown", () => {
    if (!row.draggable) return;
    dragStarted = false;
    notifyDrag(true, entry);
  });
  row.addEventListener("pointerup", () => {
    if (!dragStarted) notifyDrag(false);
  });
  row.addEventListener("pointercancel", () => {
    if (!dragStarted) notifyDrag(false);
  });
  row.addEventListener("dragstart", (event) => {
    dragStarted = true;
    onDragStart(event, entry);
  });
  row.addEventListener("dragend", () => {
    dragStarted = false;
    row.classList.remove("dragging");
    row.setAttribute("aria-grabbed", "false");
    notifyDrag(false);
  });

  applyState(row, entry);
  return row;
}

function render() {
  list.replaceChildren(...entries.map((entry) => buildRow(entry)));
  empty.hidden = entries.length !== 0;
  updatePermissionBanner();
}

async function warm(entry) {
  const info = ensureRuntime(entry.id);
  if (info.permission !== "granted") return;
  if (document.visibilityState === "hidden") {
    info.file = null;
    info.status = "asleep";
    return;
  }
  try {
    const file = await entry.handle.getFile();
    if (document.visibilityState === "hidden") {
      info.size = file.size;
      info.file = null;
      info.status = "asleep";
      return;
    }
    // `file` is a reference to the path. Reading name and size does not copy the pixels.
    info.file = file;
    info.size = file.size;
    info.status = "ready";
    info.message = null;
    void ensureThumbnail(entry, file);
  } catch (error) {
    info.file = null;
    if (error && error.name === "NotFoundError") {
      info.status = "missing";
      return;
    }
    info.status = "error";
    info.message = "Couldn't open this file.";
  }
}

async function inspect(entry) {
  const info = ensureRuntime(entry.id);
  info.status = "checking";
  if (!entry.handle || typeof entry.handle.queryPermission !== "function") {
    info.status = "error";
    info.message = "This saved image is unreadable. Remove it and add it again.";
    return;
  }
  try {
    const permission = await withTimeout(entry.handle.queryPermission(PERMISSION), PERMISSION_TIMEOUT_MS);
    info.permission = permission;
  } catch (error) {
    info.file = null;
    info.status = error && error.message === "timeout" ? "stalled" : "error";
    if (info.status === "error") info.message = "Couldn't check access.";
    return;
  }
  if (info.permission !== "granted") {
    info.file = null;
    info.status = info.permission === "denied" ? "denied" : "prompt";
    return;
  }
  await warm(entry);
}

async function inspectAll() {
  await Promise.all(
    entries.map(async (entry) => {
      await inspect(entry);
      patchRow(entry.id);
    }),
  );
  updatePermissionBanner();
}

async function warmGranted() {
  if (document.visibilityState === "hidden") return;
  await Promise.all(
    entries.map(async (entry) => {
      const info = runtime.get(entry.id);
      if (!info || info.permission !== "granted") return;
      if (info.status === "missing") return;
      await warm(entry);
      patchRow(entry.id);
    }),
  );
}

function notifyDrag(active, entry) {
  const message = active
    ? { type: "tray-drag-start", id: entry.id, name: displayName(entry) }
    : { type: "tray-drag-end" };
  chrome.runtime.sendMessage(message).catch(() => {});
}

function onDragStart(event, entry) {
  const info = runtime.get(entry.id);
  const file = info?.file;
  if (!(file instanceof File)) {
    event.preventDefault();
    return;
  }
  // dragstart cannot wait, and it must not attach the File. A file dragged out of
  // the side panel arrives on the page as a tiny unreadable stub. The page helper
  // reads the real bytes from disk when the row is dropped.
  event.dataTransfer.effectAllowed = "copy";
  try {
    event.dataTransfer.setData("application/x-image-tray", entry.id);
    event.dataTransfer.setData("text/plain", file.name);
  } catch {
    // The page helper was already told this drag started.
  }
  ghost.textContent = file.name;
  try {
    event.dataTransfer.setDragImage(ghost, 12, 16);
  } catch {
    // The drag continues with the browser's default preview.
  }
  event.currentTarget.classList.add("dragging");
  event.currentTarget.setAttribute("aria-grabbed", "true");
}

async function retryEntry(entry) {
  const info = ensureRuntime(entry.id);
  if (info.permission === "denied" || info.permission === "prompt") {
    try {
      info.permission = await entry.handle.requestPermission(PERMISSION);
    } catch {
      showToast("Edge didn't show the permission prompt. Click Allow access.");
      return;
    }
  }
  if (info.permission === "granted") await warm(entry);
  else info.status = info.permission === "denied" ? "denied" : "prompt";
  patchRow(entry.id);
  updatePermissionBanner();
}

let moving = false;

async function moveEntry(id, direction) {
  if (moving) return;
  const index = entries.findIndex((entry) => entry.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= entries.length) return;
  const reordered = entries.slice();
  const [moved] = reordered.splice(index, 1);
  reordered.splice(next, 0, moved);
  const stamped = reordered.map((entry, order) => ({ ...entry, order }));
  moving = true;
  try {
    await saveOrder(stamped);
  } catch {
    showToast("Couldn't save the new order.");
    return;
  } finally {
    moving = false;
  }
  entries = stamped;
  render();
}

async function deleteEntry(id) {
  await removeEntry(id);
  const info = runtime.get(id);
  if (info?.thumbUrl) URL.revokeObjectURL(info.thumbUrl);
  runtime.delete(id);
  entries = entries.filter((entry) => entry.id !== id);
  render();
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "tif", "tiff"]);

function isImageName(name) {
  const ext = String(name).split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXT.has(ext);
}

function isExternalFileDrag(event) {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return [...types].includes("Files");
}

async function commitHandles(handles) {
  const result = await addHandles(handles);
  entries = result.entries;
  if (result.added === 0) showToast("Those images are already in the tray.");
  render();
  await inspectAll();
}

addButton.addEventListener("click", async () => {
  if (!("showOpenFilePicker" in window)) {
    showToast("This version of Edge cannot open local files from the side panel.");
    return;
  }
  addButton.disabled = true;
  try {
    const handles = await window.showOpenFilePicker({
      id: "image-tray",
      multiple: true,
      startIn: "pictures",
      types: pickerTypes,
    });
    await commitHandles(handles);
  } catch (error) {
    if (error && error.name === "AbortError") return;
    showToast("Couldn't add those images.");
  } finally {
    addButton.disabled = false;
  }
});

let fileDragDepth = 0;

document.addEventListener("dragenter", (event) => {
  if (!isExternalFileDrag(event)) return;
  event.preventDefault();
  fileDragDepth += 1;
  document.body.classList.add("file-drop");
});

document.addEventListener("dragover", (event) => {
  if (!isExternalFileDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});

document.addEventListener("dragleave", (event) => {
  if (!isExternalFileDrag(event)) return;
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0) document.body.classList.remove("file-drop");
});

document.addEventListener("drop", (event) => {
  fileDragDepth = 0;
  document.body.classList.remove("file-drop");
  if (!isExternalFileDrag(event)) return;
  event.preventDefault();
  // The handle can only be requested in this turn. Any await before this loop loses the file.
  const pending = [];
  for (const item of event.dataTransfer?.items || []) {
    if (item.kind !== "file" || typeof item.getAsFileSystemHandle !== "function") continue;
    pending.push(item.getAsFileSystemHandle());
  }
  void acceptDroppedHandles(pending);
});

async function acceptDroppedHandles(pending) {
  if (pending.length === 0) {
    showToast("Edge could not keep that drop. Use Add images.");
    return;
  }
  let handles = [];
  try {
    handles = (await Promise.all(pending)).filter(Boolean);
  } catch {
    showToast("Couldn't add those images.");
    return;
  }
  const images = handles.filter((handle) => handle.kind === "file" && isImageName(handle.name));
  if (images.length === 0) {
    showToast("Drop image files.");
    return;
  }
  try {
    await commitHandles(images);
  } catch {
    showToast("Couldn't add those images.");
  }
}

allowButton.addEventListener("click", async () => {
  const waiting = entries.filter((entry) => {
    const permission = runtime.get(entry.id)?.permission;
    return permission === "prompt" || permission === "denied";
  });
  if (waiting.length === 0) return;
  allowButton.disabled = true;
  try {
    const tasks = waiting.map((entry) =>
      entry.handle.requestPermission(PERMISSION).then(
        (result) => ({ entry, result }),
        () => ({ entry, result: runtime.get(entry.id)?.permission || "prompt" }),
      ),
    );
    const results = await Promise.all(tasks);
    for (const { entry, result } of results) {
      const info = ensureRuntime(entry.id);
      info.permission = result;
      if (result === "granted") await warm(entry);
      else {
        info.file = null;
        info.status = result === "denied" ? "denied" : "prompt";
      }
      patchRow(entry.id);
    }
    updatePermissionBanner();
  } finally {
    allowButton.disabled = false;
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    releaseFiles();
    for (const entry of entries) patchRow(entry.id);
    return;
  }
  warmGranted();
});

window.addEventListener("pagehide", () => {
  releaseFiles();
  for (const info of runtime.values()) {
    if (!info.thumbUrl) continue;
    URL.revokeObjectURL(info.thumbUrl);
    info.thumbUrl = null;
  }
});

const THUMB_EDGE = 128;

function previewBox(info) {
  const box = document.createElement("div");
  box.className = "preview";
  fillPreview(box, info);
  return box;
}

function fillPreview(box, info) {
  if (!box) return;
  if (info.thumbUrl) {
    if (box.querySelector("img")?.dataset.thumb === info.thumbUrl) return;
    const img = document.createElement("img");
    img.alt = "";
    img.dataset.thumb = info.thumbUrl;
    img.src = info.thumbUrl;
    box.replaceChildren(img);
    return;
  }
  if (box.querySelector(".glyph")) return;
  box.replaceChildren(glyph());
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((result) => resolve(result), type, quality);
  });
}

async function makeThumbnail(file) {
  const bitmap = await createImageBitmap(file, {
    resizeWidth: THUMB_EDGE,
    resizeQuality: "low",
  });
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    const scale = long > THUMB_EDGE ? THUMB_EDGE / long : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Couldn't draw a preview.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = (await canvasBlob(canvas, "image/webp", 0.8)) || (await canvasBlob(canvas, "image/jpeg", 0.8));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error("Couldn't save a preview.");
    return blob;
  } finally {
    bitmap.close();
  }
}

function ensureThumbnail(entry, file) {
  const info = ensureRuntime(entry.id);
  if (info.thumbUrl || info.thumbFailed || info.thumbPromise) return info.thumbPromise;
  info.thumbPromise = saveThumbnail(entry, file, info).finally(() => {
    info.thumbPromise = null;
  });
  return info.thumbPromise;
}

async function saveThumbnail(entry, file, info) {
  try {
    let blob = await getThumbnail(entry.id);
    if (!blob) {
      blob = await makeThumbnail(file);
      await putThumbnail(entry.id, blob);
    }
    if (info.thumbUrl) URL.revokeObjectURL(info.thumbUrl);
    info.thumbUrl = URL.createObjectURL(blob);
    patchRow(entry.id);
  } catch {
    info.thumbFailed = true;
  }
}

async function loadSavedThumbnails() {
  await Promise.all(
    entries.map(async (entry) => {
      let blob = null;
      try {
        blob = await getThumbnail(entry.id);
      } catch {
        return;
      }
      if (!blob) return;
      const info = ensureRuntime(entry.id);
      if (info.thumbUrl) URL.revokeObjectURL(info.thumbUrl);
      info.thumbUrl = URL.createObjectURL(blob);
    }),
  );
}

const CHUNK_BYTES = 4 * 1024 * 1024;

function mimeFromName(name) {
  const ext = String(name).split(".").pop()?.toLowerCase() ?? "";
  const types = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    avif: "image/avif",
    tif: "image/tiff",
    tiff: "image/tiff",
  };
  return types[ext] || "application/octet-stream";
}

async function fileForTransfer(id) {
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw new Error("That image is no longer in the tray.");
  const info = ensureRuntime(id);
  if (info.file instanceof File) return info.file;
  const file = await entry.handle.getFile();
  info.file = file;
  info.size = file.size;
  info.permission = "granted";
  info.status = "ready";
  info.message = null;
  patchRow(id);
  return file;
}

function bytesToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

function postChunk(port, chunk) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(reject, new Error("The page stopped receiving the image.")), 30000);
    function onAck(message) {
      if (!message?.ack) return;
      finish(resolve);
    }
    function onDisconnect() {
      finish(reject, new Error("The page stopped receiving the image."));
    }
    function finish(settle, value) {
      clearTimeout(timeout);
      port.onMessage.removeListener(onAck);
      port.onDisconnect.removeListener(onDisconnect);
      settle(value);
    }
    port.onMessage.addListener(onAck);
    port.onDisconnect.addListener(onDisconnect);
    try {
      port.postMessage({ chunk });
    } catch (error) {
      finish(reject, error);
    }
  });
}

function waitForStatus(port) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(reject, new Error("The page did not confirm the drop.")), 15000);
    function onStatus(message) {
      if (!message?.status) return;
      finish(resolve, message);
    }
    function onDisconnect() {
      finish(reject, new Error("The page stopped receiving the image."));
    }
    function finish(settle, value) {
      clearTimeout(timeout);
      port.onMessage.removeListener(onStatus);
      port.onDisconnect.removeListener(onDisconnect);
      settle(value);
    }
    port.onMessage.addListener(onStatus);
    port.onDisconnect.addListener(onDisconnect);
  });
}

async function streamFile(port, id) {
  try {
    const file = await fileForTransfer(id);
    showToast(`Sending ${file.name}…`);
    port.postMessage({
      name: file.name,
      type: file.type || mimeFromName(file.name),
      size: file.size,
      lastModified: file.lastModified,
    });
    let offset = 0;
    while (offset < file.size) {
      const buffer = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
      if (buffer.byteLength === 0) break;
      offset += buffer.byteLength;
      await postChunk(port, bytesToBase64(new Uint8Array(buffer)));
    }
    if (offset !== file.size) {
      throw new Error(`The image was only partly read (${offset} bytes of ${file.size}).`);
    }
    port.postMessage({ done: true });
    const status = await waitForStatus(port);
    if (status.status === "delivered") showToast(`Dropped ${status.name || file.name} onto the page.`);
    else showToast(status.error || "The page did not receive the image.");
  } catch (error) {
    const text = error instanceof Error ? error.message : "Couldn't read that image.";
    showToast(text);
    try {
      port.postMessage({ error: text });
    } catch {
      // The page is already gone.
    }
  } finally {
    try {
      port.disconnect();
    } catch {
      // Already closed.
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "image-tray-file") return;
  let started = false;
  port.onMessage.addListener((message) => {
    if (!message?.id || started) return;
    started = true;
    streamFile(port, message.id);
  });
});

async function init() {
  try {
    entries = await listEntries();
  } catch {
    showToast("Couldn't open the saved image list.");
    return;
  }
  await loadSavedThumbnails();
  render();
  await inspectAll();
}

init();
