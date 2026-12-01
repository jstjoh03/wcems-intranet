// ce-cert-deliver — after Award CE Credits generates a certificate, this
// files a copy into the employee's digital clinical file and emails the
// PDF to them from clinical@wallercountyems.com (Justin, 2026-12-01).
//
// Runs server-side because instructors are NOT clinical editors: the
// clinical-docs bucket and clinical_documents RLS only admit pipeline
// editors, so the service role does the filing here after the caller
// is authorized.
//
// POST (browser, user JWT in Authorization — deploy with verify_jwt ON)
//   { studentEmail, studentName, sessionTitle, certNumber, ceHours,
//     pdfBase64 }
//
// Authorization: the caller's app_users row must be active AND one of
// admin / active training instructor (allowlist, by email) / pipeline
// editor. The recipient must resolve to an ACTIVE app_users email —
// this is a certificate delivery, never an open relay.
//
// Both legs are reported independently; a failure in one never blocks
// the other, and the award itself was already recorded by the caller.

// @ts-expect-error esm.sh URL resolved at runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global
const env = Deno.env

const SENDER = 'clinical@wallercountyems.com'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(status: number, body: Record<string, unknown>): Response {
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
  if (!res.ok) throw new Error(`Graph token ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return (await res.json()).access_token
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// @ts-expect-error Deno global
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (req.method !== 'POST') return json(405, { ok: false, error: 'method not allowed' })

  let p: {
    studentEmail?: string
    studentName?: string
    sessionTitle?: string
    certNumber?: string
    ceHours?: string
    pdfBase64?: string
  }
  try {
    p = await req.json()
  } catch {
    return json(400, { ok: false, error: 'invalid JSON' })
  }
  const studentEmail = (p.studentEmail ?? '').trim().toLowerCase()
  const studentName = (p.studentName ?? '').trim()
  const sessionTitle = (p.sessionTitle ?? '').trim()
  const certNumber = (p.certNumber ?? '').trim()
  if (!studentEmail || !certNumber || !p.pdfBase64) {
    return json(400, { ok: false, error: 'studentEmail, certNumber and pdfBase64 are required' })
  }

  const supabase = createClient(env.get('SUPABASE_URL')!, env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })

  /* ── Authorize the caller ─────────────────────────────────────────── */
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: authData } = await supabase.auth.getUser(jwt)
  if (!authData?.user) return json(401, { ok: false, error: 'unauthorized' })
  const { data: caller } = await supabase
    .from('app_users')
    .select('id, email, role, active')
    .eq('auth_user_id', authData.user.id)
    .maybeSingle()
  if (!caller?.active) return json(403, { ok: false, error: 'forbidden' })
  let authorized = caller.role === 'admin'
  if (!authorized && caller.email) {
    const { data: inst } = await supabase
      .from('training_instructors')
      .select('id, active')
      .ilike('email', caller.email)
      .maybeSingle()
    authorized = !!inst && (inst as { active: boolean }).active
  }
  if (!authorized) {
    const { data: ed } = await supabase
      .from('pipeline_editors')
      .select('user_id')
      .eq('user_id', caller.id)
      .maybeSingle()
    authorized = !!ed
  }
  if (!authorized) return json(403, { ok: false, error: 'forbidden' })

  /* ── Resolve the recipient (must be a portal account) ─────────────── */
  const { data: student } = await supabase
    .from('app_users')
    .select('id, email, full_name, active')
    .ilike('email', studentEmail)
    .maybeSingle()
  if (!student?.active) {
    return json(200, {
      ok: true,
      filed: false,
      emailed: false,
      warnings: [`no active portal account for ${studentEmail} — certificate not filed or emailed`],
    })
  }

  const warnings: string[] = []
  const pdfBytes = b64ToBytes(p.pdfBase64)
  const niceTitle = (sessionTitle || 'CE Lecture').replace(/[^\w.,'()&| \-]/g, ' ').trim()
  const fileName = `CE Certificate - ${niceTitle}.pdf`

  /* ── Leg 1: file into the clinical document cabinet ───────────────── */
  let filed = false
  try {
    const path = `${student.id}/${Date.now()}_CE_${certNumber.replace(/[^\w\-]/g, '')}.pdf`
    const { error: upErr } = await supabase.storage
      .from('clinical-docs')
      .upload(path, pdfBytes, { contentType: 'application/pdf', upsert: false })
    if (upErr) throw new Error(upErr.message)
    const { error: insErr } = await supabase.from('clinical_documents').insert({
      user_id: student.id,
      folder: 'ce_certs',
      name: fileName,
      storage_path: path,
      content_type: 'application/pdf',
      size_bytes: pdfBytes.length,
      employee_visible: true,
      note: `Issued via Award CE Credits · Certificate # ${certNumber}`,
      uploaded_by: caller.id,
    })
    if (insErr) {
      await supabase.storage.from('clinical-docs').remove([path])
      throw new Error(insErr.message)
    }
    filed = true
  } catch (e) {
    warnings.push(`clinical file: ${(e as Error).message}`)
  }

  /* ── Leg 2: email the PDF from clinical@ ──────────────────────────── */
  let emailed = false
  try {
    const tok = await graphToken()
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject: `Your CE certificate — ${niceTitle}`,
          body: {
            contentType: 'HTML',
            content: `<p>${studentName || student.full_name},</p>
<p>Your continuing education certificate for <b>${niceTitle}</b>${p.ceHours ? ` (${p.ceHours} contact hours)` : ''} is attached. A copy has also been filed to your clinical file in the employee portal.</p>
<p>Certificate #: ${certNumber}</p>
<p>— Waller County EMS · Training and Education</p>`,
          },
          toRecipients: [{ emailAddress: { address: student.email } }],
          attachments: [
            {
              '@odata.type': '#microsoft.graph.fileAttachment',
              name: fileName,
              contentType: 'application/pdf',
              contentBytes: p.pdfBase64,
            },
          ],
        },
        saveToSentItems: true,
      }),
    })
    if (!res.ok) throw new Error(`sendMail ${res.status}: ${(await res.text()).slice(0, 200)}`)
    emailed = true
  } catch (e) {
    warnings.push(`email: ${(e as Error).message}`)
  }

  return json(200, { ok: true, filed, emailed, warnings })
})
