// uniform-unfurl — Galls product link unfurler behind the uniform
// shop (Justin, 2026-12-02: "open Galls in the app and allow them to
// select the item… like an amazon or ecommerce experience").
//
// Galls has no public API, but its product pages carry clean og:title
// / og:image metadata plus the price in embedded JSON. POST {url} →
// {name, image, price}, cached in uniform_catalog_cache (30 days) so
// each product is fetched once.
//
// Deployed with verify_jwt ON (default) — only signed-in portal users
// can trigger a fetch. The host allowlist below is the SSRF guard: we
// will only ever fetch galls.com product pages.

// @ts-expect-error esm.sh URL resolved at runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global available in Edge Runtime
const env = Deno.env

const SUPABASE_URL = env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const ALLOWED_HOSTS = new Set(['www.galls.com', 'galls.com'])
const CACHE_DAYS = 30
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

/* content values regularly hold the other quote char ("GALLS Men's …"),
   so each alternative matches to ITS OWN closing quote, never [^"']. */
function meta(html: string, prop: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=(?:"([^"]*)"|'([^']*)')`, 'i')
  const alt = new RegExp(`<meta[^>]+content=(?:"([^"]*)"|'([^']*)')[^>]+(?:property|name)=["']${prop}["']`, 'i')
  const m = html.match(re) ?? html.match(alt)
  const v = m?.[1] ?? m?.[2] ?? null
  return v ? decodeEntities(v) : null
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function findPrice(html: string): number | null {
  // JSON-LD / embedded product JSON: "price":"61.75" or "price":61.75
  const m = html.match(/"price"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/)
  if (m) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0 && n < 10000) return n
  }
  return null
}

function cleanName(s: string | null): string | null {
  if (!s) return null
  return s.replace(/\s*\|\s*GALLS\s*$/i, '').trim() || null
}

// @ts-expect-error Deno.serve in Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  let raw = ''
  try {
    raw = ((await req.json()) as { url?: string }).url ?? ''
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }

  let target: URL
  try {
    target = new URL(raw)
  } catch {
    return json({ error: 'Not a URL' }, 400)
  }
  if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) {
    return json({ error: 'Only galls.com product links can be previewed' }, 400)
  }
  // Normalize: strip query/fragment so the cache keys on the product page.
  const canonical = `https://www.galls.com${target.pathname}`

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

  const { data: cached } = await supabase
    .from('uniform_catalog_cache')
    .select('item_url, name, image_url, price, fetched_at')
    .eq('item_url', canonical)
    .maybeSingle()
  if (cached?.fetched_at && Date.now() - new Date(cached.fetched_at).getTime() < CACHE_DAYS * 86400_000) {
    return json({ url: canonical, name: cached.name, image: cached.image_url, price: cached.price, cached: true })
  }

  let html = ''
  try {
    const res = await fetch(canonical, { headers: { 'User-Agent': UA, Accept: 'text/html' }, redirect: 'follow' })
    if (!res.ok) return json({ error: `Galls answered ${res.status}` }, 502)
    // Product pages are ~500 KB; cap the read defensively.
    html = (await res.text()).slice(0, 1_500_000)
  } catch {
    return json({ error: 'Could not reach Galls' }, 502)
  }

  const name = cleanName(meta(html, 'og:title'))
  const image = meta(html, 'og:image')
  const price = findPrice(html)
  if (!name) return json({ error: 'That page does not look like a Galls product' }, 422)

  await supabase.from('uniform_catalog_cache').upsert(
    { item_url: canonical, name, image_url: image, price, fetched_at: new Date().toISOString() },
    { onConflict: 'item_url' },
  )

  return json({ url: canonical, name, image, price, cached: false })
})
