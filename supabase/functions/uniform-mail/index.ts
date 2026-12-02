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
//     Approve / Deny links into uniform-request-decide. The single-use
//     token is minted here; only its sha-256 lands in the row.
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
const SENDER = 'office@wallercountyems.com'
const PORTAL = 'https://employee.wallercountyems.com'

const JUSTIN = 'justin.stjohn@wallercountyems.com'
const LAUREL = 'laurel.vandagriff@wallercountyems.com'
const ACCOUNTING = 'accounting@wallercountyems.com'
const CHIEF = 'rhonda.getschman@wallercountyems.com'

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
) {
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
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
  if (!res.ok) console.warn('[uniform-mail] sendMail failed:', res.status, (await res.text()).slice(0, 200))
  return res.ok
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
const money = (n: unknown) =>
  Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const FOOT = `<p style="color:#888;font-size:12px">Waller County EMS employee portal · automated notice</p>`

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
    const btn = (label: string, url: string, color: string) =>
      `<a href="${url}" style="display:inline-block;padding:12px 28px;margin:4px 10px 4px 0;background:${color};color:#fff;text-decoration:none;border-radius:4px;font-weight:700">${label}</a>`

    const html = `
      <p><b>${esc(r.requested_by_name)}</b> asked for an item to be added to the approved uniform list:</p>
      <table style="border-collapse:collapse;margin:10px 0 16px">
        <tr><td style="padding:3px 14px 3px 0;color:#666">Item</td><td style="padding:3px 0"><b>${esc(r.item_name)}</b></td></tr>
        ${r.item_url ? `<tr><td style="padding:3px 14px 3px 0;color:#666">Link</td><td style="padding:3px 0"><a href="${esc(r.item_url)}">${esc(r.item_url)}</a></td></tr>` : ''}
        ${r.reason ? `<tr><td style="padding:3px 14px 3px 0;color:#666">Why</td><td style="padding:3px 0">${esc(r.reason)}</td></tr>` : ''}
      </table>
      <p>
        ${btn('Approve — add to the list', `${decide}&action=approve&who=chief`, '#1d6b3a')}
        ${btn('Deny', `${decide}&action=deny&who=chief`, '#8a2b2b')}
      </p>
      <p style="color:#666;font-size:13px">Either button opens a small confirmation page. Approving adds the
      item to the approved list in the portal immediately — nothing else to do. The first decision
      wins; the links then expire.</p>
      ${FOOT}`

    const htmlJustin = html.replaceAll('&who=chief', '&who=justin')

    const ok1 = await sendMail(tok, [CHIEF], [], `Uniform list request — ${r.item_name}`, html)
    const ok2 = await sendMail(tok, [JUSTIN], [], `Uniform list request — ${r.item_name}`, htmlJustin)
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
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #eee">
            <b>${esc(i.item_name)}</b>${i.is_jacket ? ' <span style="color:#996c15">(jacket)</span>' : ''}
            ${i.item_url ? `<br><a href="${esc(i.item_url)}" style="font-size:13px">${esc(i.item_url)}</a>` : ''}
          </td>
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #eee">${esc(i.size || '—')}</td>
          <td style="padding:6px 0;border-bottom:1px solid #eee">${esc(i.qty ?? 1)}</td>
        </tr>`,
      )
      .join('')
    const html = `
      <p><b>${esc(name)}</b> submitted a Galls uniform order (${items.length} item${items.length === 1 ? '' : 's'}).</p>
      <table style="border-collapse:collapse;margin:10px 0 14px;min-width:420px">
        <tr><th align="left" style="padding:0 14px 6px 0;color:#666;font-size:12px">ITEM</th>
            <th align="left" style="padding:0 14px 6px 0;color:#666;font-size:12px">SIZE</th>
            <th align="left" style="padding:0 0 6px;color:#666;font-size:12px">QTY</th></tr>
        ${rows}
      </table>
      ${order.notes ? `<p><b>Notes:</b> ${esc(order.notes)}</p>` : ''}
      <p>Allowance remaining: <b>$${money(acct.current_balance)}</b>
      (deductions post when each item is marked ordered with its final price).</p>
      <p><a href="${PORTAL}/uniforms/admin">Process it in the uniform admin panel</a></p>
      ${FOOT}`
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
        <td style="padding:6px 14px 6px 0;border-bottom:1px solid #eee">${esc(i.item_name)}</td>
        <td align="right" style="padding:6px 0;border-bottom:1px solid #eee">$${money(i.amount)}</td>
      </tr>`,
    )
    .join('')
  const html = `
    <p><b>${esc(name)}</b> submitted a uniform reimbursement request for <b>$${money(total)}</b>.</p>
    <table style="border-collapse:collapse;margin:10px 0 14px;min-width:360px">${rows}
      <tr><td style="padding:8px 14px 0 0"><b>Total</b></td><td align="right" style="padding:8px 0 0"><b>$${money(total)}</b></td></tr>
    </table>
    ${order.notes ? `<p><b>Notes:</b> ${esc(order.notes)}</p>` : ''}
    <p>The receipt photo and the approve / deny controls are in the
    <a href="${PORTAL}/uniforms/admin">uniform admin panel</a>.</p>
    ${FOOT}`
  const ok = await sendMail(tok, [ACCOUNTING], [JUSTIN], `Uniform reimbursement — ${name} — $${money(total)}`, html)
  return new Response(JSON.stringify({ mailed: Number(ok) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
})
