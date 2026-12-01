// supabase/functions/m365-lifecycle/index.ts
//
// Stage 3 of the edit-once chain: turns WCEMS Roster List state into real
// Microsoft 365 account actions, using the DEDICATED "WCEMS Lifecycle
// Automation" app registration (User.ReadWrite.All, Group.ReadWrite.All,
// Organization.Read.All, Mail.Send) — the intranet app's credentials are
// used only to read/write the List itself.
//
//   CREATE  — List row with ProvisionM365 = Yes, Status ≠ Separated, and
//             no 'created' marker in M365State → create the Entra account
//             (first.last@wallercountyems.com), random temp password with
//             forceChangePasswordNextSignIn, assign Business Basic + F3,
//             add to Field Staff / Stations / Supplies, build the WELCOME
//             KIT (per-hire folder under "New Hires" in the Admin Staff
//             library: print-ready welcome PDF + personalized onboarding
//             checklist copied from the template), then email the receipt
//             (temp password + welcome PDF attached) to the recipients.
//   SEPARATE — List row with Status = Separated and no 'disabled' marker
//             → disable account, revoke sessions, strip all licenses,
//             email receipt with a signed one-click UNDO link.
//   UNDO    — GET ?action=undo&token=…  re-enables the account, restores
//             standard licenses, sets Status back to Active.
//
// Guard: if more than MAX_SEPARATIONS_PER_RUN separations are pending in
// a single run, process NONE and email an alert instead (protects against
// a corrupted HR sheet cascading through excel-to-list).
//
// Modes: header `x-sync-secret` required for POST. POST {} dry-run;
// POST {"apply":true} executes; {"kit":"Last, First"} rebuilds a welcome
// kit; {"relicense":["Last, First",…]} tops up missing standard licenses;
// {"contacts":true} surveys the GAL contact tab for every active account
// (+ "apply":true fills the gaps — job title, department, office
// phone/fax/address/city/state; city+state drive the all-company dynamic
// group); {"assignments":true} (+ "apply") syncs job titles to clinical
// development (operating credential) and the Office field to the roster's
// station/shift — run daily by cron. Undo links are self-authenticating.

// @ts-expect-error npm specifier resolved by the edge runtime
import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1'
// @ts-expect-error npm specifier resolved by the edge runtime
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1'

// @ts-expect-error Deno global
const env = Deno.env

const SP_HOST = 'wcvems.sharepoint.com'
const SP_SITE_PATH = '/sites/AdminStaff'
const LIST_NAME = 'WCEMS Roster'
const WORK_DOMAIN = 'wallercountyems.com'
const SENDER = 'office@wallercountyems.com'
const RECIPIENTS = [
  'justin.stjohn@wallercountyems.com',
  'rhonda.becvar@wallercountyems.com',
  'tori.bell@wallercountyems.com',
]
const LICENSE_SKUS = ['O365_BUSINESS_ESSENTIALS', 'SPE_F1'] // Business Basic + Microsoft 365 F3
const GROUPS = ['Field Staff', 'Stations', 'Supplies']
const MAX_SEPARATIONS_PER_RUN = 3
// Welcome kit: per-hire folder in the Admin Staff site's Documents library
const NEW_HIRES_FOLDER = 'New Hires'
const TEMPLATE_FILE = 'Onboarding Checklist Template.xlsx'

/* GAL contact tab. City + State feed the all-company dynamic group, so
   every employee account must carry them — stamped at create, backfilled
   by contacts mode, CLEARED at separation (drops them off the list).
   Mobile is never written: personal numbers stay out of the GAL. */
const ORG_CONTACT = {
  businessPhones: ['979-826-6063'],
  faxNumber: '979-270-7170',
  streetAddress: '1134 Austin St',
  city: 'Hempstead',
  state: 'TX',
  postalCode: '77445',
  country: 'United States',
}
// List CertLevel → GAL job title; unknown certs leave jobTitle alone so
// custom titles (CDO, Community Paramedic…) survive. BLS titles are
// static "Attendant | …"; medics carry their operating credential as the
// suffix — new hires start as P1C and the assignments sync advances the
// suffix as clinical development promotes them.
const CERT_TITLES: Record<string, string> = {
  'EMT-B': 'EMT', 'ADV EMT': 'Adv EMT', 'EMT-P': 'Paramedic', 'LP': 'Licensed Paramedic',
}
const MEDIC_CERTS = new Set(['EMT-P', 'LP'])
function titleFor(cert?: string | null): string | null {
  const key = String(cert ?? '').trim().toUpperCase()
  const t = CERT_TITLES[key]
  if (!t) return null
  // every hire starts in field training: medics as P1 candidates, BLS in FTR
  return MEDIC_CERTS.has(key) ? `${t} | P1C` : `FTR | ${t}`
}
/* Titles the automation is allowed to REPLACE: only the rank-and-file
   vocabulary it manages (Justin's own GAL conventions, surveyed
   2026-10-23). Anything else ("Field Supervisor | …", "Assistant Chief
   | …", "Clinical Development Officer | …") is hand-made and
   permanently off-limits. */
const MANAGED_TITLE = /^(Attendant \| (EMT|EMT-B|Adv EMT|Advanced EMT|Paramedic|Licensed Paramedic)|FTR \| (EMT|EMT-B|Adv EMT|Advanced EMT|Paramedic|Licensed Paramedic)|FTO \| (EMT|EMT-B|Adv EMT|Advanced EMT|Paramedic|Licensed Paramedic)|(Paramedic|Licensed Paramedic) \| (NEOP|FTR|P1C|P1|P2|P3|FTO))$/
const MANAGED_OFFICE = /^[ABC] Shift \| .+$/
/** Title for a medic from their pipeline row. FTOs read "FTO | «cert»";
 *  everyone else carries their operating credential: working NEOP/FTR/P1
 *  → still a P1 candidate; working P2 → credentialed P1; working P3 /
 *  cleared P2/FinalRelease → P2. */
function medicTitle(certTitle: string, p: { working_phase: string | null; cleared_phase: string | null; is_fto: boolean | null; pending: boolean | null } | undefined): string {
  if (p?.is_fto) return `FTO | ${certTitle}`
  let suffix = 'P1C'
  const w = p?.working_phase
  const c = p?.cleared_phase
  if (w === 'P2') suffix = 'P1'
  else if (w === 'P3') suffix = 'P2'
  else if (w === 'NEOP' || w === 'FTR' || w === 'P1') suffix = 'P1C'
  else if (c === 'FinalRelease' || c === 'P2') suffix = 'P2'
  else if (c === 'P1') suffix = 'P1'
  return `${certTitle} | ${suffix}`
}
/** Title for BLS (EMT / Adv EMT): FTOs read "FTO | «cert»"; otherwise
 *  "FTR | «cert»" until Final Release, then "Attendant | «cert»". */
function blsTitle(certTitle: string, p: { cleared_phase: string | null; is_fto: boolean | null } | undefined): string {
  if (p?.is_fto) return `FTO | ${certTitle}`
  return p?.cleared_phase === 'FinalRelease' ? `Attendant | ${certTitle}` : `FTR | ${certTitle}`
}
// "Medic 221" → "M221"; stations like S201/S202/EMS Admin pass through
function shortStation(station: string): string {
  return station.replace(/^Medic\s+/i, 'M')
}
// Supabase PostgREST reader (service role; env vars are auto-injected)
async function sb(path: string): Promise<any[]> {
  const res = await fetch(`${env.get('SUPABASE_URL')}/rest/v1/${path}`, {
    headers: { apikey: env.get('SUPABASE_SERVICE_ROLE_KEY')!, Authorization: `Bearer ${env.get('SUPABASE_SERVICE_ROLE_KEY')!}` },
  })
  if (!res.ok) throw new Error(`supabase ${res.status} ${path.split('?')[0]}: ${(await res.text()).slice(0, 200)}`)
  return await res.json()
}
function deptFor(category?: string | null): string | null {
  // HR's Category vocabulary: FT, PT, Vol, Admin, BOD, S1, S2, Doc —
  // only field-staff categories get a stamped department; the rest keep
  // whatever Justin writes by hand.
  const c = String(category ?? '').trim().toLowerCase().replace('-', ' ')
  if (c === 'ft' || c === 'full time') return 'Field Staff | Full Time'
  if (c === 'pt' || c === 'part time') return 'Field Staff | Part Time'
  if (c === 'vol' || c === 'volunteer') return 'Field Staff | Volunteer'
  return null
}

async function token(clientId: string, secret: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId, client_secret: secret,
    scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials',
  })
  const res = await fetch(`https://login.microsoftonline.com/${env.get('GRAPH_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
  })
  if (!res.ok) throw new Error(`token ${res.status}: ${(await res.text()).slice(0, 250)}`)
  return (await res.json()).access_token
}
const siteToken = () => token(env.get('GRAPH_CLIENT_ID')!, env.get('GRAPH_CLIENT_SECRET')!)
const lifeToken = () => token(env.get('LIFECYCLE_CLIENT_ID')!, env.get('LIFECYCLE_CLIENT_SECRET')!)

async function g(tok: string, method: string, url: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', ...(extraHeaders ?? {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 404) return { __notFound: true }
  if (!res.ok) throw new Error(`Graph ${res.status} ${method} ${url.split('?')[0].slice(-70)}: ${(await res.text()).slice(0, 250)}`)
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

function norm(name: string): string {
  let s = String(name).normalize('NFKD').replace(/[̀-ͯ]/g, '')
  if (s.includes(',')) {
    const last = s.split(',')[0], first = s.split(',')[1]
    s = `${(first ?? '').trim()} ${last.trim()}`
  }
  return s.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
}
function workEmail(n: string): string {
  const t = n.split(' ')
  return `${t[0]}.${t.slice(1).join('')}@${WORK_DOMAIN}`
}
function displayFromTitle(title: string): { display: string; given: string; surname: string } {
  if (title.includes(',')) {
    const last = title.split(',')[0].trim(), first = title.split(',')[1].trim()
    return { display: `${first} ${last}`, given: first, surname: last }
  }
  const t = title.trim().split(/\s+/)
  return { display: title.trim(), given: t[0], surname: t.slice(1).join(' ') }
}

function tempPassword(): string {
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ', lower = 'abcdefghjkmnpqrstuvwxyz', digits = '23456789'
  const all = upper + lower + digits
  const buf = new Uint32Array(12)
  crypto.getRandomValues(buf)
  let p = 'Wc' + upper[buf[0] % upper.length]
  for (let i = 1; i < 10; i++) p += all[buf[i] % all.length]
  return p + digits[buf[11] % digits.length] + '!'
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.get('ROSTER_SYNC_SECRET')!),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
async function makeUndoToken(upn: string, itemId: string): Promise<string> {
  const payload = btoa(JSON.stringify({ u: upn, i: itemId, exp: Date.now() + 7 * 86400_000 }))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${payload}.${await hmac(payload)}`
}
async function readUndoToken(tok: string): Promise<{ u: string; i: string } | null> {
  const [payload, sig] = tok.split('.')
  if (!payload || !sig) return null
  if ((await hmac(payload)) !== sig) return null
  const data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
  if (data.exp < Date.now()) return null
  return data
}

async function sendMail(life: string, subject: string, html: string,
  opts?: { attachments?: Array<{ name: string; bytes: Uint8Array }>; to?: string[] }) {
  await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
    message: {
      subject,
      body: { contentType: 'HTML', content: html },
      toRecipients: (opts?.to ?? RECIPIENTS).map((a) => ({ emailAddress: { address: a } })),
      ...(opts?.attachments?.length
        ? {
            attachments: opts.attachments.map((a) => ({
              '@odata.type': '#microsoft.graph.fileAttachment',
              name: a.name,
              contentType: a.name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream',
              contentBytes: b64(a.bytes),
            })),
          }
        : {}),
    },
    saveToSentItems: false,
  })
}

// ── Welcome kit: per-hire folder + welcome PDF + checklist copy ──────

function b64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

// Graph drive helpers (binary bodies — g() only speaks JSON)
const drivePath = (siteId: string, path: string) =>
  `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/root:/${path.split('/').map(encodeURIComponent).join('/')}`
async function gBytes(tok: string, url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${tok}` } })
  if (!res.ok) throw new Error(`Graph ${res.status} GET ${url.split('?')[0].slice(-70)}`)
  return new Uint8Array(await res.arrayBuffer())
}
async function putBytes(tok: string, url: string, bytes: Uint8Array, contentType: string): Promise<any> {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': contentType },
    body: bytes,
  })
  if (!res.ok) throw new Error(`Graph ${res.status} PUT ${url.split('?')[0].slice(-70)}: ${(await res.text()).slice(0, 200)}`)
  return await res.json()
}

// Instrument Serif for the display type; falls back to Times if the font
// CDN is unreachable (the sheet still renders, just less on-brand).
let cachedSerif: Uint8Array | null | undefined
async function fetchSerifFont(): Promise<Uint8Array | null> {
  if (cachedSerif !== undefined) return cachedSerif
  try {
    const css = await (await fetch('https://fonts.googleapis.com/css2?family=Instrument+Serif')).text()
    const m = css.match(/url\((https:[^)]+\.ttf)\)/)
    if (m) {
      const r = await fetch(m[1])
      if (r.ok) { cachedSerif = new Uint8Array(await r.arrayBuffer()); return cachedSerif }
    }
  } catch (_) { /* fall through */ }
  cachedSerif = null
  return null
}

// WCEMS patch, served by the deployed intranet; welcome sheet renders
// without it if the fetch fails.
let cachedLogo: Uint8Array | null | undefined
async function fetchLogo(): Promise<Uint8Array | null> {
  if (cachedLogo !== undefined) return cachedLogo
  try {
    const r = await fetch('https://employee.wallercountyems.com/wcems-patch.png')
    cachedLogo = r.ok ? new Uint8Array(await r.arrayBuffer()) : null
  } catch (_) { cachedLogo = null }
  return cachedLogo
}

function wrapText(text: string, font: any, size: number, max: number): string[] {
  const words = text.split(' ')
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w
    if (font.widthOfTextAtSize(t, size) > max && cur) { lines.push(cur); cur = w } else cur = t
  }
  if (cur) lines.push(cur)
  return lines
}
function drawTracked(page: any, text: string, x: number, y: number, font: any, size: number, color: any, tracking: number) {
  let cx = x
  for (const ch of text) {
    page.drawText(ch, { x: cx, y, size, font, color })
    cx += font.widthOfTextAtSize(ch, size) + tracking
  }
}

async function buildWelcomePdf(given: string, upn: string, pwd: string): Promise<Uint8Array> {
  const NAVY = rgb(0.106, 0.165, 0.290), GOLD = rgb(0.784, 0.643, 0.302), GOLDBRIGHT = rgb(0.910, 0.796, 0.447)
  const CREAM = rgb(0.980, 0.969, 0.941), INK = NAVY, MUTE = rgb(0.42, 0.44, 0.48), WHITE = rgb(1, 1, 1)
  const HAZE = rgb(0.82, 0.85, 0.91), CARDBORDER = rgb(0.87, 0.83, 0.72)

  const doc = await PDFDocument.create()
  let serif: any
  const serifBytes = await fetchSerifFont()
  if (serifBytes) { doc.registerFontkit(fontkit); serif = await doc.embedFont(serifBytes) }
  else serif = await doc.embedFont(StandardFonts.TimesRomanBold)
  const sans = await doc.embedFont(StandardFonts.Helvetica)
  const sansBold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([612, 792])

  page.drawRectangle({ x: 0, y: 0, width: 612, height: 792, color: CREAM })

  // header band
  page.drawRectangle({ x: 0, y: 612, width: 612, height: 180, color: NAVY })
  page.drawRectangle({ x: 0, y: 609.5, width: 612, height: 2.5, color: GOLD })
  drawTracked(page, 'WALLER COUNTY EMS  •  NEW EMPLOYEE', 48, 752, sansBold, 8.5, GOLDBRIGHT, 1.7)
  page.drawText(`Welcome, ${given}!`, { x: 46, y: 700, size: 40, font: serif, color: WHITE })
  page.drawText('Empowering health and safety through prompt, compassionate', { x: 48, y: 668, size: 10.5, font: sans, color: HAZE })
  page.drawText('prehospital care in our community.', { x: 48, y: 654, size: 10.5, font: sans, color: HAZE })
  const logoBytes = await fetchLogo()
  if (logoBytes) {
    const logo = await doc.embedPng(logoBytes)
    const lh = 118, lw = (logo.width / logo.height) * lh
    page.drawImage(logo, { x: 612 - 48 - lw, y: 612 + (180 - lh) / 2, width: lw, height: lh })
  }

  // credentials card
  page.drawRectangle({ x: 48, y: 492, width: 516, height: 96, color: WHITE, borderColor: CARDBORDER, borderWidth: 1 })
  page.drawRectangle({ x: 48, y: 492, width: 3, height: 96, color: GOLD })
  drawTracked(page, 'YOUR LOGIN CREDENTIALS', 68, 566, sansBold, 8, GOLD, 1.5)
  page.drawText('Email', { x: 68, y: 546, size: 8.5, font: sans, color: MUTE })
  page.drawText(upn, { x: 68, y: 532, size: 12.5, font: sansBold, color: INK })
  page.drawText('Temporary password', { x: 340, y: 546, size: 8.5, font: sans, color: MUTE })
  page.drawText(pwd, { x: 340, y: 532, size: 12.5, font: sansBold, color: INK })
  page.drawText('You will be prompted to create a new password the first time you sign in.', { x: 68, y: 506, size: 9, font: sans, color: MUTE })

  // left column: getting started
  page.drawText('Getting Started', { x: 48, y: 448, size: 19, font: serif, color: INK })
  page.drawRectangle({ x: 48, y: 440, width: 44, height: 2, color: GOLD })
  const steps = [
    'Go to www.office.com and select Sign in.',
    'Enter your work email and temporary password.',
    'Create a new password and complete Microsoft Authenticator setup.',
    'Once signed in, click Apps in the left sidebar.',
    'Launch Outlook for email and Teams for messaging and meetings.',
  ]
  let sy = 408
  steps.forEach((s, i) => {
    page.drawCircle({ x: 58, y: sy + 3, size: 9, color: GOLD })
    const n = String(i + 1)
    page.drawText(n, { x: 58 - sansBold.widthOfTextAtSize(n, 10) / 2, y: sy - 0.5, size: 10, font: sansBold, color: WHITE })
    const lines = wrapText(s, sans, 10.5, 232)
    lines.forEach((ln, j) => page.drawText(ln, { x: 76, y: sy - j * 13.5, size: 10.5, font: sans, color: INK }))
    sy -= Math.max(lines.length * 13.5, 14) + 17
  })

  // right column: on your phone
  page.drawRectangle({ x: 348, y: 288, width: 216, height: 172, color: NAVY })
  page.drawRectangle({ x: 348, y: 458, width: 216, height: 2, color: GOLD })
  drawTracked(page, 'ON YOUR PHONE', 366, 434, sansBold, 8, GOLDBRIGHT, 1.5)
  const phone = [
    'Download the Outlook and Teams apps from the App Store or Google Play.',
    'Sign in using your work email and your new password.',
    'For Outlook, choose "Sign in with work account" if prompted.',
  ]
  let py = 412
  for (const p of phone) {
    page.drawCircle({ x: 370, y: py + 3, size: 1.8, color: GOLDBRIGHT })
    const lines = wrapText(p, sans, 9.5, 172)
    lines.forEach((ln, j) => page.drawText(ln, { x: 380, y: py - j * 12.5, size: 9.5, font: sans, color: WHITE }))
    py -= lines.length * 12.5 + 10
  }

  // authenticator tip card
  page.drawRectangle({ x: 348, y: 196, width: 216, height: 74, color: WHITE, borderColor: CARDBORDER, borderWidth: 1 })
  page.drawRectangle({ x: 348, y: 196, width: 3, height: 74, color: GOLD })
  drawTracked(page, 'AUTHENTICATOR TIP', 364, 250, sansBold, 8, GOLD, 1.5)
  const tip = wrapText('Keep the Authenticator app on your phone. You may be asked to approve future logins on new devices.', sans, 9.5, 180)
  tip.forEach((ln, j) => page.drawText(ln, { x: 364, y: 232 - j * 12.5, size: 9.5, font: sans, color: MUTE }))

  // footer band
  page.drawRectangle({ x: 0, y: 0, width: 612, height: 64, color: NAVY })
  page.drawRectangle({ x: 0, y: 64, width: 612, height: 2, color: GOLD })
  drawTracked(page, 'NEED ADDITIONAL ASSISTANCE?', 48, 40, sansBold, 8, GOLDBRIGHT, 1.5)
  page.drawText('Clinical Development Officer St. John   •   justin.stjohn@wallercountyems.com   •   281.546.1311', { x: 48, y: 22, size: 10, font: sans, color: WHITE })

  return await doc.save()
}

interface HireKit { folderName: string; folderUrl: string; pdf: Uint8Array; warnings: string[] }
async function buildHireKit(siteTok: string, siteId: string,
  hire: { title: string; display: string; given: string; upn: string; pwd: string }): Promise<HireKit> {
  const warnings: string[] = []
  const folderName = hire.title.replace(/[\\/:*?"<>|#%]/g, '').trim() || hire.display
  const root = `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/root`

  // ensure "New Hires" + per-hire folder exist (409 name-exists is fine)
  try { await g(siteTok, 'POST', `${root}/children`, { name: NEW_HIRES_FOLDER, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }) } catch (_) { /* exists */ }
  try { await g(siteTok, 'POST', `${drivePath(siteId, NEW_HIRES_FOLDER)}:/children`, { name: folderName, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }) } catch (_) { /* exists */ }
  const folder = await g(siteTok, 'GET', drivePath(siteId, `${NEW_HIRES_FOLDER}/${folderName}`))

  // personalized checklist from the template
  try {
    const tpl = await gBytes(siteTok, `${drivePath(siteId, `${NEW_HIRES_FOLDER}/${TEMPLATE_FILE}`)}:/content`)
    const item = await putBytes(siteTok,
      `${drivePath(siteId, `${NEW_HIRES_FOLDER}/${folderName}/Onboarding - ${folderName}.xlsx`)}:/content`,
      tpl, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    try {
      // explicit workbook session, closed when done — sessionless PATCHes
      // leave a server-side lock that 423s later overwrites of the file
      const wbRoot = `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/items/${item.id}/workbook`
      const sess = await g(siteTok, 'POST', `${wbRoot}/createSession`, { persistChanges: true })
      const sh = { 'workbook-session-id': sess.id }
      try {
        await g(siteTok, 'PATCH', `${wbRoot}/worksheets('Onboarding')/range(address='A1')`, { values: [[`New Hire Onboarding  •  ${hire.display}`]] }, sh)
        await g(siteTok, 'PATCH', `${wbRoot}/worksheets('Onboarding')/range(address='A2')`, { values: [[`Microsoft 365 account created ${new Date().toISOString().slice(0, 10)} — sign-in ${hire.upn}`]] }, sh)
      } finally {
        try { await g(siteTok, 'POST', `${wbRoot}/closeSession`, {}, sh) } catch (_) { /* best effort */ }
      }
    } catch (e) { warnings.push(`checklist personalization: ${(e as Error).message}`) }
  } catch (e) { warnings.push(`checklist copy: ${(e as Error).message}`) }

  // welcome PDF
  const pdf = await buildWelcomePdf(hire.given, hire.upn, hire.pwd)
  try {
    await putBytes(siteTok, `${drivePath(siteId, `${NEW_HIRES_FOLDER}/${folderName}/Welcome - ${hire.display}.pdf`)}:/content`, pdf, 'application/pdf')
  } catch (e) { warnings.push(`welcome PDF upload: ${(e as Error).message}`) }

  return { folderName, folderUrl: folder?.webUrl ?? '', pdf, warnings }
}

interface Ctx {
  site: any; listId: string; K: (d: string) => string
  siteTok: string
}
async function listCtx(siteTok: string): Promise<Ctx> {
  const site = await g(siteTok, 'GET', `https://graph.microsoft.com/v1.0/sites/${SP_HOST}:${SP_SITE_PATH}`)
  const lists = await g(siteTok, 'GET', `https://graph.microsoft.com/v1.0/sites/${site.id}/lists?$filter=displayName eq '${LIST_NAME}'`)
  const listId = lists.value[0].id
  const cols = await g(siteTok, 'GET', `https://graph.microsoft.com/v1.0/sites/${site.id}/lists/${listId}/columns`)
  const internal: Record<string, string> = {}
  for (const c of cols.value ?? []) {
    if (c.readOnly) continue
    if (!(c.displayName in internal)) internal[c.displayName] = c.name
  }
  return { site, listId, K: (d) => internal[d] ?? d, siteTok }
}
async function setFields(ctx: Ctx, itemId: string, fields: Record<string, unknown>) {
  await g(ctx.siteTok, 'PATCH', `https://graph.microsoft.com/v1.0/sites/${ctx.site.id}/lists/${ctx.listId}/items/${itemId}/fields`, fields)
}

/* Heartbeat for the Admin Console health strip: one automation_status
   row per function, upserted after every applied sync run (service
   role writes, admins read). Best-effort — a status write never fails
   the run, and a row that stops refreshing is the stall alarm. */
async function heartbeat(ok: boolean, detail: string, meta: Record<string, unknown> = {}) {
  try {
    const u = env.get('SUPABASE_URL')
    const k = env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!u || !k) return
    await fetch(`${u}/rest/v1/automation_status?on_conflict=key`, {
      method: 'POST',
      headers: { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify([{ key: 'm365-lifecycle', ok, detail, meta, last_run_at: new Date().toISOString() }]),
    })
  } catch (_) { /* best-effort */ }
}

// @ts-expect-error Deno global
Deno.serve(async (req: Request) => {
  const url = new URL(req.url)

  // ── Undo link (GET, self-authenticated) ────────────────────────────
  if (req.method === 'GET' && url.searchParams.get('action') === 'undo') {
    const data = await readUndoToken(url.searchParams.get('token') ?? '')
    if (!data) return new Response('<h2>Link invalid or expired.</h2>', { status: 400, headers: { 'Content-Type': 'text/html' } })
    try {
      const life = await lifeToken()
      const user = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(data.u)}?$select=id,displayName,accountEnabled`)
      if (user.__notFound) return new Response('<h2>Account not found.</h2>', { status: 404, headers: { 'Content-Type': 'text/html' } })
      await g(life, 'PATCH', `https://graph.microsoft.com/v1.0/users/${user.id}`, { accountEnabled: true })
      const skus = await g(life, 'GET', 'https://graph.microsoft.com/v1.0/subscribedSkus')
      // one SKU per call — a bundled assign fails entirely when one pool is empty
      for (const s of (skus.value ?? []).filter((x: any) => LICENSE_SKUS.includes(x.skuPartNumber))) {
        try { await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${user.id}/assignLicense`, { addLicenses: [{ skuId: (s as any).skuId }], removeLicenses: [] }) } catch (_) { /* license pool may be empty */ }
      }
      const ctx = await listCtx(await siteToken())
      await setFields(ctx, data.i, { [ctx.K('Status')]: 'Active', [ctx.K('M365State')]: `re-enabled ${new Date().toISOString().slice(0, 16)}Z via undo` })
      const life2 = await lifeToken()
      await sendMail(life2, `Restored: ${user.displayName}`, `<p><b>${user.displayName}</b> was restored via the undo link. Account re-enabled, standard licenses re-added, roster status set back to Active.</p><p>Note: run the contacts backfill (or re-enter city/state on the contact tab) so they rejoin the all-company mailing list.</p>`)
      return new Response(`<h2>${user.displayName} restored.</h2><p>Account re-enabled and roster status set back to Active. A confirmation email was sent.</p>`, { headers: { 'Content-Type': 'text/html' } })
    } catch (err) {
      return new Response(`<h2>Restore failed</h2><p>${(err as Error).message}</p>`, { status: 500, headers: { 'Content-Type': 'text/html' } })
    }
  }

  // ── Sync run (POST, secret-gated) ──────────────────────────────────
  const secret = env.get('ROSTER_SYNC_SECRET')
  if (!secret || req.headers.get('x-sync-secret') !== secret) {
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
  }
  let body: any = {}
  try { body = await req.json() } catch (_) { /* dry run */ }
  const apply = body?.apply === true

  // ── Kit mode: (re)build the welcome kit for an EXISTING account ────
  // POST {"kit": "Last, First"} — for hires created before the kit
  // feature existed, or to regenerate a lost kit. Resets the temp
  // password (forceChangePasswordNextSignIn) so the printed sheet is
  // valid; the receipt goes to the normal recipients.
  if (typeof body?.kit === 'string' && body.kit.trim()) {
    try {
      const [sTok, life] = await Promise.all([siteToken(), lifeToken()])
      const ctx = await listCtx(sTok)
      const wantNorm = norm(body.kit)
      let row: { id: string; title: string } | null = null
      let next2: string | undefined = `https://graph.microsoft.com/v1.0/sites/${ctx.site.id}/lists/${ctx.listId}/items?expand=fields&$top=200`
      while (next2 && !row) {
        const data = await g(sTok, 'GET', next2)
        for (const it of data.value ?? []) {
          const t = it.fields?.[ctx.K('Title')]
          if (t && norm(String(t)) === wantNorm) { row = { id: it.id, title: String(t) }; break }
        }
        next2 = data['@odata.nextLink']
      }
      if (!row) throw new Error(`no List row matches "${body.kit}"`)
      const { display, given } = displayFromTitle(row.title)
      const upn = workEmail(norm(row.title))
      const user = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(upn)}?$select=id,displayName`)
      if (user.__notFound) throw new Error(`no M365 account at ${upn} — use the normal create flow (ProvisionM365=Yes) instead`)
      const pwd = tempPassword()
      await g(life, 'PATCH', `https://graph.microsoft.com/v1.0/users/${user.id}`, {
        passwordProfile: { password: pwd, forceChangePasswordNextSignIn: true },
      })
      const kit = await buildHireKit(sTok, ctx.site.id, { title: row.title, display, given, upn, pwd })
      await sendMail(life, `Welcome kit: ${display}`,
        `<p><b>${display}</b> — welcome kit generated for the existing account <b>${upn}</b>.</p>
         <ul><li>Temporary password was <b>reset</b> to: <b>${pwd}</b> (must be changed at first sign-in — any earlier temp password no longer works)</li>
         ${kit.folderUrl ? `<li>New-hire folder (welcome sheet + onboarding checklist): <a href="${kit.folderUrl}">New Hires / ${kit.folderName}</a></li>` : ''}</ul>
         <p>The print-ready welcome sheet is attached — hand it out on day 1.</p>
         ${kit.warnings.length ? `<p style="color:#a00"><b>Warnings:</b> ${kit.warnings.join('; ')}</p>` : ''}`,
        { attachments: [{ name: `Welcome - ${display}.pdf`, bytes: kit.pdf }] })
      return new Response(JSON.stringify({ ok: true, kit: row.title, upn, folderUrl: kit.folderUrl, warnings: kit.warnings }, null, 2),
        { headers: { 'Content-Type': 'application/json' } })
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, kit: body.kit, error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  // ── Contacts mode: stamp the GAL contact tab from the roster ────────
  // POST {"contacts": true}                → dry-run: current vs planned, every active account
  // POST {"contacts": true, "apply": true} → PATCH the planned fills
  // Fill-only-when-EMPTY across the board: custom job titles (CDO,
  // Community Paramedic, …) and hand-entered values are never touched.
  // Mobile phone is never written. City+State feed the all-company
  // dynamic group, so this is also the backfill for that list.
  if (body?.contacts === true) {
    try {
      const [sTok, life] = await Promise.all([siteToken(), lifeToken()])
      const ctx = await listCtx(sTok)
      const people: Array<{ title: string; norm: string; cert: string; category: string }> = []
      let nx: string | undefined = `https://graph.microsoft.com/v1.0/sites/${ctx.site.id}/lists/${ctx.listId}/items?expand=fields&$top=200`
      while (nx) {
        const data = await g(sTok, 'GET', nx)
        for (const it of data.value ?? []) {
          const f = it.fields ?? {}
          const t = f[ctx.K('Title')]
          if (!t || !String(t).includes(',')) continue
          if ((String(f[ctx.K('Status')] ?? 'Active') || 'Active') === 'Separated') continue
          people.push({
            title: String(t), norm: norm(String(t)),
            cert: String(f[ctx.K('CertLevel')] ?? ''), category: String(f[ctx.K('Category')] ?? ''),
          })
        }
        nx = data['@odata.nextLink']
      }
      const out: Array<Record<string, unknown>> = []
      let noAccount = 0, untouched = 0
      for (const p of people) {
        const upn = workEmail(p.norm)
        const u = await g(life, 'GET',
          `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(upn)}?$select=id,jobTitle,department,businessPhones,faxNumber,streetAddress,city,state,postalCode,country`)
        if (u.__notFound) { noAccount++; continue }
        const set: Record<string, unknown> = {}
        if (!u.jobTitle && titleFor(p.cert)) set.jobTitle = titleFor(p.cert)
        if (!u.department && deptFor(p.category)) set.department = deptFor(p.category)
        if (!(u.businessPhones ?? []).length) set.businessPhones = ORG_CONTACT.businessPhones
        if (!u.faxNumber) set.faxNumber = ORG_CONTACT.faxNumber
        if (!u.streetAddress) set.streetAddress = ORG_CONTACT.streetAddress
        if (!u.city) set.city = ORG_CONTACT.city
        if (!u.state) set.state = ORG_CONTACT.state
        if (!u.postalCode) set.postalCode = ORG_CONTACT.postalCode
        if (!u.country) set.country = ORG_CONTACT.country
        if (!Object.keys(set).length) { untouched++; continue }
        if (apply) await g(life, 'PATCH', `https://graph.microsoft.com/v1.0/users/${u.id}`, set)
        out.push({
          name: p.title, upn,
          current: { jobTitle: u.jobTitle ?? null, department: u.department ?? null, city: u.city ?? null },
          [apply ? 'set' : 'wouldSet']: set,
        })
      }
      return new Response(JSON.stringify({
        ok: true, applied: apply, activePeople: people.length,
        alreadyComplete: untouched, noAccount, changed: out.length, details: out,
      }, null, 2), { headers: { 'Content-Type': 'application/json' } })
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  // ── Assignments mode: sync titles + office from the live systems ────
  // POST {"assignments": true}                → dry-run: current vs proposed
  // POST {"assignments": true, "apply": true} → PATCH the differences
  // jobTitle: medics carry their operating credential ("Paramedic |
  // P1C/P1/P2", FTOs "FTO | Paramedic") computed from clinical
  // development (pipeline_records); BLS reads "FTR | EMT" until Final
  // Release, then "Attendant | EMT". officeLocation: "«shift» Shift |
  // «M-station»" (e.g. "B Shift | M221") from the intranet roster
  // (app_users). Both OVERWRITE stale values — but only values the
  // automation itself owns (MANAGED_TITLE / MANAGED_OFFICE patterns or
  // empty); hand-entered text is reported, never touched. Run daily by
  // cron so promotions and crew moves land in the GAL by themselves.
  if (body?.assignments === true) {
    try {
      const life = await lifeToken()
      const users = await sb('app_users?select=id,full_name,email,shift,station&active=is.true&account_type=eq.person')
      const pipes = await sb('pipeline_records?select=user_id,cert_level,working_phase,cleared_phase,is_fto,pending,in_p3_process,clinical_excluded')
      const pipeByUser = new Map(pipes.map((p: any) => [p.user_id, p]))
      const stations = new Set<string>()
      for (const u of users as any[]) {
        const s = String(u.station ?? '').trim()
        if (s) { stations.add(s); stations.add(shortStation(s)) }
      }
      const out: Array<Record<string, unknown>> = []
      let inSync = 0, noAccount = 0
      for (const au of users) {
        const email = String(au.email ?? '').trim().toLowerCase()
        if (!email.endsWith(`@${WORK_DOMAIN}`)) { noAccount++; continue }
        const u = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(email)}?$select=id,jobTitle,officeLocation`)
        if (u.__notFound) { noAccount++; continue }
        const p = pipeByUser.get(au.id)
        const set: Record<string, unknown> = {}
        const skipped: string[] = []
        // title — pipeline-derived; medics carry the operating credential
        const cert = String(p?.cert_level ?? '').trim().toUpperCase()
        const certTitle = CERT_TITLES[cert]
        if (certTitle && !(p?.clinical_excluded)) {
          const want = MEDIC_CERTS.has(cert) ? medicTitle(certTitle, p) : blsTitle(certTitle, p)
          const cur = String(u.jobTitle ?? '').trim()
          if (cur !== want) {
            if (!cur || MANAGED_TITLE.test(cur)) set.jobTitle = want
            else skipped.push(`title is hand-made: "${cur}"`)
          }
        }
        // office — "«shift» Shift | «M-station»" from the intranet roster
        const station = String(au.station ?? '').trim()
        const shift = String(au.shift ?? '').trim().toUpperCase()
        const wantOffice = station ? (shift ? `${shift} Shift | ${shortStation(station)}` : shortStation(station)) : null
        if (wantOffice) {
          const cur = String(u.officeLocation ?? '').trim()
          if (cur !== wantOffice) {
            if (!cur || MANAGED_OFFICE.test(cur) || stations.has(cur)) set.officeLocation = wantOffice
            else skipped.push(`office is hand-made: "${cur}"`)
          }
        }
        if (!Object.keys(set).length && !skipped.length) { inSync++; continue }
        if (apply && Object.keys(set).length) await g(life, 'PATCH', `https://graph.microsoft.com/v1.0/users/${u.id}`, set)
        out.push({
          name: au.full_name, upn: email,
          current: { jobTitle: u.jobTitle ?? null, officeLocation: u.officeLocation ?? null },
          ...(Object.keys(set).length ? { [apply ? 'set' : 'wouldSet']: set } : {}),
          ...(skipped.length ? { skipped } : {}),
        })
      }
      return new Response(JSON.stringify({
        ok: true, applied: apply, people: users.length, inSync, noAccount, flagged: out.length, details: out,
      }, null, 2), { headers: { 'Content-Type': 'application/json' } })
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  // ── Relicense mode: ensure standard SKUs + groups on EXISTING accounts
  // POST {"relicense": ["Last, First", ...]} — for hires created while a
  // license pool was empty, or whose create run died partway (their
  // receipt email carries the warning — or never arrived). Adds whatever
  // LICENSE_SKUS each account is missing (one SKU per call) and re-adds
  // the standard GROUPS (already-a-member errors are ignored).
  if (Array.isArray(body?.relicense) && body.relicense.length) {
    try {
      const life = await lifeToken()
      const skus = await g(life, 'GET', 'https://graph.microsoft.com/v1.0/subscribedSkus')
      const have = (skus.value ?? []).filter((x: any) => LICENSE_SKUS.includes(x.skuPartNumber))
      const grp: Array<{ name: string; id?: string }> = []
      for (const name of GROUPS) {
        const r = await g(life, 'GET', `https://graph.microsoft.com/v1.0/groups?$filter=displayName eq '${name.replace(/'/g, "''")}'&$select=id`)
        grp.push({ name, id: r.value?.[0]?.id })
      }
      const out: Array<Record<string, unknown>> = []
      for (const nameRaw of body.relicense) {
        const upn = workEmail(norm(String(nameRaw)))
        const user = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(upn)}?$select=id,displayName,assignedLicenses`)
        if (user.__notFound) { out.push({ name: nameRaw, upn, error: 'no account' }); continue }
        const owned = new Set((user.assignedLicenses ?? []).map((l: any) => l.skuId))
        const added: string[] = [], failed: string[] = []
        for (const s of have) {
          if (owned.has(s.skuId)) continue
          try {
            await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${user.id}/assignLicense`, { addLicenses: [{ skuId: s.skuId }], removeLicenses: [] })
            added.push(s.skuPartNumber)
          } catch (e) { failed.push(`${s.skuPartNumber}: ${(e as Error).message.slice(0, 120)}`) }
        }
        const groupsAdded: string[] = []
        for (const gr of grp) {
          if (!gr.id) continue
          try {
            await g(life, 'POST', `https://graph.microsoft.com/v1.0/groups/${gr.id}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${user.id}` })
            groupsAdded.push(gr.name)
          } catch (_) { /* already a member */ }
        }
        out.push({ name: nameRaw, upn, added, failed, groupsAdded })
      }
      return new Response(JSON.stringify({ ok: true, relicense: out }, null, 2), { headers: { 'Content-Type': 'application/json' } })
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  // ── Test mode: build a sample welcome kit, email only Justin ───────
  if (body?.test === 'welcome') {
    try {
      const [sTok, life] = await Promise.all([siteToken(), lifeToken()])
      const site = await g(sTok, 'GET', `https://graph.microsoft.com/v1.0/sites/${SP_HOST}:${SP_SITE_PATH}`)
      const kit = await buildHireKit(sTok, site.id, {
        title: '_TEST Hire (safe to delete)', display: 'Test Hire', given: 'Test',
        upn: 'test.hire@wallercountyems.com', pwd: 'Sample-Not-Real-1!',
      })
      await sendMail(life, 'TEST — new-hire welcome kit preview',
        `<p>Preview of the automatic new-hire kit. Folder: <a href="${kit.folderUrl}">New Hires / ${kit.folderName}</a></p>
         ${kit.warnings.length ? `<p style="color:#a00"><b>Warnings:</b> ${kit.warnings.join('; ')}</p>` : ''}`,
        { attachments: [{ name: 'Welcome - Test Hire.pdf', bytes: kit.pdf }], to: ['justin.stjohn@wallercountyems.com'] })
      return new Response(JSON.stringify({ ok: true, test: 'welcome', folderUrl: kit.folderUrl, warnings: kit.warnings }, null, 2),
        { headers: { 'Content-Type': 'application/json' } })
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, test: 'welcome', error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
  }

  try {
    const [sTok, life] = await Promise.all([siteToken(), lifeToken()])
    const ctx = await listCtx(sTok)

    // Resolve SKUs + groups up front (also serves as config validation)
    const skus = await g(life, 'GET', 'https://graph.microsoft.com/v1.0/subscribedSkus')
    const skuMap = new Map((skus.value ?? []).map((s: any) => [s.skuPartNumber, s]))
    const resolvedSkus = LICENSE_SKUS.map((p) => {
      const s = skuMap.get(p) as any
      return s ? { part: p, skuId: s.skuId, available: (s.prepaidUnits?.enabled ?? 0) - (s.consumedUnits ?? 0) } : { part: p, missing: true }
    })
    const groupIds: Array<{ name: string; id?: string; missing?: boolean }> = []
    for (const name of GROUPS) {
      const r = await g(life, 'GET', `https://graph.microsoft.com/v1.0/groups?$filter=displayName eq '${name.replace(/'/g, "''")}'&$select=id,displayName`)
      groupIds.push(r.value?.length ? { name, id: r.value[0].id } : { name, missing: true })
    }

    // Read the List
    interface Row { id: string; title: string; norm: string; status: string; provision: string; state: string; cert: string; category: string }
    const rows: Row[] = []
    let next: string | undefined = `https://graph.microsoft.com/v1.0/sites/${ctx.site.id}/lists/${ctx.listId}/items?expand=fields&$top=200`
    while (next) {
      const data = await g(sTok, 'GET', next)
      for (const it of data.value ?? []) {
        const f = it.fields ?? {}
        const title = f[ctx.K('Title')]
        if (!title || !String(title).includes(',')) continue
        rows.push({
          id: it.id, title: String(title), norm: norm(String(title)),
          status: String(f[ctx.K('Status')] ?? 'Active') || 'Active',
          provision: String(f[ctx.K('ProvisionM365')] ?? ''),
          state: String(f[ctx.K('M365State')] ?? ''),
          cert: String(f[ctx.K('CertLevel')] ?? ''),
          category: String(f[ctx.K('Category')] ?? ''),
        })
      }
      next = data['@odata.nextLink']
    }

    const pendingSeparations = rows.filter((r) => r.status === 'Separated' && !r.state.startsWith('disabled') && !r.state.startsWith('separation'))
    const pendingCreates = rows.filter((r) => r.provision === 'Yes' && r.status !== 'Separated' && !r.state.startsWith('created') && !r.state.startsWith('exists'))
    /* Mailbox-preserving holds (offboarding: M365State = 'separation
       hold - …') — surfaced on the console so one is never forgotten. */
    const separationHolds = rows.filter((r) => r.state.startsWith('separation hold')).length

    const report: any = {
      ok: true, applied: apply,
      licenses: resolvedSkus, groups: groupIds,
      separations: pendingSeparations.map((r) => ({ name: r.title, upn: workEmail(r.norm) })),
      creates: pendingCreates.map((r) => ({ name: r.title, upn: workEmail(r.norm) })),
      actions: [] as string[],
    }

    if (pendingSeparations.length > MAX_SEPARATIONS_PER_RUN) {
      report.halted = `${pendingSeparations.length} separations pending exceeds guard of ${MAX_SEPARATIONS_PER_RUN} — nothing processed`
      if (apply) {
        await sendMail(life, 'ALERT: roster separation guard tripped',
          `<p><b>${pendingSeparations.length} people</b> are marked Separated and unprocessed — more than the safety limit of ${MAX_SEPARATIONS_PER_RUN} in one pass. No accounts were touched.</p><p>If this is intentional, process them a few at a time (or ask Claude to raise the guard). If not, check HR's Master Roster for accidental deletions.</p>`)
        report.actions.push('alert email sent')
      }
      if (apply) await heartbeat(false, report.halted, { separationHolds })
      return new Response(JSON.stringify(report, null, 2), { headers: { 'Content-Type': 'application/json' } })
    }

    if (apply) {
      for (const r of pendingSeparations) {
        const upn = workEmail(r.norm)
        const user = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(upn)}?$select=id,displayName,accountEnabled,assignedLicenses`)
        if (user.__notFound) {
          await setFields(ctx, r.id, { [ctx.K('M365State')]: `separation: no account found (${upn})` })
          await sendMail(life, `Offboarding: no M365 account found for ${r.title}`,
            `<p><b>${r.title}</b> is marked Separated but no account exists at <b>${upn}</b>. App access is deactivated by the roster sync; check Entra manually if they use a different address.</p>`)
          report.actions.push(`no account: ${upn}`)
          continue
        }
        // clearing city/state drops them off the all-company dynamic list
        await g(life, 'PATCH', `https://graph.microsoft.com/v1.0/users/${user.id}`, { accountEnabled: false, city: null, state: null })
        try { await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${user.id}/revokeSignInSessions`, {}) } catch (_) { /* non-fatal */ }
        const remove = (user.assignedLicenses ?? []).map((l: any) => l.skuId)
        if (remove.length) {
          try { await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${user.id}/assignLicense`, { addLicenses: [], removeLicenses: remove }) } catch (_) { /* group-based licenses can't be removed directly */ }
        }
        await setFields(ctx, r.id, { [ctx.K('M365State')]: `disabled ${new Date().toISOString().slice(0, 16)}Z` })
        const undo = await makeUndoToken(upn, r.id)
        const undoUrl = `https://orywxdbusnhsrkopmtme.supabase.co/functions/v1/m365-lifecycle?action=undo&token=${undo}`
        await sendMail(life, `Offboarded: ${user.displayName}`,
          `<p><b>${user.displayName}</b> — offboarded at ${new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' })} (Central).</p>
           <ul><li>Microsoft 365 account disabled, sessions revoked</li><li>Licenses reclaimed (${remove.length})</li><li>App access deactivated by roster sync within 5 minutes</li></ul>
           <p>Deleted or flagged by mistake? <a href="${undoUrl}">Restore this account</a> — one-time link, expires in 7 days.</p>`)
        report.actions.push(`disabled: ${upn}`)
      }

      for (const r of pendingCreates) {
        const upn = workEmail(r.norm)
        const existing = await g(life, 'GET', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(upn)}?$select=id,displayName`)
        if (!existing.__notFound) {
          await setFields(ctx, r.id, { [ctx.K('M365State')]: `exists (linked ${new Date().toISOString().slice(0, 10)})`, [ctx.K('ProvisionM365')]: 'No' })
          report.actions.push(`already exists: ${upn}`)
          continue
        }
        const { display, given, surname } = displayFromTitle(r.title)
        const pwd = tempPassword()
        const created = await g(life, 'POST', 'https://graph.microsoft.com/v1.0/users', {
          accountEnabled: true, displayName: display, givenName: given, surname,
          mailNickname: upn.split('@')[0], userPrincipalName: upn, usageLocation: 'US',
          passwordProfile: { password: pwd, forceChangePasswordNextSignIn: true },
          // GAL contact tab: city+state put them on the all-company dynamic list
          ...ORG_CONTACT,
          ...(titleFor(r.cert) ? { jobTitle: titleFor(r.cert) } : {}),
          ...(deptFor(r.category) ? { department: deptFor(r.category) } : {}),
        })
        /* One SKU per call: assignLicense is all-or-nothing, so bundling
           Business Basic with an exhausted F3 pool would leave the hire
           with no licenses at all (3 F3 left vs 10 hires, 2026-10-23). */
        const failures: string[] = []
        const licensed: string[] = []
        for (const s of resolvedSkus as any[]) {
          if (!s.skuId) continue
          try {
            await g(life, 'POST', `https://graph.microsoft.com/v1.0/users/${created.id}/assignLicense`, { addLicenses: [{ skuId: s.skuId }], removeLicenses: [] })
            licensed.push(s.part === 'O365_BUSINESS_ESSENTIALS' ? 'Business Basic' : s.part === 'SPE_F1' ? 'F3' : s.part)
          } catch (e) { failures.push(`license ${s.part}: ${(e as Error).message}`) }
        }
        for (const gr of groupIds) {
          if (!gr.id) { failures.push(`group not found: ${gr.name}`); continue }
          try { await g(life, 'POST', `https://graph.microsoft.com/v1.0/groups/${gr.id}/members/$ref`, { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${created.id}` }) }
          catch (e) { failures.push(`group ${gr.name}: ${(e as Error).message}`) }
        }
        let kit: HireKit | null = null
        try {
          kit = await buildHireKit(ctx.siteTok, ctx.site.id, { title: r.title, display, given, upn, pwd })
          failures.push(...kit.warnings)
        } catch (e) { failures.push(`welcome kit: ${(e as Error).message}`) }
        await setFields(ctx, r.id, { [ctx.K('M365State')]: `created ${new Date().toISOString().slice(0, 16)}Z${failures.length ? ' (with warnings)' : ''}`, [ctx.K('ProvisionM365')]: 'No' })
        await sendMail(life, `New account: ${display}`,
          `<p><b>${display}</b> — Microsoft 365 account created.</p>
           <ul><li>Sign-in: <b>${upn}</b></li><li>Temporary password: <b>${pwd}</b> (must be changed at first sign-in)</li>
           <li>Licenses: ${licensed.length ? licensed.join(' + ') : '<span style="color:#a00">NONE — license pool exhausted</span>'}</li><li>Groups: ${GROUPS.join(', ')}</li>
           ${kit?.folderUrl ? `<li>New-hire folder (welcome sheet + onboarding checklist): <a href="${kit.folderUrl}">New Hires / ${kit.folderName}</a></li>` : ''}</ul>
           ${kit ? '<p>The print-ready welcome sheet is attached — hand it out on day 1.</p>' : ''}
           ${failures.length ? `<p style="color:#a00"><b>Warnings:</b> ${failures.join('; ')}</p>` : ''}
           <p>App accounts (intranet, training, uniforms) follow automatically within 5 minutes.</p>`,
          kit ? { attachments: [{ name: `Welcome - ${display}.pdf`, bytes: kit.pdf }] } : undefined)
        report.actions.push(`created: ${upn}${failures.length ? ' (warnings)' : ''}`)
      }
    }

    if (apply) {
      await heartbeat(
        true,
        [
          report.actions.length ? `${report.actions.length} action${report.actions.length === 1 ? '' : 's'} this run` : 'nothing pending',
          separationHolds ? `${separationHolds} separation hold${separationHolds === 1 ? '' : 's'} active` : null,
        ].filter(Boolean).join(' · '),
        { separationHolds },
      )
    }
    return new Response(JSON.stringify(report, null, 2), { headers: { 'Content-Type': 'application/json' } })
  } catch (err) {
    await heartbeat(false, (err as Error).message)
    return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
