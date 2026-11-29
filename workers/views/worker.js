/**
 * ankaanka.org Page Views Cloudflare Worker
 *
 * Supports Cloudflare D1 (binding: DB, recommended: 100k writes/day free & atomic increment)
 * OR Cloudflare KV (binding: VIEWS_KV, zero-SQL fallback).
 *
 * Endpoints:
 *   GET  /health
 *   GET  /api/view?slug=/papers/01-dpo
 *   POST /api/view?slug=/papers/01-dpo   (increments unless crawler UA)
 *   GET  /api/views?slugs=/papers/01-dpo,/blog/hello-new-blog
 */

const ALLOWED_ORIGINS = new Set([
  'https://ankaanka.org',
  'https://www.ankaanka.org',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
]);

const VALID_SLUG_RE = /^\/(?:papers|blog)\/[a-zA-Z0-9._-]{1,120}$/;
const BOT_UA_RE =
  /bot|spider|crawl|slurp|mediapartners|facebookexternalhit|whatsapp|telegrambot|discordbot|curl|wget|python-requests|httpx|axios|go-http-client|headless|lighthouse|pagespeed|prerender/i;

let d1Initialized = false;

function normalizeSlug(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return VALID_SLUG_RE.test(trimmed) ? trimmed : null;
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : 'https://ankaanka.org';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function jsonResponse(request, payload, status = 200, cacheControl = 'no-store') {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      ...corsHeaders(request),
    },
  });
}

async function ensureD1Schema(db) {
  if (d1Initialized) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS page_views (
        slug TEXT PRIMARY KEY,
        views INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  d1Initialized = true;
}

async function readSingle(env, slug) {
  if (env.DB) {
    await ensureD1Schema(env.DB);
    const row = await env.DB.prepare('SELECT views FROM page_views WHERE slug = ?1')
      .bind(slug)
      .first();
    return Number(row?.views || 0);
  }
  if (env.VIEWS_KV) {
    const raw = await env.VIEWS_KV.get(`v:${slug}`);
    return Math.max(0, parseInt(raw || '0', 10) || 0);
  }
  return 0;
}

async function incrementSingle(env, slug) {
  const now = new Date().toISOString();
  if (env.DB) {
    await ensureD1Schema(env.DB);
    const row = await env.DB.prepare(
      `INSERT INTO page_views (slug, views, updated_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(slug) DO UPDATE SET
         views = views + 1,
         updated_at = excluded.updated_at
       RETURNING views`
    )
      .bind(slug, now)
      .first();
    return Number(row?.views || 1);
  }
  if (env.VIEWS_KV) {
    const current = await readSingle(env, slug);
    const next = current + 1;
    await env.VIEWS_KV.put(`v:${slug}`, String(next));
    return next;
  }
  return 0;
}

async function readBatch(env, slugs) {
  const result = {};
  for (const s of slugs) result[s] = 0;
  if (!slugs.length) return result;

  if (env.DB) {
    await ensureD1Schema(env.DB);
    const placeholders = slugs.map((_, i) => `?${i + 1}`).join(',');
    const { results } = await env.DB.prepare(
      `SELECT slug, views FROM page_views WHERE slug IN (${placeholders})`
    )
      .bind(...slugs)
      .all();
    for (const row of results || []) {
      result[row.slug] = Number(row.views || 0);
    }
    return result;
  }

  if (env.VIEWS_KV) {
    const values = await Promise.all(slugs.map((s) => env.VIEWS_KV.get(`v:${s}`)));
    slugs.forEach((s, idx) => {
      result[s] = Math.max(0, parseInt(values[idx] || '0', 10) || 0);
    });
    return result;
  }

  return result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (url.pathname === '/health') {
      const backend = env.DB ? 'd1' : env.VIEWS_KV ? 'kv' : 'unconfigured';
      return jsonResponse(request, { ok: backend !== 'unconfigured', backend }, 200, 'no-store');
    }

    // Batch GET: /api/views?slugs=/papers/01-dpo,/papers/02-score
    if (url.pathname === '/api/views' && request.method === 'GET') {
      const raw = url.searchParams.get('slugs') || '';
      const slugs = Array.from(
        new Set(
          raw
            .split(',')
            .map((item) => normalizeSlug(item))
            .filter(Boolean)
        )
      ).slice(0, 60);

      try {
        const views = await readBatch(env, slugs);
        return jsonResponse(request, { views }, 200, 'public, max-age=60');
      } catch {
        return jsonResponse(request, { views: {}, degraded: true }, 503);
      }
    }

    // Single GET / POST: /api/view?slug=/papers/01-dpo
    if (url.pathname === '/api/view') {
      let rawSlug = url.searchParams.get('slug') || '';
      if (!rawSlug && request.method === 'POST') {
        try {
          const body = await request.json();
          rawSlug = body?.slug || '';
        } catch {}
      }

      const slug = normalizeSlug(rawSlug);
      if (!slug) {
        return jsonResponse(request, { error: 'invalid_slug' }, 400);
      }

      try {
        if (request.method === 'POST') {
          const ua = request.headers.get('User-Agent') || '';
          const isBot = !ua || BOT_UA_RE.test(ua);
          const views = isBot ? await readSingle(env, slug) : await incrementSingle(env, slug);
          return jsonResponse(request, { slug, views, counted: !isBot }, 200, 'no-store');
        }

        if (request.method === 'GET') {
          const views = await readSingle(env, slug);
          return jsonResponse(request, { slug, views }, 200, 'public, max-age=30');
        }
      } catch {
        return jsonResponse(request, { slug, views: null, degraded: true }, 503);
      }
    }

    return jsonResponse(request, { error: 'not_found' }, 404);
  },
};
