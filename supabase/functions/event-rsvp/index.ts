// event-rsvp — public JSON API for invite-only event RSVP pages (public/lab-rsvp.html).
//
// IMPORTANT: verify_jwt must stay OFF — this function is called by a public page with no
// Supabase session. Access is gated by the event's secret link token (invite_events.token):
// only people who were sent the link can read or act on the event. An MCP redeploy can
// silently reset verify_jwt — check before redeploying.
//
// The Supabase gateway rewrites function responses to text/plain + sandbox CSP, so this
// function serves JSON only; the browser page lives on the portal (lab-rsvp.html).
//
// Actions (POST JSON):
//   { action: 'info',   e }                    -> event details + spots remaining
//   { action: 'rsvp',   e, name, email, phone } -> confirm a spot (capacity-checked)
//   { action: 'cancel', e, c }                 -> cancel via cancel_token (from the confirmation email)
//
// Emails send via MS Graph (LIFECYCLE app creds) from education@wallercountyems.com:
// a confirmation (with cancel link) to the registrant, and a notify to Justin per RSVP/cancel.

import { createClient } from 'npm:@supabase/supabase-js@2'

const env = Deno.env
const SENDER = 'education@wallercountyems.com'
const NOTIFY = 'justin.stjohn@wallercountyems.com'
const PAGE = 'https://employee.wallercountyems.com/lab-rsvp.html'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

async function graphToken(): Promise<string> {
  const body = new URLSearchParams({
    client_id: env.get('LIFECYCLE_CLIENT_ID')!,
    client_secret: env.get('LIFECYCLE_CLIENT_SECRET')!,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  })
  const res = await fetch(
    `https://login.microsoftonline.com/${env.get('GRAPH_TENANT_ID')}/oauth2/v2.0/token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() },
  )
  if (!res.ok) throw new Error(`Graph token ${res.status}`)
  return (await res.json()).access_token
}

async function sendMail(token: string, to: string, subject: string, html: string): Promise<boolean> {
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: 'HTML', content: html },
        toRecipients: [{ emailAddress: { address: to } }],
      },
      saveToSentItems: false,
    }),
  })
  return res.status === 202
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function whenText(ev: { starts_at: string; ends_at: string | null }): string {
  const opt: Intl.DateTimeFormatOptions = {
    timeZone: 'America/Chicago', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }
  const day = new Date(ev.starts_at).toLocaleDateString('en-US', opt)
  const t = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '')
  return ev.ends_at ? `${day} \u00b7 ${t(ev.starts_at)}\u2013${t(ev.ends_at)}` : day
}

const PATCH = 'https://employee.wallercountyems.com/wcems-patch.png'
const NAVY = '#182644'
const GOLD = '#a8842c'
const GOLD_INK = '#8a6d33'

interface EvLike { title: string; location: string | null; starts_at: string; ends_at: string | null; note: string | null }

/** Party-invite structure in portal navy and gold: centered patch head, banner band, detail rows. */
function eventEmail(ev: EvLike, bandText: string, bodyHtml: string): string {
  const [mainTitle, hostPart] = ev.title.split(' \u2014 ')
  return `<!doctype html><html><body style="margin:0;padding:0;background:#eef0f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f4;padding:24px 10px;">
<tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;width:100%;background:#ffffff;border:1px solid #d5d8db;border-radius:8px;overflow:hidden;">
  <tr><td style="height:8px;background:${NAVY};border-bottom:2px solid ${GOLD};font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td align="center" style="background:#f7f8fb;padding:24px 24px 16px;border-bottom:1px solid #e3e6ec;">
    <img src="${PATCH}" alt="Waller County EMS" width="84" height="84" style="display:block;margin:0 auto;">
    <div style="font:700 10.5px/1.4 Arial,sans-serif;letter-spacing:4px;color:${GOLD_INK};margin-top:10px;">WALLER COUNTY EMS</div>
    <div style="font:700 10.5px/1.4 Arial,sans-serif;letter-spacing:3px;color:${NAVY};">TRAINING &amp; EDUCATION</div>
    <div style="font:italic 500 28px/1.15 Georgia,'Times New Roman',serif;color:${NAVY};margin:10px 0 10px;">${esc(mainTitle)}</div>
    <div style="font:14px/1.5 Arial,sans-serif;color:#20242c;"><strong>${whenText(ev)}</strong></div>
    ${ev.location ? `<div style="font:13px/1.5 Arial,sans-serif;color:#4a5262;">${esc(ev.location)}</div>` : ''}
    ${hostPart ? `<div style="font:13px/1.5 Arial,sans-serif;color:#4a5262;">Hosted by ${esc(hostPart)}</div>` : ''}
  </td></tr>
  <tr><td align="center" style="background:${NAVY};padding:9px 16px;">
    <span style="font:700 12.5px/1.4 Arial,sans-serif;letter-spacing:1.5px;color:#e9d9ae;">${bandText}</span>
  </td></tr>
  ${bodyHtml}
  <tr><td align="center" style="border-top:1px solid #e3e6ec;background:${NAVY};padding:14px 18px;">
    <div style="font:700 10.5px/1.5 Arial,sans-serif;letter-spacing:2.5px;color:#c9b37a;">WALLER COUNTY EMS &middot; CLINICAL DEPARTMENT</div>
    <div style="font:11px/1.6 Arial,sans-serif;color:#8d9ab8;margin-top:4px;">1134 Austin St, Hempstead, TX 77445 &middot; 979-826-6063<br>
    This mailbox is unmonitored. Questions? Email justin.stjohn@wallercountyems.com</div>
  </td></tr>
</table>
</td></tr></table></body></html>`
}

function detailRow(label: string, value: string): string {
  return `<tr>
    <td style="padding:7px 0 7px 28px;font:700 10.5px/1.5 Arial,sans-serif;letter-spacing:1.5px;color:${GOLD_INK};vertical-align:top;white-space:nowrap;">${label}</td>
    <td style="padding:7px 28px 7px 16px;font:14px/1.55 Arial,sans-serif;color:#20242c;">${value}</td>
  </tr>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  let body: Record<string, string>
  try { body = await req.json() } catch { return json({ error: 'bad json' }, 400) }
  const action = String(body.action || '')
  const token = String(body.e || '')
  if (!token) return json({ error: 'missing token' }, 400)

  const sb = createClient(env.get('SUPABASE_URL')!, env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: ev } = await sb.from('invite_events').select('*').eq('token', token).eq('active', true).maybeSingle()
  if (!ev) return json({ error: 'not found' }, 404)

  const countConfirmed = async () => {
    const { count } = await sb.from('invite_rsvps').select('id', { count: 'exact', head: true })
      .eq('event_id', ev.id).eq('status', 'confirmed')
    return count ?? 0
  }

  if (action === 'info') {
    const n = await countConfirmed()
    return json({
      title: ev.title, location: ev.location, when: whenText(ev), note: ev.note,
      capacity: ev.capacity, taken: n, spotsLeft: Math.max(0, ev.capacity - n), full: n >= ev.capacity,
    })
  }

  if (action === 'rsvp') {
    const name = String(body.name || '').trim().slice(0, 120)
    const email = String(body.email || '').trim().toLowerCase().slice(0, 200)
    const phone = String(body.phone || '').trim().slice(0, 40)
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'name and a valid email are required' }, 400)

    const n = await countConfirmed()
    if (n >= ev.capacity) return json({ error: 'full', spotsLeft: 0 }, 409)

    const { data: row, error } = await sb.from('invite_rsvps')
      .insert({ event_id: ev.id, name, email, phone: phone || null }).select('*').single()
    if (error) {
      if (String(error.code) === '23505') return json({ error: 'already registered', duplicate: true }, 409)
      return json({ error: 'could not save' }, 500)
    }

    const left = Math.max(0, ev.capacity - n - 1)
    try {
      const g = await graphToken()
      const cancelUrl = `${PAGE}?e=${encodeURIComponent(ev.token)}&cancel=${row.cancel_token}`
      const confirmBody = `
  <tr><td style="padding:20px 28px 6px;font:15px/1.6 Arial,sans-serif;color:#20242c;">
    Hi ${esc(name.split(' ')[0])},<br><br>
    Your spot is reserved \u2014 here is everything you need to know:
  </td></tr>
  <tr><td style="padding:8px 0 4px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${detailRow('WHEN', `<strong>${whenText(ev)}</strong>`)}
      ${detailRow('WHERE', esc(ev.location || ''))}
      ${detailRow('ATTIRE', 'Scrubs or a department duty uniform. Gowns, gloves, shoe covers, and eye protection are provided.')}
      ${detailRow('EQUIPMENT', 'All equipment and supplies will be provided \u2014 you do not need to bring anything.')}
    </table>
  </td></tr>
  <tr><td align="center" style="padding:16px 28px 8px;">
    <a href="${cancelUrl}" style="display:block;background:#ffffff;border:1.5px solid #c3a66a;border-radius:7px;color:#8a2b2b;font:700 14px/1 Arial,sans-serif;text-decoration:none;padding:13px 10px;">Can&rsquo;t make it anymore? Cancel my spot</a>
  </td></tr>
  <tr><td style="padding:4px 28px 20px;font:12.5px/1.6 Arial,sans-serif;color:#7a8294;">
    Cancelling releases your spot so it can be offered to someone else.
  </td></tr>`
      await sendMail(g, email, `Confirmed: ${ev.title}`, eventEmail(ev, '\u2713 &nbsp;YOUR SPOT IS CONFIRMED', confirmBody))
      const notifyBody = `
  <tr><td style="padding:20px 28px 20px;font:15px/1.7 Arial,sans-serif;color:#20242c;">
    <strong>${esc(name)}</strong> confirmed a spot.<br>
    ${esc(email)}${phone ? ' \u00b7 ' + esc(phone) : ''}<br><br>
    <strong style="color:#182644;">${n + 1} of ${ev.capacity}</strong> spots are now taken.
  </td></tr>`
      await sendMail(g, NOTIFY, `RSVP: ${name} \u2014 ${ev.title} (${n + 1} of ${ev.capacity})`,
        eventEmail(ev, `NEW RSVP \u00b7 ${n + 1} OF ${ev.capacity} TAKEN`, notifyBody))
    } catch (_) { /* mail failure never blocks the RSVP */ }

    return json({ ok: true, spotsLeft: left })
  }

  if (action === 'cancel') {
    const c = String(body.c || '')
    if (!c) return json({ error: 'missing cancel token' }, 400)
    const { data: row } = await sb.from('invite_rsvps').select('*')
      .eq('event_id', ev.id).eq('cancel_token', c).maybeSingle()
    if (!row) return json({ error: 'not found' }, 404)
    if (row.status === 'cancelled') return json({ ok: true, already: true })

    await sb.from('invite_rsvps')
      .update({ status: 'cancelled', cancelled_at: new Date().toISOString() }).eq('id', row.id)
    try {
      const g = await graphToken()
      const n = await countConfirmed()
      const cancelBody = `
  <tr><td style="padding:20px 28px 20px;font:15px/1.7 Arial,sans-serif;color:#20242c;">
    <strong>${esc(row.name)}</strong> cancelled their spot.<br><br>
    <strong style="color:#182644;">${n} of ${ev.capacity}</strong> spots are now taken.
  </td></tr>`
      await sendMail(g, NOTIFY, `RSVP cancelled: ${row.name} \u2014 ${ev.title} (${n} of ${ev.capacity})`,
        eventEmail(ev, `RSVP CANCELLED \u00b7 ${n} OF ${ev.capacity} TAKEN`, cancelBody))
    } catch (_) { /* ignore */ }
    return json({ ok: true })
  }

  return json({ error: 'unknown action' }, 400)
})
