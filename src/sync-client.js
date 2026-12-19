import { buildBootstrapOps, reconcileReplica } from './sync-engine.js';

export function validateEndpoint(raw) {
  if (!raw || typeof raw !== 'string') throw new Error('syncBadEndpoint');
  let url;
  try { url = new URL(raw.trim()); } catch { throw new Error('syncBadEndpoint'); }
  const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error('syncBadEndpoint');
  }
  const cleanPath = url.pathname.replace(/\/(rest|auth|storage)\/v1\/?$/i, '').replace(/\/+$/, '');
  return url.origin + cleanPath;
}

function syncError(code, detail = '') {
  const err = new Error(code);
  if (detail) err.detail = String(detail).slice(0, 220);
  return err;
}

async function fetchJson(url, options = {}, timeoutMs = 12_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let reason = text;
      try {
        const parsed = JSON.parse(text);
        reason = parsed.error_description || parsed.message || parsed.msg || parsed.hint || parsed.error || text;
      } catch {}
      const detail = 'HTTP ' + response.status + ' (' + new URL(url).pathname + '): ' + String(reason || response.statusText).slice(0, 160);
      console.warn('[Acornly sync]', detail);
      if (response.status === 401 || response.status === 403) throw syncError('syncAuthFailed', detail);
      if (response.status === 400 && url.includes('/auth/v1/token')) throw syncError('syncAuthFailed', detail);
      throw syncError('syncFailed', detail);
    }
    return await response.json();
  } catch (error) {
    if (error.message === 'syncAuthFailed' || error.message === 'syncBadEndpoint' || error.message === 'syncFailed') throw error;
    const detail = (error?.name || 'Error') + ': ' + (error?.message || String(error));
    console.warn('[Acornly sync]', detail);
    throw syncError('syncFailed', detail);
  } finally {
    clearTimeout(timer);
  }
}

export async function supabaseSignIn({ endpoint, anonKey, email, password }) {
  const base = validateEndpoint(endpoint);
  if (!anonKey || !email || !password) {
    const missing = [!anonKey && 'API Key', !email && 'Email', !password && 'Password'].filter(Boolean).join(', ');
    throw syncError('syncAuthFailed', 'Missing: ' + missing);
  }
  const data = await fetchJson(base + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anonKey },
    body: JSON.stringify({ email, password }),
  });
  if (!data?.access_token) throw syncError('syncAuthFailed', 'No access_token returned');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 60) * 1000,
    userId: data.user?.id ?? email,
  };
}

export async function supabaseRefresh({ endpoint, anonKey, refreshToken }) {
  const base = validateEndpoint(endpoint);
  if (!anonKey || !refreshToken) throw new Error('syncAuthFailed');
  const data = await fetchJson(base + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: anonKey },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  if (!data?.access_token) throw new Error('syncAuthFailed');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 60) * 1000,
    userId: data.user?.id ?? '',
  };
}

function makeTransport(config, accessToken) {
  const base = validateEndpoint(config.endpoint);
  if (config.mode === 'supabase') {
    const headers = {
      'Content-Type': 'application/json',
      apikey: config.anonKey,
      Authorization: 'Bearer ' + (accessToken || config.anonKey),
    };
    const bucket = 'acornly-media';
    const ns = encodeURIComponent(config.account || 'default');
    let uid = '';
    try {
      const part = (accessToken || '').split('.')[1];
      if (part) uid = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).sub || '';
    } catch {}
    const mediaPrefix = uid ? encodeURIComponent(uid) + '/' + ns : ns;
    return {
      async putMedia(hash, record) {
        const res = await fetch(base + '/storage/v1/object/' + bucket + '/' + mediaPrefix + '/' + hash + '.json', {
          method: 'POST',
          headers: { ...headers, 'x-upsert': 'true' },
          body: JSON.stringify({ dataUrl: record.dataUrl, mime: record.mime, bytes: record.bytes }),
        });
        if (!res.ok && res.status !== 409) throw new Error('syncFailed');
      },
      async getMedia(hash) {
        const res = await fetch(base + '/storage/v1/object/' + bucket + '/' + mediaPrefix + '/' + hash + '.json', { headers });
        if (!res.ok) return null;
        return await res.json();
      },
      async push(deviceId, ops) {
        return await fetchJson(base + '/rest/v1/rpc/acornly_push_ops', {
          method: 'POST',
          headers,
          body: JSON.stringify({ p_space: config.account || 'default', p_device_id: deviceId, p_ops: ops }),
        });
      },
      async pull(sinceCursor) {
        return await fetchJson(base + '/rest/v1/rpc/acornly_pull_ops', {
          method: 'POST',
          headers,
          body: JSON.stringify({ p_space: config.account || 'default', p_since: sinceCursor }),
        });
      },
    };
  }

  // Custom Route A REST transport (Cloudflare Workers + D1 + R2, or tools/local.py serve --sync)
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken || config.anonKey) {
    headers.Authorization = 'Bearer ' + (accessToken || config.anonKey);
  }
  const account = encodeURIComponent(config.account || 'default');
  return {
    async putMedia(hash, record) {
      await fetchJson(base + '/api/sync/media/' + encodeURIComponent(hash) + '?account=' + account, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ dataUrl: record.dataUrl, mime: record.mime, bytes: record.bytes }),
      }, 20_000);
    },
    async getMedia(hash) {
      try {
        return await fetchJson(base + '/api/sync/media/' + encodeURIComponent(hash) + '?account=' + account, {
          method: 'GET',
          headers,
        }, 20_000);
      } catch { return null; }
    },
    async push(deviceId, ops) {
      return await fetchJson(base + '/api/sync/push', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': deviceId + ':' + (ops[0]?.opId ?? 'empty') },
        body: JSON.stringify({ account: config.account || 'default', deviceId, ops }),
      });
    },
    async pull(sinceCursor) {
      return await fetchJson(
        base + '/api/sync/pull?account=' + account + '&since=' + Number(sinceCursor || 0),
        { method: 'GET', headers },
      );
    },
  };
}

/**
 * Full Local-First Sync Cycle:
 * 1. Bootstrap local data into outbox on first connect (if cursor === 0 and cloud is empty).
 * 2. Upload any un-uploaded SHA-256 media blobs BEFORE pushing lightweight text ops.
 * 3. Push outbox atomically to cloud.
 * 4. Pull authoritative entries since cursor.
 * 5. Lazily download any missing SHA-256 media referenced by newly pulled entries.
 * 6. Deterministically reconcile confirmedState + local outbox + conflicts/notices.
 */
export async function runSyncCycle({ state, syncState, accessToken = '' }) {
  const config = syncState.config;
  if (!config || config.mode === 'off') return { state, syncState, changed: false };
  const transport = makeTransport(config, accessToken);
  const workingSync = structuredClone(syncState);

  // If this device has never synced yet, inspect cloud cursor first
  if (workingSync.cursor === 0 && workingSync.confirmedState === null) {
    const probe = await transport.pull(0);
    const remoteIds = new Set((probe.entries ?? []).map(e => e.op?.entityId).filter(Boolean));
    const localOnlyEvents = state.events.filter(ev => !remoteIds.has(ev.id));
    const cloudEmpty = (probe.entries?.length ?? 0) === 0;
    if (cloudEmpty && (state.events.length > 0 || state.pet.feeds > 0 || state.pet.name || state.pet.portrait)) {
      const bootOps = await buildBootstrapOps(state, workingSync.deviceId, workingSync.media);
      workingSync.outbox = [...bootOps, ...workingSync.outbox];
    } else if (!cloudEmpty && localOnlyEvents.length > 0) {
      const partialState = { ...state, events: localOnlyEvents, pet: { ...state.pet, feeds: 0, exchanges: 0, name: '', portrait: null }, language: null };
      const bootOps = await buildBootstrapOps(partialState, workingSync.deviceId, workingSync.media);
      workingSync.outbox = [...bootOps.filter(op => op.kind === 'event.create'), ...workingSync.outbox];
    }
    workingSync.confirmedState = { schemaVersion: 3, events: [], pet: { exchanges: 0, feeds: 0, name: '', fur: 'cream', face: 'happy', portrait: null, outfit: 'plain' }, language: null };
  }

  // Step 1: Separated Media Upload (SHA-256 content-addressed blobs)
  for (const [hash, record] of Object.entries(workingSync.media ?? {})) {
    if (!record.uploaded && record.dataUrl) {
      await transport.putMedia(hash, record);
      record.uploaded = true;
    }
  }

  // Step 2: Push pending outbox operations
  let pushResults = [];
  if (workingSync.outbox.length > 0) {
    const pushReply = await transport.push(workingSync.deviceId, workingSync.outbox);
    pushResults = pushReply.results ?? [];
  }

  // Step 3: Pull authoritative operations since cursor
  const pullReply = await transport.pull(workingSync.cursor);
  const entries = pullReply.entries ?? [];

  // Step 4: Lazily download any missing SHA-256 media referenced in pulled entries
  for (const { op } of entries) {
    const refs = [op.payload?.photoRef, op.payload?.portraitRef?.ref].filter(Boolean);
    for (const ref of refs) {
      if (!workingSync.media[ref.hash]) {
        const fetched = await transport.getMedia(ref.hash);
        if (fetched?.dataUrl) {
          workingSync.media[ref.hash] = { ...fetched, hash: ref.hash, uploaded: true };
        }
      }
    }
  }

  // Step 5: Reconcile locally with deterministic rollback & conflict surfacing
  const reconciled = reconcileReplica({
    confirmedState: workingSync.confirmedState,
    syncState: workingSync,
    pullEntries: entries,
    pushResults,
    mediaMap: workingSync.media,
  });

  return {
    state: reconciled.state,
    syncState: reconciled.syncState,
    changed: entries.length > 0 || pushResults.length > 0,
  };
}
