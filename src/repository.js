import { freshState, MAX_BACKUP_BYTES, VERSION, validateBackup } from './domain.js';
import { freshSyncState } from './sync-engine.js';

export const storageScope = 'pet-quadrant:' + new URL('../', import.meta.url).pathname;
const DB_VERSION = 4;
const collection = 'workspace';
const syncCollection = 'sync';
const key = 'state';
const syncKey = 'syncState';

export function readBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('invalidBackup'); }
  return validateBackup(data);
}

export function serializeBackup(state) {
  const contents = JSON.stringify(state);
  const blob = new Blob([contents], { type: 'application/json' });
  if (blob.size > MAX_BACKUP_BYTES) throw new Error('storageLimit');
  return blob;
}

export function openRepository() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(storageScope, DB_VERSION);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      if (!oldVersion) {
        db.createObjectStore(collection);
        db.createObjectStore(syncCollection);
        return;
      }
      if (!db.objectStoreNames.contains(syncCollection)) {
        db.createObjectStore(syncCollection);
      }
      if (oldVersion < VERSION && db.objectStoreNames.contains(collection)) {
        const tx = request.transaction;
        const store = tx.objectStore(collection);
        const existing = store.get(key);
        existing.onsuccess = () => {
          if (existing.result === undefined) return;
          try { store.put(validateBackup(existing.result), key); } catch { tx.abort(); }
        };
      }
    };
    request.onerror = () => reject(new Error('storageUnavailable'));
    request.onblocked = () => reject(new Error('storageUnavailable'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve({
        read: () => operate(db),
        update: mutate => operate(db, mutate),
        replace: (incoming, expected) => operate(db, current => {
          if (JSON.stringify(current) !== expected) throw new Error('importChanged');
          return { replacement: validateBackup(incoming) };
        }),
        readSync: () => operateSync(db),
        writeSync: mutate => operateSync(db, mutate),
        commitSynced: (mutateState, enqueueOps) => operateCombined(db, mutateState, enqueueOps),
        applyReconciled: (nextState, nextSync, mergeLatest) => operateReconciled(db, nextState, nextSync, mergeLatest),
      });
    };
  });
}

function operate(db, mutate) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(collection, mutate ? 'readwrite' : 'readonly');
    const store = transaction.objectStore(collection);
    const request = store.get(key);
    let state, result, problem;
    request.onsuccess = () => {
      try {
        state = request.result ?? freshState();
        if (state.schemaVersion !== VERSION) state = validateBackup(state);
        if (!mutate) return;
        result = mutate(state);
        if (result?.replacement) state = result.replacement;
        serializeBackup(state);
        store.put(state, key);
      } catch (error) {
        problem = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve({ state, result });
    transaction.onabort = () => reject(problem ?? new Error('storageUnavailable'));
  });
}

function operateSync(db, mutate) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(syncCollection, mutate ? 'readwrite' : 'readonly');
    const store = transaction.objectStore(syncCollection);
    const request = store.get(syncKey);
    let syncState, result, problem;
    request.onsuccess = () => {
      try {
        syncState = request.result ?? freshSyncState();
        if (!mutate) return;
        result = mutate(syncState);
        if (result?.replacement) syncState = result.replacement;
        store.put(syncState, syncKey);
      } catch (error) {
        problem = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve({ syncState, result });
    transaction.onabort = () => reject(problem ?? new Error('storageUnavailable'));
  });
}

function operateCombined(db, mutateState, enqueueOps) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([collection, syncCollection], 'readwrite');
    const workStore = transaction.objectStore(collection);
    const syncStore = transaction.objectStore(syncCollection);
    const reqState = workStore.get(key);
    const reqSync = syncStore.get(syncKey);
    let state, syncState, result, problem;
    let loaded = 0;

    function runOnceBothLoaded() {
      if (++loaded < 2) return;
      try {
        state = reqState.result ?? freshState();
        if (state.schemaVersion !== VERSION) state = validateBackup(state);
        syncState = reqSync.result ?? freshSyncState();
        const before = structuredClone(state);
        result = mutateState(state);
        if (result?.replacement) state = result.replacement;
        serializeBackup(state);
        if (enqueueOps) enqueueOps({ before, after: state, result, syncState });
        workStore.put(state, key);
        syncStore.put(syncState, syncKey);
      } catch (error) {
        problem = error;
        transaction.abort();
      }
    }

    reqState.onsuccess = runOnceBothLoaded;
    reqSync.onsuccess = runOnceBothLoaded;
    transaction.oncomplete = () => resolve({ state, syncState, result });
    transaction.onabort = () => reject(problem ?? new Error('storageUnavailable'));
  });
}

function operateReconciled(db, nextState, nextSync, mergeLatest) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([collection, syncCollection], 'readwrite');
    const workStore = transaction.objectStore(collection);
    const syncStore = transaction.objectStore(syncCollection);
    let finalState = nextState, finalSync = nextSync, problem;
    const req = syncStore.get(syncKey);
    req.onsuccess = () => {
      try {
        if (mergeLatest && req.result) {
          const merged = mergeLatest(req.result);
          finalState = merged.state;
          finalSync = merged.syncState;
        }
        const valid = validateBackup(finalState);
        serializeBackup(valid);
        workStore.put(valid, key);
        syncStore.put(finalSync, syncKey);
      } catch (error) {
        problem = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve({ state: finalState, syncState: finalSync });
    transaction.onabort = () => reject(problem ?? new Error('storageUnavailable'));
  });
}
