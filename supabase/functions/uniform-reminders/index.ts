// uniform-reminders — daily cron (Justin, 2026-12-10). Secret-gated
// (x-sync-secret: $ROSTER_SYNC_SECRET); verify_jwt must stay OFF —
// called by pg_cron over pg_net. POST {"dryRun":true} lists without sending.
//
// Three sweeps:
//   1. Reimbursements sitting in 'pending': after 2 business days, nudge
//      accounting@ (cc Justin), repeating every 2 business days until the
//      status moves (accounting_nudge_at / accounting_nudge_count).
//   2. Picked-up orders unconfirmed after 3 days: one reminder to the
//      employee and the supervisor who took the items (delivery_reminder_at).
//   3. Still unconfirmed after 7 days: nudge Laurel (cc Justin) to chase
//      it down and archive — repeats weekly (delivery_admin_nudge_at).

// @ts-expect-error esm.sh URL resolved at runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global
const env = Deno.env

const SENDER = 'noreply@wallercountyems.com'
const SENDER_FALLBACK = 'office@wallercountyems.com'
const PORTAL = 'https://employee.wallercountyems.com'
const JUSTIN = 'justin.stjohn@wallercountyems.com'
const LAUREL = 'laurel.vandagriff@wallercountyems.com'
const ACCOUNTING = 'accounting@wallercountyems.com'
const NAVY = '#182644'
const GOLD = '#c9a648'
const MUTED = '#8a8f99'

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
const money = (n: unknown) =>
  Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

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
const goldBtn = (label: string, url: string) =>
  `<a href="${url}" style="display:inline-block;background:${GOLD};color:${NAVY};text-decoration:none;font-weight:700;font-size:13px;letter-spacing:0.12em;padding:14px 28px;border-radius:6px;margin:0 10px 8px 0;">${label}</a>`

async function graphToken(): Promise<string | null> {
  const body = new URLSearchParams({
    client_id: env.get('LIFECYCLE_CLIENT_ID')!,
    client_secret: env.get('LIFECYCLE_CLIENT_SECRET')!,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  })
  const res = await fetch(`https://login.microsoftonline.com/${env.get('GRAPH_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST', body,
  })
  if (!res.ok) return null
  return (await res.json()).access_token as string
}

async function sendMail(tok: string, to: string[], cc: string[], subject: string, html: string, from = SENDER): Promise<boolean> {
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
  if (!res.ok && from === SENDER && res.status === 404) return sendMail(tok, to, cc, subject, html, SENDER_FALLBACK)
  return res.ok
}

/** Whole business days (Mon-Fri) elapsed since the timestamp, America/Chicago. */
function businessDaysSince(iso: string): number {
  const dayStr = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
  const dow = (d: Date) => new Date(`${dayStr(d)}T12:00:00`).getDay()
  let count = 0
  const cur = new Date(iso)
  const now = new Date()
  while (dayStr(cur) < dayStr(now)) {
    cur.setDate(cur.getDate() + 1)
    const w = dow(cur)
    if (w !== 0 && w !== 6) count++
  }
  return count
}
const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)

// @ts-expect-error Deno.serve
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('nope', { status: 405 })
  if (req.headers.get('x-sync-secret') !== env.get('ROSTER_SYNC_SECRET')) {
    return new Response('forbidden', { status: 403 })
  }
  let dryRun = false
  try { dryRun = !!(await req.json())?.dryRun } catch { /* defaults */ }

  const sb = createClient(env.get('SUPABASE_URL')!, env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const results: Record<string, unknown>[] = []
  let tok: string | null = null
  const send = async (to: string[], cc: string[], subject: string, html: string) => {
    if (!tok) tok = await graphToken()
    if (!tok) return false
    return sendMail(tok, to, cc, subject, html)
  }

  /* ── 1. Reimbursements pending > 2 business days ─────────────────── */
  const { data: reimbs } = await sb
    .from('uniform_orders')
    .select('id, status, created_at, status_changed_at, accounting_nudge_at, accounting_nudge_count, account:uniform_accounts(name)')
    .eq('type', 'reimbursement')
    .eq('status', 'pending')
  for (const o of reimbs ?? []) {
    const anchor = o.status_changed_at ?? o.created_at
    if (businessDaysSince(anchor) < 2) continue
    if (o.accounting_nudge_at && businessDaysSince(o.accounting_nudge_at) < 2) continue
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nm = (o as any).account?.name ?? 'an employee'
    if (dryRun) { results.push({ sweep: 'accounting', order: o.id, name: nm, wouldSend: true }); continue }
    const { data: its } = await sb.from('uniform_order_items').select('amount').eq('order_id', o.id)
    const total = (its ?? []).reduce((s, i) => s + Number(i.amount ?? 0), 0)
    const ok = await send(
      [ACCOUNTING], [JUSTIN],
      `Reminder: uniform reimbursement for ${nm} is still pending ($${money(total)})`,
      shell('Reimbursement Still Pending', `${kicker('NEEDS A STATUS UPDATE')}
        <p style="margin:0 0 14px;">The uniform reimbursement for <b>${esc(nm)}</b> ($${money(total)}) has been
        sitting in <b>pending</b> since ${new Date(anchor).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })} —
        please review it and move the status so the employee isn't left waiting.</p>
        <p style="margin:0 0 16px;color:${MUTED};font-size:12.5px;">This reminder repeats every two business days until the status changes.</p>
        ${goldBtn('REVIEW IN ADMIN PORTAL', `${PORTAL}/uniforms/admin`)}`),
    )
    if (ok) {
      await sb.from('uniform_orders')
        .update({ accounting_nudge_at: new Date().toISOString(), accounting_nudge_count: Number(o.accounting_nudge_count ?? 0) + 1 })
        .eq('id', o.id)
    }
    results.push({ sweep: 'accounting', order: o.id, name: nm, sent: ok })
  }

  /* ── 2+3. Picked-up orders not yet confirmed ─────────────────────── */
  const { data: outs } = await sb
    .from('uniform_orders')
    .select('id, picked_up_by, picked_up_at, picked_up_supervisor_user_id, delivery_reminder_at, delivery_admin_nudge_at, account:uniform_accounts(name, email)')
    .not('picked_up_at', 'is', null)
    .is('delivery_confirmed_at', null)
  for (const o of outs ?? []) {
    const age = daysSince(o.picked_up_at)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const acct = (o as any).account ?? {}
    if (age >= 3 && !o.delivery_reminder_at) {
      if (dryRun) { results.push({ sweep: 'delivery-3d', order: o.id, name: acct.name, wouldSend: true }); continue }
      let supEmail: string | null = null
      if (o.picked_up_supervisor_user_id) {
        const { data: sup } = await sb.from('app_users').select('email').eq('id', o.picked_up_supervisor_user_id).maybeSingle()
        supEmail = sup?.email ?? null
      }
      const body = (whoLine: string) => shell('Uniform Delivery Not Confirmed Yet', `${kicker('DELIVERY CHECK')}
        <p style="margin:0 0 14px;">${whoLine}</p>
        <p style="margin:0 0 16px;">If the items have been handed off, confirm below so the order can close. If they haven't, this is the nudge to make it happen.</p>
        ${goldBtn('CONFIRM THE DELIVERY', `${PORTAL}/uniforms`)}`)
      let sent = 0
      if (acct.email && await send([acct.email], [],
        'Did you get your uniform items?',
        body(`<b>${esc(o.picked_up_by ?? 'A supervisor')}</b> picked up your uniform items ${age} days ago. Have they made it to you?`))) sent++
      if (supEmail && await send([supEmail], [],
        `Uniform delivery for ${acct.name ?? 'an employee'} — still unconfirmed`,
        body(`You picked up uniform items for <b>${esc(acct.name ?? 'an employee')}</b> ${age} days ago, and the delivery hasn't been confirmed yet.`))) sent++
      await sb.from('uniform_orders').update({ delivery_reminder_at: new Date().toISOString() }).eq('id', o.id)
      results.push({ sweep: 'delivery-3d', order: o.id, name: acct.name, sent })
    }
    if (age >= 7 && (!o.delivery_admin_nudge_at || daysSince(o.delivery_admin_nudge_at) >= 7)) {
      if (dryRun) { results.push({ sweep: 'delivery-7d', order: o.id, name: acct.name, wouldSend: true }); continue }
      const ok = await send(
        [LAUREL], [JUSTIN],
        `Follow up: uniform delivery for ${acct.name ?? 'an employee'} unconfirmed for ${age} days`,
        shell('Delivery Needs A Follow-Up', `${kicker('ACCOUNTABILITY CHECK')}
          <p style="margin:0 0 14px;"><b>${esc(o.picked_up_by ?? 'A supervisor')}</b> took uniform items for
          <b>${esc(acct.name ?? 'an employee')}</b> from admin <b>${age} days ago</b>, and neither the employee nor the
          supervisor has confirmed the delivery.</p>
          <p style="margin:0 0 16px;">Please track the items down, then confirm and archive the order in the admin portal.</p>
          ${goldBtn('OPEN THE ADMIN PORTAL', `${PORTAL}/uniforms/admin`)}`),
      )
      if (ok) await sb.from('uniform_orders').update({ delivery_admin_nudge_at: new Date().toISOString() }).eq('id', o.id)
      results.push({ sweep: 'delivery-7d', order: o.id, name: acct.name, sent: ok })
    }
  }

  return new Response(JSON.stringify({ ok: true, dryRun, results }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
})
