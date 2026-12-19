// 栗事 · Acornly — Route A Cloudflare Worker (Durable Object / D1 + R2) Reference Adapter
// Bindings expected in wrangler.toml:
//   SYNC_DO (DurableObjectNamespace), MEDIA_BUCKET (R2Bucket), SYNC_TOKEN (optional secret)

import { AuthoritativeSyncStore } from '../src/sync-engine.js';

export class AcornlySpaceDO {
  constructor(state) {
    this.state = state;
    this.store = null;
  }

  async load() {
    if (this.store) return this.store;
    const saved = await this.state.storage.get('snapshot');
    const store = new AuthoritativeSyncStore();
    if (saved) {
      store.state = saved.state;
      store.meta = saved.meta;
      store.log = saved.log;
    }
    this.store = store;
    return store;
  }

  async save() {
    await this.state.storage.put('snapshot', {
      state: this.store.state,
      meta: this.store.meta,
      log: this.store.log,
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const store = await this.load();
    if (request.method === 'POST' && url.pathname.endsWith('/push')) {
      const { ops = [] } = await request.json();
      const reply = store.push(ops);
      await this.save();
      return Response.json(reply);
    }
    if (request.method === 'GET' && url.pathname.endsWith('/pull')) {
      const since = Number(url.searchParams.get('since') || 0);
      return Response.json(store.pull(since));
    }
    return new Response('Not found', { status: 404 });
  }
}

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (env.SYNC_TOKEN) {
      const auth = request.headers.get('Authorization') || '';
      if (auth !== 'Bearer ' + env.SYNC_TOKEN) {
        return Response.json({ error: 'unauthorized' }, { status: 401, headers: cors });
      }
    }

    const url = new URL(request.url);
    const mediaMatch = url.pathname.match(/^\/api\/sync\/media\/([a-f0-9]{64})$/);
    if (mediaMatch) {
      const account = url.searchParams.get('account') || 'default';
      const key = account + '/' + mediaMatch[1] + '.json';
      if (request.method === 'PUT') {
        const body = await request.text();
        await env.MEDIA_BUCKET.put(key, body, { httpMetadata: { contentType: 'application/json' } });
        return Response.json({ ok: true, hash: mediaMatch[1] }, { headers: cors });
      }
      if (request.method === 'GET') {
        const obj = await env.MEDIA_BUCKET.get(key);
        if (!obj) return new Response('Not found', { status: 404, headers: cors });
        return new Response(await obj.text(), { headers: { ...cors, 'Content-Type': 'application/json' } });
      }
    }

    if (url.pathname === '/api/sync/push' || url.pathname === '/api/sync/pull') {
      let account = url.searchParams.get('account') || 'default';
      let forwardReq = request;
      if (request.method === 'POST') {
        const body = await request.json();
        account = body.account || 'default';
        forwardReq = new Request(request.url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      }
      const id = env.SYNC_DO.idFromName(account);
      const stub = env.SYNC_DO.get(id);
      const res = await stub.fetch(forwardReq);
      return new Response(await res.text(), { status: res.status, headers: { ...cors, 'Content-Type': 'application/json' } });
    }

    return new Response('Not found', { status: 404, headers: cors });
  },
};
