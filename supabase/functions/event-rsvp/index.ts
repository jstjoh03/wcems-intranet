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
const LOGO = 'https://employee.wallercountyems.com/email-logo.png'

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
  return ev.ends_at ? `${day} · ${t(ev.starts_at)}–${t(ev.ends_at)}` : day
}

function shell(inner: string): string {
  return `<div style="margin:0;padding:24px 12px;background:#f3f4f7;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d9dce3;border-top:4px solid #a8842c;">
    <div style="background:#182644;padding:18px 24px;"><img src="${LOGO}" width="48" height="52" alt="Waller County EMS" style="display:block;border:0;"></div>
    <div style="padding:24px;color:#273142;font-size:15px;line-height:1.6;">${inner}</div>
    <div style="padding:14px 24px;background:#182644;color:#c9b37a;font-size:11px;letter-spacing:1px;">
      WALLER COUNTY EMS &middot; CLINICAL DEPARTMENT<br>
      <span style="color:#8d9ab8;letter-spacing:0;">1134 Austin St, Hempstead, TX 77445 &middot; 979-826-6063<br>
      This mailbox is unmonitored. Questions? Email justin.stjohn@wallercountyems.com</span>
    </div>
  </div></div>`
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
      await sendMail(g, email, `Confirmed: ${ev.title}`, shell(
        `<p style="margin:0 0 12px 0;"><strong style="color:#182644;">Your spot is confirmed.</strong></p>
         <p style="margin:0 0 12px 0;"><strong>${esc(ev.title)}</strong><br>${whenText(ev)}<br>${esc(ev.location || '')}</p>
         ${ev.note ? `<p style="margin:0 0 12px 0;">${esc(ev.note)}</p>` : ''}
         <p style="margin:0 0 12px 0;">What to wear: scrubs or a department duty uniform. Gowns, gloves, shoe covers, and eye protection are provided.</p>
         <p style="margin:0;">Plans change? <a href="${cancelUrl}" style="color:#182644;">Cancel your spot</a> so it can be offered to someone else.</p>`,
      ))
      await sendMail(g, NOTIFY, `RSVP: ${name} — ${ev.title} (${n + 1} of ${ev.capacity})`, shell(
        `<p style="margin:0;"><strong>${esc(name)}</strong> (${esc(email)}${phone ? ' · ' + esc(phone) : ''}) confirmed for
         <strong>${esc(ev.title)}</strong>.<br>${n + 1} of ${ev.capacity} spots are now taken.</p>`,
      ))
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
      await sendMail(g, NOTIFY, `RSVP cancelled: ${row.name} — ${ev.title} (${n} of ${ev.capacity})`, shell(
        `<p style="margin:0;"><strong>${esc(row.name)}</strong> cancelled their spot for <strong>${esc(ev.title)}</strong>.<br>
         ${n} of ${ev.capacity} spots are now taken.</p>`,
      ))
    } catch (_) { /* ignore */ }
    return json({ ok: true })
  }

  return json({ error: 'unknown action' }, 400)
})
