// uniform-mail — routes uniform-portal submissions to the right inbox
// (Justin, 2026-12-02).
//
// Called by AFTER INSERT triggers over pg_net (no JWT — MUST be
// deployed with verify_jwt OFF). Payload: {kind: 'order'|'item_request', id}.
//
// Routing (Justin cc'd on everything while the flow proves out):
//   • Galls order        → Laurel Vandagriff      (places the order)
//   • Reimbursement      → accounting@            (cuts the check)
//   • Add-item request   → Chief Getschman + Justin, with one-click
//     Approve / Deny links into the portal's /uniform-decide page. The
//     single-use token is minted here; only its sha-256 lands in the row.
//
// Design matches the legacy uniform portal's notification emails
// (Justin's example, 2026-12-02): grey canvas, navy hero with the
// WCEMS patch + gold eyebrow + white title over a gold rule, an
// ACTION REQUIRED lead, a bordered label/value detail card, gold
// uppercase buttons, navy footer bar. Sent from noreply@, falling
// back to office@ if that mailbox is unavailable (deliver over drop,
// like sched-notify).
//
// Line items are inserted right after the order row, so the order
// branch retries the item fetch briefly before composing.
//
// Secrets already set: GRAPH_TENANT_ID, LIFECYCLE_CLIENT_ID,
// LIFECYCLE_CLIENT_SECRET.

// @ts-expect-error esm.sh URL resolved at runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global available in Edge Runtime
const env = Deno.env

const SUPABASE_URL = env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const SENDER = 'noreply@wallercountyems.com'
const SENDER_FALLBACK = 'office@wallercountyems.com'
const PORTAL = 'https://employee.wallercountyems.com'

const JUSTIN = 'justin.stjohn@wallercountyems.com'
const LAUREL = 'laurel.vandagriff@wallercountyems.com'
const ACCOUNTING = 'accounting@wallercountyems.com'
const CHIEF = 'rhonda.getschman@wallercountyems.com'

const NAVY = '#182644'
const GOLD = '#c9a648'
const RED = '#8a2b2b'
const MUTED = '#8a8f99'

async function graphToken(): Promise<string | null> {
  const tenant = env.get('GRAPH_TENANT_ID')
  const id = env.get('LIFECYCLE_CLIENT_ID')
  const secret = env.get('LIFECYCLE_CLIENT_SECRET')
  if (!tenant || !id || !secret) return null
  const body = new URLSearchParams({
    client_id: id,
    client_secret: secret,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  })
  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    body,
  })
  if (!res.ok) {
    console.warn('[uniform-mail] graph token failed:', res.status)
    return null
  }
  return (await res.json()).access_token as string
}

async function sendMail(
  tok: string,
  to: string[],
  cc: string[],
  subject: string,
  html: string,
  from = SENDER,
): Promise<boolean> {
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${from}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: 'HTML', content: html },
        toRecipients: to.map((a) => ({ emailAddress: { address: a } })),
        ccRecipients: cc.map((a) => ({ emailAddress: { address: a } })),
      },
      saveToSentItems: true,
    }),
  })
  if (!res.ok) {
    const txt = (await res.text()).slice(0, 300)
    if (from === SENDER && (res.status === 404 || txt.includes('ErrorInvalidUser') || txt.includes('MailboxNotEnabledForRESTAPI'))) {
      console.warn('[uniform-mail] noreply@ unavailable, falling back to', SENDER_FALLBACK)
      return sendMail(tok, to, cc, subject, html, SENDER_FALLBACK)
    }
    console.warn('[uniform-mail] sendMail failed:', res.status, txt.slice(0, 200))
  }
  return res.ok
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
const money = (n: unknown) =>
  Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    weekday: 'long', month: 'long', day: '2-digit', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago',
  })

/* ── Legacy uniform-portal email shell ─────────────────────────────── */

function shell(title: string, bodyHtml: string): string {
  return `
  <div style="background:#f3f4f7;padding:28px 12px;">
    <div style="max-width:680px;margin:0 auto;font-family:Segoe UI,Arial,sans-serif;">
      <div style="background:${NAVY};border-bottom:4px solid ${GOLD};border-radius:8px 8px 0 0;padding:34px 24px 28px;text-align:center;">
        <img src="${PORTAL}/wcems-patch.png" width="62" alt="Waller County EMS patch" style="display:block;margin:0 auto 14px;border:0;" />
        <div style="font-size:12px;letter-spacing:0.24em;color:${GOLD};font-weight:600;">WALLER COUNTY EMS</div>
        <div style="font-size:26px;color:#ffffff;font-weight:600;margin-top:6px;">${esc(title)}</div>
      </div>
      <div style="background:#ffffff;padding:30px 36px 36px;color:#273142;font-size:14px;line-height:1.55;">
        ${bodyHtml}
      </div>
      <div style="background:${NAVY};border-radius:0 0 8px 8px;padding:16px 24px;text-align:center;color:#aeb6c6;font-size:11.5px;letter-spacing:0.06em;">
        WALLER COUNTY EMS &nbsp;&middot;&nbsp; HEMPSTEAD, TX &nbsp;&middot;&nbsp; This is an automated notification from the WCEMS Employee Portal.
      </div>
    </div>
  </div>`
}

const kicker = (t: string) =>
  `<div style="font-size:11px;letter-spacing:0.2em;color:${MUTED};font-weight:600;margin:0 0 10px;">${t}</div>`

const card = (rowsHtml: string) =>
  `<div style="border:1px solid #e2e5ec;border-radius:8px;padding:2px 22px;margin:22px 0;">${rowsHtml}</div>`

const row = (label: string, valueHtml: string, last = false) =>
  `<div style="padding:14px 0;${last ? '' : 'border-bottom:1px solid #edeff4;'}">
    <div style="font-size:10.5px;letter-spacing:0.18em;color:${MUTED};font-weight:600;margin:0 0 4px;">${label}</div>
    <div style="font-size:15px;font-weight:700;color:#1a2238;">${valueHtml}</div>
  </div>`

const goldBtn = (label: string, url: string) =>
  `<a href="${url}" style="display:inline-block;background:${GOLD};color:${NAVY};text-decoration:none;font-weight:700;font-size:13px;letter-spacing:0.12em;padding:14px 28px;border-radius:6px;margin:0 10px 8px 0;">${label}</a>`

const redBtn = (label: string, url: string) =>
  `<a href="${url}" style="display:inline-block;background:${RED};color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;letter-spacing:0.12em;padding:14px 28px;border-radius:6px;margin:0 10px 8px 0;">${label}</a>`

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// @ts-expect-error Deno.serve in Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 })

  let kind = '', id = ''
  try {
    const body = (await req.json()) as { kind?: string; id?: string }
    kind = body.kind ?? ''
    id = body.id ?? ''
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }
  if (!id || !['order', 'item_request', 'pickup', 'override'].includes(kind)) return new Response('Bad payload', { status: 400 })

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const tok = await graphToken()
  if (!tok) return new Response('No mail credentials', { status: 500 })

  // ── Add-an-item request ────────────────────────────────────────────
  if (kind === 'item_request') {
    const { data: r } = await supabase
      .from('uniform_item_requests')
      .select('id, requested_by_name, item_name, item_url, reason, category, status, created_at')
      .eq('id', id)
      .maybeSingle()
    if (!r) return new Response('Not found', { status: 404 })
    if (r.status !== 'pending') return new Response('Already decided', { status: 200 })

    // Single-use decide token: raw in the links, only the hash stored.
    const raw = [...crypto.getRandomValues(new Uint8Array(24))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    await supabase
      .from('uniform_item_requests')
      .update({ decide_token_hash: await sha256Hex(raw) })
      .eq('id', id)

    /* Buttons land on the portal's public /uniform-decide page, which
       calls uniform-request-decide. Links must NOT point at the
       function directly: Supabase sandboxes HTML from *.supabase.co
       function URLs into text/plain (anti-phishing). */
    const decide = `${PORTAL}/uniform-decide?id=${id}&token=${raw}`

    const requestEmail = (who: string) =>
      shell(
        'Uniform List Request',
        `${kicker('ACTION REQUIRED')}
        <p style="margin:0;">An employee has asked for an item to be added to the approved uniform list.</p>
        ${card(
          row('REQUESTED BY', esc(r.requested_by_name)) +
          row('ITEM', esc(r.item_name)) +
          (r.item_url ? row('LINK', `<a href="${esc(r.item_url)}" style="color:${NAVY};font-weight:600;font-size:13.5px;word-break:break-all;">${esc(r.item_url)}</a>`) : '') +
          (r.reason ? row('REASON', `<span style="font-weight:400;color:#273142;">${esc(r.reason)}</span>`) : '') +
          row('SUBMITTED', fmtWhen(r.created_at), true),
        )}
        <div style="margin:4px 0 0;">
          ${goldBtn('APPROVE — ADD TO THE LIST', `${decide}&action=approve&who=${who}`)}
          ${redBtn('DENY', `${decide}&action=deny&who=${who}`)}
        </div>
        <p style="margin:14px 0 0;color:${MUTED};font-size:12px;">Either button opens a confirmation page. Approving adds the item to the approved list immediately — the first decision wins, then the links expire.</p>`,
      )

    const ok1 = await sendMail(tok, [CHIEF], [], `Uniform List Request — ${r.item_name}`, requestEmail('chief'))
    const ok2 = await sendMail(tok, [JUSTIN], [], `Uniform List Request — ${r.item_name}`, requestEmail('justin'))
    return new Response(JSON.stringify({ mailed: Number(ok1) + Number(ok2) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // ── Picked up by a supervisor: notify employee + supervisor ────────
  if (kind === 'pickup') {
    const { data: o } = await supabase
      .from('uniform_orders')
      .select('id, picked_up_by, picked_up_at, picked_up_supervisor_user_id, delivery_confirmed_at, account:uniform_accounts(id, name, email)')
      .eq('id', id)
      .maybeSingle()
    if (!o || o.delivery_confirmed_at) return new Response('nothing to send', { status: 200 })
    const { data: its } = await supabase
      .from('uniform_order_items').select('item_name, size, qty').eq('order_id', id).eq('status', 'out')
    const list = (its ?? [])
      .map((i) => row('ITEM', `${esc(i.item_name)} <span style="font-weight:400;color:#273142;">&nbsp;&middot;&nbsp; Size ${esc(i.size || '—')} &middot; Qty ${esc(i.qty ?? 1)}</span>`))
      .join('')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const acct2 = (o as any).account ?? {}
    let supEmail: string | null = null
    if (o.picked_up_supervisor_user_id) {
      const { data: sup } = await supabase.from('app_users').select('email').eq('id', o.picked_up_supervisor_user_id).maybeSingle()
      supEmail = sup?.email ?? null
    }
    let mailed = 0
    if (acct2.email) {
      const html = shell(
        'Your Uniform Items Are On The Way',
        `${kicker('OUT FOR DELIVERY')}
        <p style="margin:0;"><b>${esc(o.picked_up_by ?? 'Your supervisor')}</b> picked up your uniform items from EMS Admin on ${fmtWhen(o.picked_up_at)} and will deliver them to you on shift.</p>
        ${card(list + row('PICKED UP BY', esc(o.picked_up_by ?? '—'), true))}
        <p style="margin:0 0 16px;">Once the items are in your hands, confirm below so the order can close out.</p>
        ${goldBtn('I RECEIVED MY ITEMS — CONFIRM', `${PORTAL}/uniforms`)}`,
      )
      if (await sendMail(tok, [acct2.email], [], `Your uniform items are out for delivery`, html)) mailed++
    }
    if (supEmail) {
      const html = shell(
        'Uniform Delivery In Your Hands',
        `${kicker('DELIVERY ACCOUNTABILITY')}
        <p style="margin:0;">You picked up uniform items for <b>${esc(acct2.name ?? 'an employee')}</b> from EMS Admin on ${fmtWhen(o.picked_up_at)}.</p>
        ${card(list)}
        <p style="margin:0 0 16px;">After you hand them off, either you or ${esc(acct2.name ?? 'the employee')} can confirm the delivery — until then the order stays open under your name.</p>
        ${goldBtn('I DELIVERED THE ITEMS — CONFIRM', `${PORTAL}/uniforms`)}`,
      )
      if (await sendMail(tok, [supEmail], [], `Uniform delivery for ${acct2.name ?? 'an employee'} — confirm when handed off`, html)) mailed++
    }
    return new Response(JSON.stringify({ mailed }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  // ── Over-allowance override: tell the employee exactly what happened
  if (kind === 'override') {
    const { data: o } = await supabase
      .from('uniform_orders')
      .select('id, override_mode, over_amount, account:uniform_accounts(id, name, email, current_balance)')
      .eq('id', id)
      .maybeSingle()
    if (!o) return new Response('Not found', { status: 404 })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const acct3 = (o as any).account ?? {}
    if (!acct3.email) return new Response('no employee email', { status: 200 })
    const overAmt = money(o.over_amount)
    const explain =
      o.override_mode === 'carry_negative'
        ? `Your remaining allowance did not cover the full cost, and admin approved the order anyway. ` +
          `<b>Your allowance balance is now -$${overAmt}</b> — the shortfall carries forward and comes out of your next allowance year.`
        : `Your remaining allowance did not cover the full cost, and admin approved the order anyway. ` +
          `<b>Your allowance was deducted to $0.00, and the remaining $${overAmt} is recorded as owed outside your allowance.</b> ` +
          `Admin will follow up with you on how the difference is being handled.`
    const html = shell(
      'Your Uniform Order Was Approved Over Allowance',
      `${kicker('ALLOWANCE NOTICE')}
      <p style="margin:0 0 14px;">${explain}</p>
      ${card(row('CURRENT ALLOWANCE BALANCE', `$${money(acct3.current_balance)}`, true))}
      <p style="margin:0;color:${MUTED};font-size:12.5px;">Questions about this adjustment? Email laurel.vandagriff@wallercountyems.com or justin.stjohn@wallercountyems.com.</p>`,
    )
    const ok = await sendMail(tok, [acct3.email], [JUSTIN], `Uniform order approved — allowance notice`, html)
    return new Response(JSON.stringify({ mailed: Number(ok) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  // ── Order submitted (Galls request or reimbursement) ───────────────
  const { data: order } = await supabase
    .from('uniform_orders')
    .select('id, type, notes, created_at, account:uniform_accounts(id, name, email, current_balance)')
    .eq('id', id)
    .maybeSingle()
  if (!order) return new Response('Not found', { status: 404 })

  // Items land right after the order row — retry briefly.
  let items: Array<Record<string, unknown>> = []
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data } = await supabase
      .from('uniform_order_items')
      .select('item_name, item_url, size, qty, amount, is_jacket')
      .eq('order_id', id)
      .order('created_at')
    items = data ?? []
    if (items.length) break
    await new Promise((r) => setTimeout(r, 1500))
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const acct = (order as any).account ?? {}
  const name = acct.name ?? 'Unknown employee'

  if (order.type === 'request') {
    const itemRows = items
      .map((i) => {
        const nameHtml = i.item_url
          ? `<a href="${esc(i.item_url)}" style="color:#1a2238;font-weight:700;text-decoration:underline;">${esc(i.item_name)}</a>`
          : `<span style="font-weight:700;color:#1a2238;">${esc(i.item_name)}</span>`
        return row(
          `ITEM${i.is_jacket ? ' &middot; JACKET' : ''}`,
          `${nameHtml}
           <div style="font-weight:400;font-size:13.5px;color:#273142;margin-top:3px;">Size: <b>${esc(i.size || '—')}</b> &nbsp;&middot;&nbsp; Qty: <b>${esc(i.qty ?? 1)}</b></div>`,
        )
      })
      .join('')
    const html = shell(
      'New Uniform Order',
      `${kicker('ACTION REQUIRED')}
      <p style="margin:0;">A new Galls uniform order has been received and is ready to place.</p>
      ${card(
        row('EMPLOYEE', esc(name)) +
        itemRows +
        (order.notes ? row('NOTES', `<span style="font-weight:400;color:#273142;">${esc(order.notes)}</span>`) : '') +
        row('ALLOWANCE REMAINING', `$${money(acct.current_balance)} <span style="font-weight:400;color:${MUTED};font-size:12.5px;">(deductions post when each item is marked ordered with its final price)</span>`) +
        row('SUBMITTED', fmtWhen(order.created_at), true),
      )}
      ${goldBtn('PROCESS IN ADMIN PORTAL', `${PORTAL}/uniforms/admin`)}`,
    )
    const ok = await sendMail(tok, [LAUREL], [JUSTIN], `New Uniform Order — ${name}`, html)
    return new Response(JSON.stringify({ mailed: Number(ok) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // Reimbursement
  const total = items.reduce((s, i) => s + Number(i.amount ?? 0), 0)
  const itemRows = items
    .map((i) =>
      row('ITEM', `${esc(i.item_name)} <span style="font-weight:400;color:#273142;">&nbsp;&middot;&nbsp; $${money(i.amount)}</span>`),
    )
    .join('')
  const html = shell(
    'New Reimbursement Request',
    `${kicker('ACTION REQUIRED')}
    <p style="margin:0;">A new uniform reimbursement request has been received and is awaiting review.</p>
    ${card(
      row('EMPLOYEE', esc(name)) +
      itemRows +
      row('TOTAL', `$${money(total)}`) +
      (order.notes ? row('NOTES', `<span style="font-weight:400;color:#273142;">${esc(order.notes)}</span>`) : '') +
      row('SUBMITTED', fmtWhen(order.created_at), true),
    )}
    <p style="margin:0 0 16px;color:${MUTED};font-size:12.5px;">The receipt photo and the approve / deny controls are in the admin portal.</p>
    ${goldBtn('REVIEW IN ADMIN PORTAL', `${PORTAL}/uniforms/admin`)}`,
  )
  const ok = await sendMail(tok, [ACCOUNTING], [JUSTIN], `New Reimbursement Request — ${name} — $${money(total)}`, html)
  return new Response(JSON.stringify({ mailed: Number(ok) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
})
