// supabase/functions/training-class-reminders/index.ts
//
// Class reminder emails + public cancellation (Justin, 2026-12-08).
//
// Cron (hourly at :37): three sends, each once per registrant —
//   welcome  ACLS/PALS only, right after registration (precourse_sent_at):
//            the AHA Precourse Self-Assessment is required and the
//            certificate comes to class.
//   7 days / 3 days before class (reminder_7d_sent_at /
//            reminder_3d_sent_at), 8am-8pm CT only; ACLS/PALS reminders
//            repeat the self-assessment block, HandTevy reminders say
//            the precourse videos must be done before the session.
// All from education@wallercountyems.com via Graph, with a tokenized
// cancel link.
//
// Public cancellation (NO login — registrants include non-employees):
// the Supabase gateway FORCES text/plain + a sandbox CSP on function
// responses, so this function can never serve a browser page itself.
// The page lives on the portal (public/cancel-registration.html) and
// talks JSON here:
//   GET  ?att&t                    → 302 to the portal page (old email
//                                    links keep working)
//   POST {action:'info',att,t}     → registration details (token-gated)
//   POST {action:'cancel',att,t}   → cancels (phase='cancelled'),
//                                    notifies education@
//
// Auth: cron/preview POSTs carry `x-sync-secret: $ROSTER_SYNC_SECRET`;
// the public actions are token-gated per row. verify_jwt must stay
// OFF — an MCP redeploy can silently reset it.
//
// Preview: POST {"preview":"someone@...","sessionId":"SES-..."} (with
// the secret) sends one sample reminder to that address only; add
// {"kind":"welcome"} for the registration-time email.
// Dry run:  POST {"dryRun":true} lists who would be emailed today.

// @ts-expect-error resolved by Edge Runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global
const env = Deno.env

const SENDER = 'education@wallercountyems.com'
const CONTACT = 'justin.stjohn@wallercountyems.com'
const LOGO = 'https://employee.wallercountyems.com/email-logo.png'
const CANCEL_PAGE = 'https://employee.wallercountyems.com/cancel-registration.html'
const NAVY = '#182644'
const GOLD = '#a8842c'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-sync-secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )
}

function centralDateIso(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('en-CA', {
    timeZone: 'America/Chicago',
  })
}

function fmtClassDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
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
  if (!res.ok) throw new Error(`Graph token ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return (await res.json()).access_token
}

async function sendMail(token: string, to: string, subject: string, html: string): Promise<boolean> {
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject,
          body: { contentType: 'HTML', content: html },
          toRecipients: [{ emailAddress: { address: to } }],
        },
        saveToSentItems: true,
      }),
    },
  )
  return res.status === 202
}

interface SessionRow {
  session_id: string
  title: string | null
  card_course_name: string | null
  class_date: string
  start_time: string | null
  end_time: string | null
  location: string | null
  max_seats: number | null
  status: string | null
}

function courseName(s: SessionRow): string {
  return (s.card_course_name || s.title || 'your class').replace(/\s*-\s*\d{4}-\d{2}-\d{2}\s*$/, '')
}

function timeLine(s: SessionRow): string {
  if (s.start_time && s.end_time) return `${s.start_time} – ${s.end_time}`
  return s.start_time || ''
}

/* ── Course-specific precourse requirements (Justin, 2026-12-08) ──── */

function ahaKind(s: SessionRow): 'ACLS' | 'PALS' | null {
  const n = courseName(s)
  if (/^acls/i.test(n)) return 'ACLS'
  if (/^pals/i.test(n)) return 'PALS'
  return null
}
function isHandtevy(s: SessionRow): boolean {
  return /handtevy/i.test(courseName(s))
}

const AHA_LINKS: Record<'ACLS' | 'PALS', string> = {
  ACLS: 'https://shopcpr.heart.org/acls-prework',
  PALS: 'https://shopcpr.heart.org/pals-precourse-self-assessment',
}

/** Amber "before class" box dropped into welcome + reminder emails. */
function precourseBlock(s: SessionRow): string {
  const aha = ahaKind(s)
  if (aha) {
    return `
      <div style="border:1px solid #e3cf9d;border-left:4px solid ${GOLD};background:#fbf7ec;border-radius:8px;padding:14px 18px;margin:0 0 20px;">
        <div style="font-size:13px;font-weight:800;letter-spacing:0.06em;color:#7a5c14;">BEFORE CLASS — REQUIRED</div>
        <p style="margin:8px 0 0;font-size:13.5px;color:#4a4334;line-height:1.6;">
          Complete the AHA <b>${aha} Precourse Self-Assessment</b> (score <b>70% or higher</b> —
          sign in with or create a free AHA account) and <b>bring your completion certificate
          to class</b>, printed or on your phone.
        </p>
        <p style="margin:12px 0 2px;">
          <a href="${AHA_LINKS[aha]}" style="display:inline-block;background:${NAVY};color:#ffffff;border-radius:7px;padding:9px 18px;font-size:13px;font-weight:700;text-decoration:none;">
            Open the ${aha} Precourse Self-Assessment
          </a>
        </p>
      </div>`
  }
  if (isHandtevy(s)) {
    return `
      <div style="border:1px solid #e3cf9d;border-left:4px solid ${GOLD};background:#fbf7ec;border-radius:8px;padding:14px 18px;margin:0 0 20px;">
        <div style="font-size:13px;font-weight:800;letter-spacing:0.06em;color:#7a5c14;">BEFORE CLASS — REQUIRED</div>
        <p style="margin:8px 0 0;font-size:13.5px;color:#4a4334;line-height:1.6;">
          The <b>Handtevy precourse videos must be completed before the in-person session</b>.
          Use your Handtevy Academy course invitation (check your inbox — and spam folder —
          for the email from Handtevy) and finish all assigned videos ahead of class day.
        </p>
      </div>`
  }
  return ''
}

const EMAIL_HEADER = `
    <div style="background:${NAVY};padding:16px 26px;border-bottom:3px solid ${GOLD};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td style="vertical-align:middle;padding-right:14px;">
          <img src="${LOGO}" width="52" height="52" alt="Waller County EMS" style="display:block;border:0;" />
        </td>
        <td style="vertical-align:middle;">
          <div style="color:#ffffff;font-size:15px;font-weight:700;letter-spacing:0.12em;font-family:Segoe UI,Arial,sans-serif;">WALLER COUNTY EMS</div>
          <div style="color:${GOLD};font-size:11px;font-weight:600;letter-spacing:0.18em;margin-top:2px;font-family:Segoe UI,Arial,sans-serif;">EDUCATION &amp; TRAINING</div>
        </td>
      </tr></table>
    </div>`

const EMAIL_FOOTER = `
    <div style="padding:14px 26px;background:#f7f8fa;border-top:1px solid #e1e4ea;">
      <p style="margin:0 0 4px;font-size:11px;color:#8a909c;line-height:1.5;">
        Questions? Email <a href="mailto:${CONTACT}" style="color:${NAVY};font-weight:600;">${CONTACT}</a>
      </p>
      <p style="margin:0;font-size:11px;color:#8a909c;line-height:1.5;">
        This is an automated email from an unmonitored account — please do not reply directly.<br>
        Waller County EMS · 1134 Austin St, Hempstead, TX 77445 · 979-826-6063
      </p>
    </div>`

function reminderHtml(name: string, s: SessionRow, daysOut: number, cancelUrl: string): string {
  const first = esc((name || '').split(' ')[0] || 'there')
  const when = daysOut === 1 ? 'tomorrow' : `in ${daysOut} days`
  return `
<div style="margin:0;padding:24px;background:#f2f3f6;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e1e4ea;">
${EMAIL_HEADER}
    <div style="padding:26px;">
      <p style="margin:0 0 14px;font-size:15px;color:#20242c;">Hi ${first},</p>
      <p style="margin:0 0 18px;font-size:14px;color:#3a4150;line-height:1.55;">
        This is a reminder that you are registered for the class below, happening <b>${when}</b>.
      </p>
      <div style="border:1px solid #e1e4ea;border-left:4px solid ${GOLD};border-radius:8px;padding:14px 18px;margin:0 0 20px;">
        <div style="font-size:16px;font-weight:700;color:${NAVY};">${esc(courseName(s))}</div>
        <div style="font-size:13.5px;color:#3a4150;margin-top:6px;">${esc(fmtClassDate(s.class_date))}</div>
        ${timeLine(s) ? `<div style="font-size:13.5px;color:#3a4150;margin-top:2px;">${esc(timeLine(s))}</div>` : ''}
        ${s.location ? `<div style="font-size:13.5px;color:#3a4150;margin-top:2px;">${esc(s.location)}</div>` : ''}
      </div>
      ${precourseBlock(s)}
      <p style="margin:0 0 16px;font-size:14px;color:#3a4150;line-height:1.55;">
        Please arrive a few minutes early. If you can no longer attend, cancel your
        spot so it can go to someone else:
      </p>
      <p style="margin:0 0 8px;">
        <a href="${cancelUrl}" style="display:inline-block;background:#ffffff;color:#8a2b2b;border:1.5px solid #c48a8a;border-radius:7px;padding:9px 18px;font-size:13px;font-weight:700;text-decoration:none;">
          I can't make it — cancel my registration
        </a>
      </p>
    </div>
${EMAIL_FOOTER}
  </div>
</div>`
}

/** Registration-time email (ACLS/PALS): the self-assessment is the
 *  headline, since it takes real lead time and the cert is required. */
function welcomeHtml(name: string, s: SessionRow, cancelUrl: string): string {
  const first = esc((name || '').split(' ')[0] || 'there')
  return `
<div style="margin:0;padding:24px;background:#f2f3f6;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e1e4ea;">
${EMAIL_HEADER}
    <div style="padding:26px;">
      <p style="margin:0 0 14px;font-size:15px;color:#20242c;">Hi ${first},</p>
      <p style="margin:0 0 18px;font-size:14px;color:#3a4150;line-height:1.55;">
        You're registered for the class below. <b>One thing needs to happen before
        class day</b> — please don't wait until the last minute.
      </p>
      <div style="border:1px solid #e1e4ea;border-left:4px solid ${GOLD};border-radius:8px;padding:14px 18px;margin:0 0 20px;">
        <div style="font-size:16px;font-weight:700;color:${NAVY};">${esc(courseName(s))}</div>
        <div style="font-size:13.5px;color:#3a4150;margin-top:6px;">${esc(fmtClassDate(s.class_date))}</div>
        ${timeLine(s) ? `<div style="font-size:13.5px;color:#3a4150;margin-top:2px;">${esc(timeLine(s))}</div>` : ''}
        ${s.location ? `<div style="font-size:13.5px;color:#3a4150;margin-top:2px;">${esc(s.location)}</div>` : ''}
      </div>
      ${precourseBlock(s)}
      <p style="margin:0 0 8px;font-size:12.5px;color:#8a909c;line-height:1.5;">
        Can no longer attend? <a href="${cancelUrl}" style="color:#8a2b2b;font-weight:600;">Cancel your registration</a>
        so the seat can go to someone else.
      </p>
    </div>
${EMAIL_FOOTER}
  </div>
</div>`
}

// @ts-expect-error Deno global
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })

  const supabase = createClient(env.get('SUPABASE_URL')!, env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })
  const u = new URL(req.url)

  async function lookup(att: string, t: string) {
    if (!att || !t) return null
    const { data } = await supabase
      .from('training_attendance')
      .select('id, session_id, student_name, student_email, phase, status, cancel_token')
      .eq('id', att)
      .maybeSingle()
    if (!data || String(data.cancel_token) !== t) return null
    const { data: s } = await supabase
      .from('course_sessions')
      .select('session_id, title, card_course_name, class_date, start_time, end_time, location, max_seats, status')
      .eq('session_id', data.session_id)
      .maybeSingle()
    return s ? { a: data, s: s as SessionRow } : null
  }

  /* ── GET: old email links land here — hand off to the portal page
     (the gateway would force this response to text/plain anyway). ── */
  if (req.method === 'GET') {
    const att = u.searchParams.get('att') ?? ''
    const t = u.searchParams.get('t') ?? ''
    return Response.redirect(
      `${CANCEL_PAGE}?att=${encodeURIComponent(att)}&t=${encodeURIComponent(t)}`,
      302,
    )
  }

  if (req.method !== 'POST') return jsonRes({ ok: false, error: 'method not allowed' }, 405)

  let body: {
    action?: string
    att?: string
    t?: string
    dryRun?: boolean
    preview?: string
    sessionId?: string
    kind?: string
  } = {}
  try {
    body = await req.json()
  } catch (_) { /* defaults */ }

  const secret = env.get('ROSTER_SYNC_SECRET')
  const secretOk = !!secret && req.headers.get('x-sync-secret') === secret

  /* ── Public JSON actions for the portal cancel page (token-gated) ── */
  if (!secretOk) {
    if (body.action !== 'info' && body.action !== 'cancel') {
      return jsonRes({ ok: false, error: 'unauthorized' }, 401)
    }
    const hit = await lookup(String(body.att ?? ''), String(body.t ?? ''))
    if (!hit) return jsonRes({ ok: false, error: 'not_found' }, 404)
    const { a, s } = hit
    const info = {
      ok: true,
      name: a.student_name,
      course: courseName(s),
      date: fmtClassDate(s.class_date),
      time: timeLine(s),
      location: s.location ?? '',
      phase: a.phase,
    }
    if (body.action === 'info') return jsonRes(info)
    // action === 'cancel'
    if (a.phase !== 'cancelled') {
      const { error } = await supabase
        .from('training_attendance')
        .update({ phase: 'cancelled', status: 'Cancelled' })
        .eq('id', a.id)
      if (error) return jsonRes({ ok: false, error: 'cancel failed' }, 500)
      try {
        const { count } = await supabase
          .from('training_attendance')
          .select('id', { count: 'exact', head: true })
          .eq('session_id', s.session_id)
          .eq('phase', 'registered')
        const token = await graphToken()
        await sendMail(
          token,
          SENDER,
          `Class cancellation: ${a.student_name} — ${courseName(s)} ${s.class_date}`,
          `<p style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#20242c;">
             <b>${esc(a.student_name)}</b> (${esc(a.student_email)}) cancelled their registration for
             <b>${esc(courseName(s))}</b> on ${esc(fmtClassDate(s.class_date))}.<br><br>
             Still registered: ${count ?? '?'}${s.max_seats ? ` of ${s.max_seats} seats` : ''}.
           </p>`,
        )
      } catch (e) {
        console.error('[reminders] cancel notice failed:', e)
      }
    }
    return jsonRes({ ...info, phase: 'cancelled' })
  }

  /* ── Cron / preview / dry run (secret-gated) ─────────────────────── */
  try {
    const SESSION_SELECT =
      'session_id, title, card_course_name, class_date, start_time, end_time, location, max_seats, status'
    const stages: { daysOut: 3 | 7; col: 'reminder_3d_sent_at' | 'reminder_7d_sent_at'; date: string }[] = [
      { daysOut: 7, col: 'reminder_7d_sent_at', date: centralDateIso(7) },
      { daysOut: 3, col: 'reminder_3d_sent_at', date: centralDateIso(3) },
    ]
    const cancelUrlFor = (attId: string, token: string) =>
      `${CANCEL_PAGE}?att=${attId}&t=${token}`

    /* Preview: one sample to one address, from the named session. */
    if (body.preview) {
      const { data: s } = await supabase
        .from('course_sessions')
        .select(SESSION_SELECT)
        .eq('session_id', body.sessionId ?? '')
        .maybeSingle()
      if (!s) return jsonRes({ ok: false, error: 'preview sessionId not found' }, 404)
      const sr = s as SessionRow
      const demo = cancelUrlFor('preview', 'preview')
      const html =
        body.kind === 'welcome'
          ? welcomeHtml('Sample Registrant', sr, demo)
          : reminderHtml('Sample Registrant', sr, 7, demo)
      const subject =
        body.kind === 'welcome'
          ? `[PREVIEW] Before your ${courseName(sr)} on ${fmtClassDate(sr.class_date)} — precourse required`
          : `[PREVIEW] Reminder: ${courseName(sr)} — ${fmtClassDate(sr.class_date)}`
      const token = await graphToken()
      const sent = await sendMail(token, body.preview, subject, html)
      return jsonRes({ ok: sent, preview: body.preview, kind: body.kind ?? 'reminder' })
    }

    const results: Record<string, unknown>[] = []
    let graph: string | null = null
    const send = async (to: string, subject: string, html: string) => {
      if (!graph) graph = await graphToken()
      return sendMail(graph, to, subject, html)
    }

    /* ── Welcome (ACLS/PALS): right after registration, any hour ────── */
    const { data: upcoming } = await supabase
      .from('course_sessions')
      .select(SESSION_SELECT)
      .gt('class_date', centralDateIso(0))
      .lte('class_date', centralDateIso(90))
      .in('status', ['Active', 'Scheduled'])
    for (const s of (upcoming ?? []) as SessionRow[]) {
      if (!ahaKind(s)) continue
      const { data: regs } = await supabase
        .from('training_attendance')
        .select('id, student_name, student_email, cancel_token')
        .eq('session_id', s.session_id)
        .eq('phase', 'registered')
        .is('precourse_sent_at', null)
    for (const r of (regs ?? []) as Record<string, string>[]) {
        const email = String(r.student_email || '').trim()
        if (!email.includes('@')) continue
        if (body.dryRun) {
          results.push({ stage: 'welcome', session: s.session_id, name: r.student_name, email, wouldSend: true })
          continue
        }
        const ok = await send(
          email,
          `Before your ${courseName(s)} on ${fmtClassDate(s.class_date)} — precourse required`,
          welcomeHtml(r.student_name, s, cancelUrlFor(r.id, r.cancel_token)),
        )
        if (ok) {
          await supabase.from('training_attendance').update({ precourse_sent_at: new Date().toISOString() }).eq('id', r.id)
        }
        results.push({ stage: 'welcome', session: s.session_id, name: r.student_name, email, sent: ok })
      }
    }

    /* ── 7-day / 3-day reminders: hourly cron, but send 8am-8pm CT ──── */
    const hourCT = Number(
      new Date().toLocaleString('en-US', { timeZone: 'America/Chicago', hour: '2-digit', hour12: false }),
    )
    const inWindow = hourCT >= 8 && hourCT < 20
    if (inWindow || body.dryRun) {
      for (const st of stages) {
        const { data: sess } = await supabase
          .from('course_sessions')
          .select(SESSION_SELECT)
          .eq('class_date', st.date)
          .in('status', ['Active', 'Scheduled'])
        for (const s of (sess ?? []) as SessionRow[]) {
          const { data: regs } = await supabase
            .from('training_attendance')
            .select(`id, student_name, student_email, cancel_token, phase, ${st.col}`)
            .eq('session_id', s.session_id)
            .eq('phase', 'registered')
            .is(st.col, null)
          for (const r of (regs ?? []) as Record<string, string>[]) {
            const email = String(r.student_email || '').trim()
            if (!email.includes('@')) continue
            if (body.dryRun) {
              results.push({ stage: `${st.daysOut}d`, session: s.session_id, name: r.student_name, email, wouldSend: true })
              continue
            }
            const ok = await send(
              email,
              `Reminder: ${courseName(s)} — ${fmtClassDate(s.class_date)}`,
              reminderHtml(r.student_name, s, st.daysOut, cancelUrlFor(r.id, r.cancel_token)),
            )
            if (ok) {
              await supabase.from('training_attendance').update({ [st.col]: new Date().toISOString() }).eq('id', r.id)
            }
            results.push({ stage: `${st.daysOut}d`, session: s.session_id, name: r.student_name, email, sent: ok })
          }
        }
      }
    }
    return jsonRes({ ok: true, dryRun: !!body.dryRun, inWindow, results })
  } catch (err) {
    return jsonRes({ ok: false, error: (err as Error).message }, 500)
  }
})
