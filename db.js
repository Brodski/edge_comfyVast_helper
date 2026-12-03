const DB_NAME = "image-tray";
const DB_VERSION = 2;
const STORE = "images";
const THUMBS = "thumbnails";

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(THUMBS)) {
        db.createObjectStore(THUMBS);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = (event) => {
      event.preventDefault();
      reject(transaction.error);
    };
    transaction.onabort = (event) => {
      event.preventDefault();
      reject(transaction.error || new Error("Transaction aborted"));
    };
  });
}

export async function listEntries() {
  const db = await openDb();
  const rows = await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) => {
      event.preventDefault();
      reject(request.error);
    };
    transaction.onerror = (event) => {
      event.preventDefault();
      reject(transaction.error);
    };
  });
  return rows.sort(compareEntries);
}

function compareEntries(a, b) {
  const ao = Number.isFinite(a.order) ? a.order : null;
  const bo = Number.isFinite(b.order) ? b.order : null;
  if (ao != null && bo != null && ao !== bo) return ao - bo;
  return a.addedAt - b.addedAt || String(a.id).localeCompare(String(b.id));
}

export async function addHandles(handles) {
  const existing = await listEntries();
  const fresh = [];
  const ordered = existing.some((entry) => Number.isFinite(entry.order));
  let nextOrder =
    existing.reduce((max, entry) => Math.max(max, Number.isFinite(entry.order) ? entry.order : -1), -1) + 1;

  for (const handle of handles) {
    let duplicate = false;
    for (const entry of existing) {
      try {
        if (await handle.isSameEntry(entry.handle)) {
          duplicate = true;
          break;
        }
      } catch {
        // A stored handle that can no longer be compared is not a duplicate.
      }
    }
    if (duplicate) continue;
    const entry = {
      id: crypto.randomUUID(),
      handle,
      addedAt: Date.now() + fresh.length,
    };
    if (ordered) entry.order = nextOrder++;
    fresh.push(entry);
    existing.push(entry);
  }

  if (fresh.length === 0) {
    return { entries: existing, added: 0 };
  }

  const db = await openDb();
  const transaction = db.transaction(STORE, "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(STORE);
  for (const entry of fresh) store.put(entry);
  await done;
  return { entries: await listEntries(), added: fresh.length };
}

export async function saveOrder(ordered) {
  const db = await openDb();
  const transaction = db.transaction(STORE, "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(STORE);
  for (const entry of ordered) store.put(entry);
  await done;
}

export async function removeEntry(id) {
  const db = await openDb();
  const stores = [STORE, THUMBS];
  const transaction = db.transaction(stores, "readwrite");
  const done = transactionDone(transaction);
  transaction.objectStore(STORE).delete(id);
  transaction.objectStore(THUMBS).delete(id);
  await done;
}

export async function getThumbnail(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(THUMBS, "readonly");
    const request = transaction.objectStore(THUMBS).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = (event) => {
      event.preventDefault();
      reject(request.error);
    };
  });
}

export async function putThumbnail(id, blob) {
  const db = await openDb();
  const transaction = db.transaction(THUMBS, "readwrite");
  const done = transactionDone(transaction);
  transaction.objectStore(THUMBS).put(blob, id);
  await done;
}
