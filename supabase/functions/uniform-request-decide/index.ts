// uniform-request-decide — the Approve / Deny links in the
// add-an-item emails land here (Justin, 2026-12-02).
//
// Deployed with verify_jwt OFF: the Chief clicks a link in Outlook,
// no portal session involved. Auth is the single-use token minted by
// uniform-mail — only its sha-256 is stored on the request row.
//
// Link scanners (Outlook SafeLinks) prefetch GETs, so the first GET
// never decides anything: it renders a small branded page with one
// Confirm button, and only the confirmed GET executes. Approve
// inserts the item into uniform_approved_items (it appears in the
// portal picker immediately); the requester gets a push either way.
// First decision wins; later clicks see who decided.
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

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function page(title: string, body: string, tone: 'ok' | 'warn' | 'err' = 'ok'): Response {
  const color = tone === 'ok' ? '#1d6b3a' : tone === 'warn' ? '#996c15' : '#8a2b2b'
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8">
     <meta name="viewport" content="width=device-width, initial-scale=1">
     <meta name="robots" content="noindex"><title>${esc(title)}</title></head>
     <body style="margin:0;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;background:#f3f4f7">
     <div style="max-width:460px;margin:60px auto;padding:0 20px">
       <div style="background:#fff;border:1px solid #d9dce3;border-top:4px solid ${color};border-radius:6px;padding:28px 26px">
         <p style="margin:0 0 4px;font-size:11px;letter-spacing:.14em;color:#6a7080">WALLER COUNTY EMS · UNIFORM PROGRAM</p>
         <h1 style="margin:0 0 12px;font-size:20px;color:#1a2238">${esc(title)}</h1>
         ${body}
       </div>
       <p style="color:#9aa0ad;font-size:12px;text-align:center;margin-top:14px">Employee portal · automated page</p>
     </div></body></html>`,
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// @ts-expect-error Deno.serve in Edge Runtime
Deno.serve(async (req: Request) => {
  const url = new URL(req.url)
  const id = url.searchParams.get('id') ?? ''
  const token = url.searchParams.get('token') ?? ''
  const action = url.searchParams.get('action') ?? ''
  const who = url.searchParams.get('who') ?? ''
  const confirmed = url.searchParams.get('confirm') === '1'

  if (!id || !token || !['approve', 'deny'].includes(action)) {
    return page('Link not valid', `<p style="color:#444">This link is incomplete. Use the buttons from the request email.</p>`, 'err')
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const { data: r } = await supabase
    .from('uniform_item_requests')
    .select('id, account_id, requested_by_name, item_name, item_url, reason, category, status, decide_token_hash, decided_by, decided_at')
    .eq('id', id)
    .maybeSingle()

  if (!r || !r.decide_token_hash || (await sha256Hex(token)) !== r.decide_token_hash) {
    return page('Link not valid', `<p style="color:#444">This link doesn't match an open request. It may have been revoked.</p>`, 'err')
  }

  if (r.status !== 'pending') {
    const when = r.decided_at
      ? new Date(r.decided_at).toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : ''
    return page(
      'Already decided',
      `<p style="color:#444"><b>${esc(r.item_name)}</b> was already ${r.status}
       ${r.decided_by ? `by ${esc(r.decided_by)}` : ''}${when ? ` on ${when}` : ''}. Nothing more to do.</p>`,
      'warn',
    )
  }

  // First GET is never the decision — scanners prefetch links.
  if (!confirmed) {
    const confirmUrl = `${url.pathname}?id=${id}&token=${token}&action=${action}&who=${who}&confirm=1`
    const verb = action === 'approve' ? 'Approve' : 'Deny'
    const color = action === 'approve' ? '#1d6b3a' : '#8a2b2b'
    return page(
      `${verb} this item?`,
      `<p style="color:#444;margin:0 0 6px"><b>${esc(r.item_name)}</b></p>
       ${r.item_url ? `<p style="margin:0 0 6px"><a href="${esc(r.item_url)}" style="font-size:13px">${esc(r.item_url)}</a></p>` : ''}
       <p style="color:#666;font-size:13px;margin:0 0 18px">Requested by ${esc(r.requested_by_name)}${r.reason ? ` — “${esc(r.reason)}”` : ''}</p>
       <a href="${confirmUrl}" style="display:inline-block;padding:13px 30px;background:${color};color:#fff;text-decoration:none;border-radius:4px;font-weight:700">
         ${verb === 'Approve' ? 'Confirm — add to the approved list' : 'Confirm denial'}</a>`,
      action === 'approve' ? 'ok' : 'err',
    )
  }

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
    return page('Already decided', `<p style="color:#444">Someone else decided this request a moment ago.</p>`, 'warn')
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

  return action === 'approve'
    ? page(
        'Approved',
        `<p style="color:#444"><b>${esc(r.item_name)}</b> is now on the approved uniform list —
         employees can pick it in the portal immediately. ${esc(r.requested_by_name)} has been notified.</p>`,
        'ok',
      )
    : page(
        'Denied',
        `<p style="color:#444">The request for <b>${esc(r.item_name)}</b> was denied.
         ${esc(r.requested_by_name)} has been notified.</p>`,
        'err',
      )
})
