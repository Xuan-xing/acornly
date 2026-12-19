import * as rules from './domain.js';

// Pure JS SHA-256 fallback for non-secure LAN HTTP contexts where crypto.subtle is unavailable.
function sha256Fallback(bytes) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const len = bytes.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map(v => v.toString(16).padStart(8, '0')).join('');
}

export async function hashDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const bytes = new TextEncoder().encode(dataUrl);
  let hash;
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  } else {
    hash = sha256Fallback(bytes);
  }
  const mimeMatch = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  return {
    hash,
    mime: mimeMatch ? mimeMatch[1] : 'image/jpeg',
    bytes: bytes.byteLength,
  };
}

export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = Math.floor(Math.random() * 16);
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function freshSyncState(deviceId = newId()) {
  return {
    deviceId,
    cursor: 0,
    lastSyncedAt: null,
    revs: {},        // confirmed eventId -> { rev, updatedAt }
    petRev: 0,
    langRev: 0,
    tombstones: {},  // confirmed eventId -> { deletedAt, rev, opId }
    appliedOps: [],  // confirmed opIds already applied to confirmedState
    outbox: [],      // pending local operations awaiting push (optimistic overlay)
    media: {},       // hash -> { dataUrl, mime, bytes, uploaded }
    conflicts: [],   // unresolved user-facing conflicts
    notices: [],     // user-facing sync notices (rejected/reconciled ops)
    confirmedState: null, // last server-confirmed clean v3 state snapshot for deterministic rollback
    config: {
      mode: 'off',   // 'off' | 'supabase' | 'custom'
      endpoint: '',
      anonKey: '',
      account: '',
      email: '',
    },
  };
}

/**
 * Optimistically projects pending outbox operations onto a confirmed snapshot WITHOUT mutating
 * confirmedMeta (revs/appliedOps/tombstones). Guarantees clean rollback on server rejection.
 */
export function projectLocalState(confirmedState, syncState, mediaMap = {}) {
  const projected = clone(confirmedState ?? rules.freshState());
  const tempMeta = {
    revs: clone(syncState.revs ?? {}),
    petRev: syncState.petRev ?? 0,
    langRev: syncState.langRev ?? 0,
    tombstones: clone(syncState.tombstones ?? {}),
    appliedOps: [...(syncState.appliedOps ?? [])],
  };
  const allMedia = { ...(syncState.media ?? {}), ...mediaMap };
  for (const op of syncState.outbox ?? []) {
    applyOpAtomic(projected, tempMeta, op, allMedia);
  }
  return { state: projected, projectedMeta: tempMeta };
}

export function createOp({ deviceId, kind, entityId = null, baseRev = 0, payload = {}, opId = newId(), at = new Date().toISOString() }) {
  return { opId, deviceId, kind, entityId, baseRev, at, payload };
}

function clone(value) {
  return structuredClone(value);
}

function ensureAppliedSet(meta) {
  return new Set(meta.appliedOps ?? []);
}

function recordApplied(meta, opId) {
  if (!meta.appliedOps) meta.appliedOps = [];
  if (!meta.appliedOps.includes(opId)) {
    meta.appliedOps.push(opId);
    if (meta.appliedOps.length > 5000) meta.appliedOps.splice(0, meta.appliedOps.length - 5000);
  }
}

function getEventRev(meta, id) {
  return meta.revs?.[id]?.rev ?? 0;
}

function setEventRev(meta, id, rev, updatedAt) {
  meta.revs[id] = { rev, updatedAt };
}

function hydratePhoto(ref, mediaMap) {
  if (!ref) return null;
  if (typeof ref === 'string') return ref;
  return mediaMap?.[ref.hash]?.dataUrl ?? null;
}

function hydratePortrait(portraitRef, mediaMap) {
  if (!portraitRef) return null;
  if (portraitRef.image) return portraitRef;
  const dataUrl = hydratePhoto(portraitRef.ref, mediaMap);
  if (!dataUrl) return null;
  return { source: portraitRef.source, image: dataUrl };
}

/**
 * Pure atomic single-operation reducer used identically on both the authoritative sync server
 * and local client reconciliation.
 * Returns { status: 'accepted' | 'duplicate' | 'rejected' | 'conflict', reason?, conflict?, eventRev? }
 */
function normIso(value) {
  if (typeof value !== 'string' || !value) return new Date().toISOString();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

export function applyOpAtomic(state, meta, op, mediaMap = {}) {
  const opAt = normIso(op.at);
  const applied = ensureAppliedSet(meta);
  if (applied.has(op.opId)) {
    return { status: 'duplicate', reason: 'duplicateOp' };
  }

  const findEvent = id => state.events.find(item => item.id === id);
  const tombstone = op.entityId ? meta.tombstones?.[op.entityId] : null;

  switch (op.kind) {
    case 'event.create': {
      const id = op.entityId ?? op.payload.id;
      if (meta.tombstones?.[id]) {
        return { status: 'rejected', reason: 'deleted' };
      }
      if (findEvent(id)) {
        recordApplied(meta, op.opId);
        return { status: 'duplicate', reason: 'alreadyExists' };
      }
      const p = op.payload;
      const ev = {
        id,
        title: p.title,
        details: p.details ?? '',
        important: Boolean(p.important),
        due: p.due ?? '',
        days: Number(p.days ?? 3),
        tags: Array.isArray(p.tags) ? [...p.tags] : [],
        createdAt: normIso(p.createdAt ?? opAt),
        changes: Array.isArray(p.changes) ? p.changes.map(c => ({ ...clone(c), at: normIso(c.at) })) : [],
        trashedAt: p.trashedAt ? normIso(p.trashedAt) : null,
        completion: p.completion ? { ...clone(p.completion), at: normIso(p.completion.at) } : null,
        photo: p.photoRef ? hydratePhoto(p.photoRef, mediaMap) : (p.photo ?? null),
      };
      if (p.repeat && p.repeat !== 'none') ev.repeat = p.repeat;
      state.events.push(ev);
      setEventRev(meta, id, 1, opAt);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: 1 };
    }

    case 'event.update': {
      const id = op.entityId;
      if (tombstone) return { status: 'rejected', reason: 'deleted' };
      const ev = findEvent(id);
      if (!ev) return { status: 'rejected', reason: 'missingEvent' };
      const currentRev = getEventRev(meta, id);
      const p = op.payload;
      const dateChanged = (p.due !== undefined && p.due !== ev.due) || (p.days !== undefined && p.days !== ev.days);

      // Simultaneous reschedule detection: stale baseRev attempting a different due/days change!
      if (dateChanged && op.baseRev < currentRev && !p.forceResolve) {
        const conflict = {
          id: 'conflict-' + op.opId,
          kind: 'reschedule',
          eventId: id,
          title: ev.title,
          opId: op.opId,
          baseRev: op.baseRev,
          currentRev,
          remote: { due: ev.due, days: ev.days },
          local: { due: p.due ?? ev.due, days: p.days ?? ev.days },
          candidateFields: {
            title: p.title ?? ev.title,
            details: p.details ?? ev.details,
            important: p.important ?? ev.important,
            tags: Array.isArray(p.tags) ? [...p.tags] : [...ev.tags],
          },
          createdAt: op.at,
        };
        return { status: 'conflict', reason: 'rescheduleConflict', conflict };
      }

      if ((p.due !== undefined && p.due !== ev.due) || (p.days !== undefined && p.days !== ev.days)) {
        ev.changes.push({
          at: opAt,
          oldDue: ev.due,
          due: p.due ?? ev.due,
          oldDays: ev.days,
          days: p.days ?? ev.days,
        });
      }
      if (p.title !== undefined) ev.title = p.title;
      if (p.details !== undefined) ev.details = p.details;
      if (p.important !== undefined) ev.important = Boolean(p.important);
      if (p.due !== undefined) ev.due = p.due;
      if (p.days !== undefined) ev.days = Number(p.days);
      if (Array.isArray(p.tags)) ev.tags = [...p.tags];
      if (p.repeat !== undefined) {
        if (p.repeat && p.repeat !== 'none') ev.repeat = p.repeat;
        else delete ev.repeat;
      }
      // Important: never alter ev.completion snapshot when editing event metadata/dates!
      const nextRev = currentRev + 1;
      setEventRev(meta, id, nextRev, op.at);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'event.complete': {
      const id = op.entityId;
      if (tombstone) return { status: 'rejected', reason: 'deleted' };
      const ev = findEvent(id);
      if (!ev) return { status: 'rejected', reason: 'missingEvent' };
      if (ev.trashedAt) return { status: 'rejected', reason: 'trashed' };
      if (ev.completion) {
        // Simultaneous completion convergence: never grant a second reward!
        const candidatePhotoRef = op.payload.photoRef ?? null;
        const candidatePhoto = hydratePhoto(candidatePhotoRef, mediaMap);
        let conflict = null;
        if (candidatePhotoRef && candidatePhoto && candidatePhoto !== ev.photo) {
          conflict = {
            id: 'photo-' + op.opId,
            kind: 'duplicateCompletionPhoto',
            eventId: id,
            title: ev.title,
            opId: op.opId,
            photoRef: candidatePhotoRef,
            createdAt: op.at,
          };
        }
        recordApplied(meta, op.opId);
        return { status: 'rejected', reason: 'alreadyCompleted', conflict };
      }
      const p = op.payload;
      ev.completion = { ...clone(p.completion), at: normIso(p.completion?.at ?? opAt) };
      if (p.photoRef) {
        const photo = hydratePhoto(p.photoRef, mediaMap);
        if (photo) ev.photo = photo;
      } else if (p.photo) {
        ev.photo = p.photo;
      }
      const nextRev = getEventRev(meta, id) + 1;
      setEventRev(meta, id, nextRev, op.at);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'event.photo': {
      const id = op.entityId;
      if (tombstone) return { status: 'rejected', reason: 'deleted' };
      const ev = findEvent(id);
      if (!ev || !ev.completion) return { status: 'rejected', reason: 'missingEvent' };
      ev.photo = op.payload.photoRef ? hydratePhoto(op.payload.photoRef, mediaMap) : null;
      const nextRev = getEventRev(meta, id) + 1;
      setEventRev(meta, id, nextRev, op.at);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'event.trash': {
      const id = op.entityId;
      if (tombstone) return { status: 'rejected', reason: 'deleted' };
      const ev = findEvent(id);
      if (!ev) return { status: 'rejected', reason: 'missingEvent' };
      if (ev.completion) return { status: 'rejected', reason: 'completedProtected' };
      ev.trashedAt = normIso(op.payload.trashedAt ?? opAt);
      const nextRev = getEventRev(meta, id) + 1;
      setEventRev(meta, id, nextRev, opAt);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'event.restore': {
      const id = op.entityId;
      if (tombstone) return { status: 'rejected', reason: 'deleted' };
      const ev = findEvent(id);
      if (!ev) return { status: 'rejected', reason: 'missingEvent' };
      ev.trashedAt = null;
      const nextRev = getEventRev(meta, id) + 1;
      setEventRev(meta, id, nextRev, op.at);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'event.delete': {
      const id = op.entityId;
      if (tombstone) {
        recordApplied(meta, op.opId);
        return { status: 'duplicate', reason: 'alreadyDeleted' };
      }
      const ev = findEvent(id);
      if (ev?.completion) {
        // Protect validly completed events against stale permanent delete requests.
        recordApplied(meta, op.opId);
        return { status: 'rejected', reason: 'completedProtected' };
      }
      const nextRev = getEventRev(meta, id) + 1;
      state.events = state.events.filter(item => item.id !== id);
      meta.tombstones[id] = { deletedAt: op.at, rev: nextRev, opId: op.opId };
      setEventRev(meta, id, nextRev, op.at);
      recordApplied(meta, op.opId);
      return { status: 'accepted', eventRev: nextRev };
    }

    case 'pet.exchange': {
      const { pieces } = rules.totals(state);
      if (pieces < 5) {
        recordApplied(meta, op.opId);
        return { status: 'rejected', reason: 'needFragments' };
      }
      state.pet.exchanges += 1;
      meta.petRev = (meta.petRev ?? 0) + 1;
      recordApplied(meta, op.opId);
      return { status: 'accepted' };
    }

    case 'pet.feed': {
      const { foods } = rules.totals(state);
      if (foods < 1) {
        recordApplied(meta, op.opId);
        return { status: 'rejected', reason: 'needFood' };
      }
      state.pet.feeds += 1;
      meta.petRev = (meta.petRev ?? 0) + 1;
      recordApplied(meta, op.opId);
      return { status: 'accepted' };
    }

    case 'pet.outfit': {
      const { level } = rules.totals(state);
      const outfit = op.payload.outfit;
      if (!rules.styles[outfit] || rules.styles[outfit] > level) {
        recordApplied(meta, op.opId);
        return { status: 'rejected', reason: 'locked' };
      }
      state.pet.outfit = outfit;
      meta.petRev = (meta.petRev ?? 0) + 1;
      recordApplied(meta, op.opId);
      return { status: 'accepted' };
    }

    case 'pet.look': {
      const p = op.payload;
      const { level } = rules.totals(state);
      const outfit = rules.styles[p.outfit] && rules.styles[p.outfit] <= level ? p.outfit : state.pet.outfit;
      const portrait = p.portraitRef ? hydratePortrait(p.portraitRef, mediaMap) : null;
      state.pet.name = p.name ?? '';
      state.pet.fur = rules.furColors.includes(p.fur) ? p.fur : state.pet.fur;
      state.pet.face = rules.faces.includes(p.face) ? p.face : state.pet.face;
      state.pet.outfit = outfit;
      state.pet.portrait = portrait;
      meta.petRev = (meta.petRev ?? 0) + 1;
      recordApplied(meta, op.opId);
      return { status: 'accepted' };
    }

    case 'language.set': {
      state.language = op.payload.language ?? null;
      meta.langRev = (meta.langRev ?? 0) + 1;
      recordApplied(meta, op.opId);
      return { status: 'accepted' };
    }

    default:
      return { status: 'rejected', reason: 'unknownOp' };
  }
}

/**
 * Authoritative Sync Log (used directly in Stage 1 tests and mirrored by Stage 2 server/Supabase/Workers).
 */
export class AuthoritativeSyncStore {
  constructor(initialState = rules.freshState()) {
    this.state = clone(initialState);
    this.meta = { revs: {}, petRev: 0, langRev: 0, tombstones: {}, appliedOps: [] };
    for (const ev of this.state.events) {
      this.meta.revs[ev.id] = { rev: 1, updatedAt: ev.createdAt };
    }
    this.log = []; // [{ cursor, op }]
    this.media = {}; // hash -> { dataUrl, mime, bytes }
  }

  putMedia(hash, record) {
    if (!this.media[hash]) this.media[hash] = { ...record };
  }

  getMedia(hash) {
    return this.media[hash] ?? null;
  }

  push(ops) {
    const results = [];
    for (const op of ops) {
      const outcome = applyOpAtomic(this.state, this.meta, op, this.media);
      if (outcome.status === 'accepted') {
        const cursor = this.log.length + 1;
        this.log.push({ cursor, op: clone(op) });
        results.push({ opId: op.opId, cursor, ...outcome });
      } else {
        results.push({ opId: op.opId, ...outcome });
      }
    }
    return { results, cursor: this.log.length };
  }

  pull(sinceCursor = 0) {
    const entries = this.log.filter(item => item.cursor > sinceCursor).map(clone);
    return {
      entries,
      cursor: this.log.length,
      snapshot: sinceCursor === 0 ? {
        state: clone(this.state),
        revs: clone(this.meta.revs),
        tombstones: clone(this.meta.tombstones),
      } : null,
    };
  }
}

/**
 * Reconciles a local client's confirmed state + newly pulled server entries + remaining unpushed outbox.
 * Guarantees deterministic convergence across all devices and safe optimistic rollback when an op is rejected.
 */
export function reconcileReplica({ confirmedState, syncState, pullEntries, pushResults = [], mediaMap = {} }) {
  const base = clone(confirmedState ?? rules.freshState());
  const nextSync = clone(syncState);
  const allMedia = { ...(nextSync.media ?? {}), ...mediaMap };

  // 1. Apply newly pulled authoritative operations in server cursor order
  for (const entry of pullEntries) {
    applyOpAtomic(base, nextSync, entry.op, allMedia);
    if (entry.cursor > nextSync.cursor) nextSync.cursor = entry.cursor;
  }

  // 2. Process push results to clean outbox and surface conflicts / notices
  const resultMap = new Map(pushResults.map(r => [r.opId, r]));
  const remainingOutbox = [];
  for (const op of nextSync.outbox) {
    const res = resultMap.get(op.opId);
    if (!res) {
      remainingOutbox.push(op);
      continue;
    }
    if (res.status === 'accepted' || res.status === 'duplicate') {
      continue;
    }
    if (res.status === 'conflict' && res.conflict) {
      if (!nextSync.conflicts.some(c => c.id === res.conflict.id)) {
        nextSync.conflicts.push(res.conflict);
      }
      continue;
    }
    if (res.status === 'rejected') {
      if (res.conflict && !nextSync.conflicts.some(c => c.id === res.conflict.id)) {
        nextSync.conflicts.push(res.conflict);
      }
      nextSync.notices.unshift({
        id: 'notice-' + op.opId,
        at: new Date().toISOString(),
        kind: op.kind,
        reason: res.reason,
        entityId: op.entityId,
      });
      nextSync.notices = nextSync.notices.slice(0, 20);
    }
  }
  nextSync.outbox = remainingOutbox;
  nextSync.confirmedState = clone(base);

  // 3. Re-project any still-pending local outbox ops onto a working copy (optimistic local view)
  const projected = clone(base);
  const tempMeta = clone(nextSync);
  const keptOutbox = [];
  for (const op of nextSync.outbox) {
    const outcome = applyOpAtomic(projected, tempMeta, op, allMedia);
    if (outcome.status === 'accepted' || outcome.status === 'duplicate') {
      keptOutbox.push(op);
    } else if (outcome.status === 'conflict' && outcome.conflict) {
      if (!nextSync.conflicts.some(c => c.id === outcome.conflict.id)) {
        nextSync.conflicts.push(outcome.conflict);
      }
    } else {
      nextSync.notices.unshift({
        id: 'notice-' + op.opId,
        at: new Date().toISOString(),
        kind: op.kind,
        reason: outcome.reason,
        entityId: op.entityId,
      });
      nextSync.notices = nextSync.notices.slice(0, 20);
    }
  }
  nextSync.outbox = keptOutbox;
  nextSync.lastSyncedAt = new Date().toISOString();
  pruneTombstones(nextSync);

  return { state: projected, syncState: nextSync };
}

/**
 * Safely prunes old soft-delete tombstones once all local outbox changes are flushed,
 * preventing unbounded metadata growth across years of daily usage.
 */
export function pruneTombstones(syncState, maxAgeDays = 90, now = new Date()) {
  if (!syncState?.tombstones || (syncState.outbox?.length ?? 0) > 0) return 0;
  const cutoffMs = now.getTime() - maxAgeDays * rules.DAY_MS;
  let removed = 0;
  for (const [id, rec] of Object.entries(syncState.tombstones)) {
    const ts = Date.parse(rec?.deletedAt ?? '');
    if (Number.isFinite(ts) && ts < cutoffMs) {
      delete syncState.tombstones[id];
      removed++;
    }
  }
  return removed;
}

/**
 * Resets sync cursor and pending outbox when a full local JSON backup replaces local data,
 * ensuring stale pre-restore outbox operations can never overwrite restored data.
 */
export function resetSyncAfterRestore(syncState) {
  return {
    ...syncState,
    cursor: 0,
    lastSyncedAt: null,
    confirmedState: null,
    revs: {},
    tombstones: {},
    appliedOps: [],
    outbox: [],
    conflicts: [],
  };
}

/**
 * Helper: build bootstrap operations to upload existing local v3 state when connecting to an empty cloud space.
 */
export async function buildBootstrapOps(state, deviceId, mediaStore) {
  const ops = [];
  for (const ev of state.events) {
    let photoRef = null;
    if (ev.photo) {
      photoRef = await hashDataUrl(ev.photo);
      if (photoRef && !mediaStore[photoRef.hash]) {
        mediaStore[photoRef.hash] = { dataUrl: ev.photo, ...photoRef, uploaded: false };
      }
    }
    ops.push(createOp({
      deviceId,
      kind: 'event.create',
      entityId: ev.id,
      baseRev: 0,
      at: ev.createdAt,
      payload: {
        id: ev.id,
        title: ev.title,
        details: ev.details,
        important: ev.important,
        due: ev.due,
        days: ev.days,
        tags: ev.tags,
        createdAt: ev.createdAt,
        changes: ev.changes,
        trashedAt: ev.trashedAt,
        completion: ev.completion,
        photoRef,
        ...(ev.repeat ? { repeat: ev.repeat } : {}),
      },
    }));
  }
  for (let i = 0; i < state.pet.exchanges; i++) {
    ops.push(createOp({ deviceId, kind: 'pet.exchange', payload: {} }));
  }
  for (let i = 0; i < state.pet.feeds; i++) {
    ops.push(createOp({ deviceId, kind: 'pet.feed', payload: {} }));
  }
  let portraitRef = null;
  if (state.pet.portrait?.image) {
    const ref = await hashDataUrl(state.pet.portrait.image);
    if (ref && !mediaStore[ref.hash]) {
      mediaStore[ref.hash] = { dataUrl: state.pet.portrait.image, ...ref, uploaded: false };
    }
    portraitRef = { source: state.pet.portrait.source, ref };
  }
  ops.push(createOp({
    deviceId,
    kind: 'pet.look',
    payload: {
      name: state.pet.name,
      fur: state.pet.fur,
      face: state.pet.face,
      outfit: state.pet.outfit,
      portraitRef,
    },
  }));
  if (state.language) {
    ops.push(createOp({ deviceId, kind: 'language.set', payload: { language: state.language } }));
  }
  return ops;
}
