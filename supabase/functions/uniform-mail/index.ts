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
// Emails use the house notification shell (navy/gold header, greeting,
// navy button, grey footer — same design as sched-notify). Sent from
// noreply@ (Justin, 2026-12-02), falling back to office@ if that
// mailbox isn't provisioned — deliver over drop, like sched-notify.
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
const GOLD = '#a8842c'
const RED = '#b3261e'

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
    // noreply@ may not be provisioned — deliver from the fallback
    // mailbox instead of dropping, same pattern as sched-notify.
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

/* House notification shell — matches sched-notify's email design. */
function shell(greeting: string, bodyHtml: string, footer: string): string {
  return `
  <div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.55;color:#273142;max-width:640px;">
    <div style="border-bottom:3px solid ${NAVY};padding-bottom:10px;margin-bottom:16px;">
      <div style="font-size:17px;font-weight:700;color:${NAVY};letter-spacing:0.04em;">WALLER COUNTY EMS</div>
      <div style="font-size:11px;letter-spacing:0.14em;color:${GOLD};font-weight:600;">UNIFORM PROGRAM</div>
    </div>
    ${greeting ? `<p>Hi ${esc(greeting)},</p>` : ''}
    ${bodyHtml}
    <p style="margin-top:18px;color:#8a8f99;font-size:12px;">${footer}</p>
  </div>`
}

const btn = (label: string, url: string, color = NAVY) =>
  `<a href="${url}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:600;padding:9px 18px;border-radius:8px;margin:0 10px 0 0;">${label}</a>`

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
  if (!id || !['order', 'item_request'].includes(kind)) return new Response('Bad payload', { status: 400 })

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)
  const tok = await graphToken()
  if (!tok) return new Response('No mail credentials', { status: 500 })

  // ── Add-an-item request ────────────────────────────────────────────
  if (kind === 'item_request') {
    const { data: r } = await supabase
      .from('uniform_item_requests')
      .select('id, requested_by_name, item_name, item_url, reason, category, status')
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

    const requestEmail = (greeting: string, who: string) =>
      shell(
        greeting,
        `<p style="margin:0 0 10px;"><b>${esc(r.requested_by_name)}</b> asked for an item to be added to the approved uniform list:</p>
        <table style="border-collapse:collapse;margin:4px 0 14px;">
          <tr><td style="padding:3px 14px 3px 0;color:#8a8f99;">Item</td><td style="padding:3px 0;"><b>${esc(r.item_name)}</b></td></tr>
          ${r.item_url ? `<tr><td style="padding:3px 14px 3px 0;color:#8a8f99;">Link</td><td style="padding:3px 0;"><a href="${esc(r.item_url)}" style="color:${NAVY};">${esc(r.item_url)}</a></td></tr>` : ''}
          ${r.reason ? `<tr><td style="padding:3px 14px 3px 0;color:#8a8f99;">Why</td><td style="padding:3px 0;">${esc(r.reason)}</td></tr>` : ''}
        </table>
        <p style="margin:16px 0 0;">
          ${btn('Approve — add to the list', `${decide}&action=approve&who=${who}`)}
          ${btn('Deny', `${decide}&action=deny&who=${who}`, RED)}
        </p>`,
        'Either button opens a confirmation page. Approving adds the item to the approved list immediately — the first decision wins, then the links expire.',
      )

    const ok1 = await sendMail(tok, [CHIEF], [], `Uniform list request — ${r.item_name}`, requestEmail('Chief', 'chief'))
    const ok2 = await sendMail(tok, [JUSTIN], [], `Uniform list request — ${r.item_name}`, requestEmail('Justin', 'justin'))
    return new Response(JSON.stringify({ mailed: Number(ok1) + Number(ok2) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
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
    const rows = items
      .map(
        (i) => `<tr>
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #e4e7ee;">
            <b>${esc(i.item_name)}</b>${i.is_jacket ? ` <span style="color:${GOLD};">(jacket)</span>` : ''}
            ${i.item_url ? `<br><a href="${esc(i.item_url)}" style="font-size:13px;color:${NAVY};">${esc(i.item_url)}</a>` : ''}
          </td>
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #e4e7ee;">${esc(i.size || '—')}</td>
          <td style="padding:6px 0;border-bottom:1px solid #e4e7ee;">${esc(i.qty ?? 1)}</td>
        </tr>`,
      )
      .join('')
    const html = shell(
      'Laurel',
      `<p style="margin:0 0 10px;"><b>${esc(name)}</b> submitted a Galls uniform order (${items.length} item${items.length === 1 ? '' : 's'}).</p>
      <table style="border-collapse:collapse;margin:4px 0 14px;min-width:420px;">
        <tr><th align="left" style="padding:0 14px 6px 0;color:#8a8f99;font-size:12px;">ITEM</th>
            <th align="left" style="padding:0 14px 6px 0;color:#8a8f99;font-size:12px;">SIZE</th>
            <th align="left" style="padding:0 0 6px;color:#8a8f99;font-size:12px;">QTY</th></tr>
        ${rows}
      </table>
      ${order.notes ? `<p style="margin:0 0 10px;"><b>Notes:</b> ${esc(order.notes)}</p>` : ''}
      <p style="margin:0 0 10px;">Allowance remaining: <b>$${money(acct.current_balance)}</b>
      (deductions post when each item is marked ordered with its final price).</p>
      <p style="margin:16px 0 0;">${btn('Process in the admin panel', `${PORTAL}/uniforms/admin`)}</p>`,
      'Sent automatically by the employee portal when an order is submitted.',
    )
    const ok = await sendMail(tok, [LAUREL], [JUSTIN], `Uniform order — ${name}`, html)
    return new Response(JSON.stringify({ mailed: Number(ok) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  // Reimbursement
  const total = items.reduce((s, i) => s + Number(i.amount ?? 0), 0)
  const rows = items
    .map(
      (i) => `<tr>
        <td style="padding:6px 14px 6px 0;border-bottom:1px solid #e4e7ee;">${esc(i.item_name)}</td>
        <td align="right" style="padding:6px 0;border-bottom:1px solid #e4e7ee;">$${money(i.amount)}</td>
      </tr>`,
    )
    .join('')
  const html = shell(
    '',
    `<p style="margin:0 0 10px;"><b>${esc(name)}</b> submitted a uniform reimbursement request for <b>$${money(total)}</b>.</p>
    <table style="border-collapse:collapse;margin:4px 0 14px;min-width:360px;">${rows}
      <tr><td style="padding:8px 14px 0 0;"><b>Total</b></td><td align="right" style="padding:8px 0 0;"><b>$${money(total)}</b></td></tr>
    </table>
    ${order.notes ? `<p style="margin:0 0 10px;"><b>Notes:</b> ${esc(order.notes)}</p>` : ''}
    <p style="margin:0 0 10px;">The receipt photo and the approve / deny controls are in the admin panel.</p>
    <p style="margin:16px 0 0;">${btn('Review in the admin panel', `${PORTAL}/uniforms/admin`)}</p>`,
    'Sent automatically by the employee portal when a reimbursement is submitted.',
  )
  const ok = await sendMail(tok, [ACCOUNTING], [JUSTIN], `Uniform reimbursement — ${name} — $${money(total)}`, html)
  return new Response(JSON.stringify({ mailed: Number(ok) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
})
