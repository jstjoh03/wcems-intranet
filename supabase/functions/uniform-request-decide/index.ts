// uniform-request-decide — JSON API behind the portal's /uniform-decide
// page (Justin, 2026-12-02).
//
// The Approve / Deny buttons in the add-an-item emails link to
// https://employee.wallercountyems.com/uniform-decide, a public portal
// route that renders the confirm UI and calls this function. The
// function itself cannot serve that page: Supabase's gateway rewrites
// HTML from *.supabase.co function URLs to text/plain with a sandbox
// CSP (anti-phishing), which we found out live on cutover day.
//
// Deployed with verify_jwt OFF: the Chief clicks a link in Outlook,
// no portal session involved. Auth is the single-use token minted by
// uniform-mail — only its sha-256 is stored on the request row.
//
// POST {id, token, mode:'peek'}             → request details for the page
// POST {id, token, mode:'decide', action, who} → claim + act
// Link scanners only GET, and a GET decides nothing here; the decision
// is a user click on the portal page. First decision wins; later
// clicks learn who decided. Approve inserts into uniform_approved_items
// (it appears in the portal picker immediately); the requester gets a
// push either way.
//
// Secrets already set: VAPID_*.

// @ts-expect-error npm specifier resolved by Supabase Edge Runtime
import webpush from 'npm:web-push@3.6.7'
// @ts-expect-error esm.sh URL resolved at runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global available in Edge Runtime
const env = Deno.env

const SUPABASE_URL = env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const VAPID_PUBLIC_KEY = env.get('VAPID_PUBLIC_KEY') ?? ''
const VAPID_PRIVATE_KEY = env.get('VAPID_PRIVATE_KEY') ?? ''
const VAPID_SUBJECT = env.get('VAPID_SUBJECT') ?? ''

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
}

const WHO_NAMES: Record<string, string> = {
  chief: 'Chief Getschman',
  justin: 'Justin St. John',
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// @ts-expect-error Deno.serve in Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  let id = '', token = '', mode = '', action = '', who = ''
  try {
    const b = (await req.json()) as Record<string, string | undefined>
    id = b.id ?? ''
    token = b.token ?? ''
    mode = b.mode ?? ''
    action = b.action ?? ''
    who = b.who ?? ''
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400)
  }
  if (!id || !token || !['peek', 'decide'].includes(mode)) {
    return json({ ok: false, error: 'invalid_link' }, 400)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const { data: r } = await supabase
    .from('uniform_item_requests')
    .select('id, account_id, requested_by_name, item_name, item_url, reason, category, status, decide_token_hash, decided_by, decided_at')
    .eq('id', id)
    .maybeSingle()

  if (!r || !r.decide_token_hash || (await sha256Hex(token)) !== r.decide_token_hash) {
    return json({ ok: false, error: 'invalid_link' }, 404)
  }

  if (mode === 'peek' || r.status !== 'pending') {
    return json({
      ok: true,
      status: r.status,
      item_name: r.item_name,
      item_url: r.item_url,
      reason: r.reason,
      requested_by_name: r.requested_by_name,
      decided_by: r.decided_by,
      decided_at: r.decided_at,
    })
  }

  if (!['approve', 'deny'].includes(action)) return json({ ok: false, error: 'invalid_link' }, 400)

  const decider = WHO_NAMES[who] ?? 'Email link'
  const now = new Date().toISOString()

  // First decision wins: the status guard in the UPDATE is the claim.
  const { data: claimed } = await supabase
    .from('uniform_item_requests')
    .update({ status: action === 'approve' ? 'approved' : 'denied', decided_by: decider, decided_at: now })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
  if (!claimed?.length) {
    const { data: fresh } = await supabase
      .from('uniform_item_requests')
      .select('status, decided_by, decided_at')
      .eq('id', id)
      .maybeSingle()
    return json({
      ok: true,
      already: true,
      status: fresh?.status ?? 'decided',
      decided_by: fresh?.decided_by ?? null,
      decided_at: fresh?.decided_at ?? null,
      item_name: r.item_name,
    })
  }

  if (action === 'approve') {
    await supabase.from('uniform_approved_items').insert({
      name: r.item_name,
      item_url: r.item_url,
      category: r.category || 'jacket',
      notes: `Requested by ${r.requested_by_name}; approved by ${decider}`,
    })
  }

  // Push the outcome to the requester's devices.
  if (r.account_id && VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT) {
    const { data: acct } = await supabase
      .from('uniform_accounts')
      .select('user_id')
      .eq('id', r.account_id)
      .maybeSingle()
    if (acct?.user_id) {
      const { data: subs } = await supabase
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth')
        .eq('user_id', acct.user_id)
      const list = (subs ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[]
      const payload = JSON.stringify({
        title: action === 'approve' ? 'Uniform item approved' : 'Uniform item request',
        body:
          action === 'approve'
            ? `✅ ${r.item_name} is now on the approved list — you can order it.`
            : `Your request to add ${r.item_name} was not approved.`,
        url: '/uniforms',
        tag: `uniform-req-${r.id}`,
        icon: '/wcems-patch.png',
        badge: '/wcems-patch.png',
      })
      const results = await Promise.allSettled(
        list.map((s) =>
          webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload),
        ),
      )
      const dead: string[] = []
      results.forEach((res, i) => {
        if (res.status === 'rejected') {
          const err = res.reason as { statusCode?: number }
          if (err.statusCode === 404 || err.statusCode === 410) dead.push(list[i].id)
        }
      })
      if (dead.length) await supabase.from('push_subscriptions').delete().in('id', dead)
    }
  }

  return json({
    ok: true,
    outcome: action === 'approve' ? 'approved' : 'denied',
    item_name: r.item_name,
    requested_by_name: r.requested_by_name,
    decided_by: decider,
  })
})
