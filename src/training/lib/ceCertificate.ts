import jsPDF from 'jspdf'

/**
 * Auto-generated CE certificate for lecture completion.
 *
 * Ports the visual language of the intranet's required-training cert
 * (navy frame, gold inner frame, header band, command-staff signatures,
 * gold ornament under title, tapered double rule under recipient name).
 * The body copy is rewritten for CE: explicit hours + DSHS content area
 * + lecture title + instructor.
 *
 * Returns the jsPDF instance — caller decides whether to `.save()`
 * (download) or `.output('blob')` (upload to Storage).
 */

const NAVY: [number, number, number] = [15, 26, 51]
const NAVY_DEEP: [number, number, number] = [9, 17, 34]
const INK_SOFT: [number, number, number] = [71, 85, 105]
const MUTED: [number, number, number] = [120, 130, 150]
const GOLD: [number, number, number] = [201, 167, 92]
const GOLD_SOFT: [number, number, number] = [225, 205, 152]
const PAPER: [number, number, number] = [253, 252, 248]

interface SigDef {
  name: string
  title: string
}

const COMMAND_STAFF_SIGS: SigDef[] = [
  { name: 'Rhonda Getschman', title: 'Chief / EMS Director' },
  { name: 'Heather Fojt', title: 'Assistant Chief' },
  { name: 'Aaron Buzzard, MD', title: 'Medical Director' },
]

/** Texas DSHS CE Program Number for Waller County EMS. Surfaced
 *  prominently in the footer of every CE certificate as
 *  "Texas DSHS CE Program No. <number>". */
export const DSHS_CE_PROVIDER_NUMBER = '600588'

function makeCursiveSig(name: string, w = 280, h = 56): string {
  const c = document.createElement('canvas')
  c.width = w * 2
  c.height = h * 2
  const ctx = c.getContext('2d')
  if (!ctx) return ''
  ctx.scale(2, 2)
  ctx.clearRect(0, 0, w, h)
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = `rgb(${NAVY.join(',')})`
  const fonts = 'Brush Script MT, Segoe Script, Lucida Handwriting, Comic Sans MS, cursive'
  let sz = Math.round(h * 0.78)
  ctx.font = `italic ${sz}px ${fonts}`
  while (ctx.measureText(name).width > w - 12 && sz > 12) {
    sz -= 1
    ctx.font = `italic ${sz}px ${fonts}`
  }
  ctx.fillText(name, 6, h - 10)
  return c.toDataURL('image/png')
}

async function loadImageAsBase64(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const ctx = c.getContext('2d')
      if (!ctx) {
        resolve(null)
        return
      }
      ctx.drawImage(img, 0, 0)
      resolve(c.toDataURL('image/png'))
    }
    img.onerror = () => resolve(null)
    img.src = url
  })
}

export interface CeCertificateInput {
  studentName: string
  /** The lecture's `lecture_title` field. */
  lectureTitle: string
  /** Numeric (or numeric-ish string) — printed as "X.X Contact Hours". */
  ceHours: string
  /** DSHS content area (Trauma, Medical, etc.) — optional, prints under
   *  the hours line as a small badge when set. */
  dshsContentArea?: string
  /** Lead instructor's printed name (4th signature column). */
  instructorName: string
  /** Lecture date (uses this rather than today for issuance). */
  lectureDate: Date
  /** Cert number — printed top-right inside the frame. */
  certNumber: string
  /** Optional path to the WCEMS patch PNG; defaults to /wcems-patch.png. */
  logoUrl?: string
}

export async function generateCeCertificate(
  input: CeCertificateInput,
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()

  const dateStr = input.lectureDate.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })

  /* Frame */
  doc.setFillColor(...NAVY)
  doc.rect(0, 0, W, H, 'F')
  doc.setFillColor(...PAPER)
  doc.rect(14, 14, W - 28, H - 28, 'F')
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(0.6)
  doc.rect(24, 24, W - 48, H - 48)

  /* Corner marks */
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(1.5)
  const cornerLen = 18
  doc.line(34, 38, 34 + cornerLen, 38)
  doc.line(34, 38, 34, 38 + cornerLen)
  doc.line(W - 34, 38, W - 34 - cornerLen, 38)
  doc.line(W - 34, 38, W - 34, 38 + cornerLen)
  doc.line(34, H - 38, 34 + cornerLen, H - 38)
  doc.line(34, H - 38, 34, H - 38 - cornerLen)
  doc.line(W - 34, H - 38, W - 34 - cornerLen, H - 38)
  doc.line(W - 34, H - 38, W - 34, H - 38 - cornerLen)

  /* Header band — house language (redesign, 2026-12-01): the deep navy
   *  135° gradient with the gold shimmer hairline fading in from the
   *  edges, not a flat bar with hard gold rules. jsPDF has no gradients,
   *  so both are approximated with thin interpolated strips. */
  const headerY = 52
  const headerH = 96
  const bandX = 60
  const bandW = W - 120
  const lerp = (a: readonly number[], b: readonly number[], t: number) =>
    [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as [number, number, number]
  const BAND_FROM: [number, number, number] = [27, 38, 68]
  const BAND_TO: [number, number, number] = NAVY_DEEP
  const steps = 64
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1)
    doc.setFillColor(...lerp(BAND_FROM, BAND_TO, t))
    doc.rect(bandX + (bandW * i) / steps, headerY, bandW / steps + 0.8, headerH, 'F')
  }
  /* Gold shimmer hairline along the band's bottom edge:
   *  transparent → #C8A44D → #E8CB72 → #C8A44D → transparent. */
  const SHIMMER_EDGE: [number, number, number] = [200, 164, 77]
  const SHIMMER_PEAK: [number, number, number] = [232, 203, 114]
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1)
    const base = lerp(BAND_FROM, BAND_TO, t)
    const glow = Math.pow(Math.sin(Math.PI * t), 0.7)
    const gold = lerp(SHIMMER_EDGE, SHIMMER_PEAK, Math.sin(Math.PI * t))
    doc.setFillColor(...lerp(base, gold, glow))
    doc.rect(bandX + (bandW * i) / steps, headerY + headerH - 1.4, bandW / steps + 0.8, 1.4, 'F')
  }

  /* Hero layout, mirrored from the dashboard (Justin, 2026-12-01): the
   *  patch sits INSIDE the band at the left, with the left-aligned
   *  wordmark beside it — like the home page's hero with the art
   *  swapped to the left. */
  const patchSize = 74
  const patchX = bandX + 22

  const logoUrl =
    input.logoUrl ??
    (typeof window !== 'undefined' ? `${window.location.origin}/wcems-patch.png` : null)
  if (logoUrl) {
    const logoB64 = await loadImageAsBase64(logoUrl)
    if (logoB64) {
      doc.addImage(logoB64, 'PNG', patchX, headerY + (headerH - patchSize) / 2, patchSize, patchSize)
    }
  }

  /* Wordmark centered on the PAGE axis (same axis as everything below)
   *  with the patch holding the left — the left-aligned text block
   *  read off-center against the rest of the certificate. */
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(12.5)
  doc.setTextColor(...GOLD_SOFT)
  doc.text('WALLER COUNTY EMERGENCY MEDICAL SERVICES', W / 2, headerY + 45, {
    align: 'center',
    charSpace: 2.2,
  })
  doc.setFontSize(8.5)
  doc.setTextColor(168, 178, 200)
  doc.text('TRAINING AND EDUCATION', W / 2, headerY + 62, {
    align: 'center',
    charSpace: 1.8,
  })

  /* Title — the serif display face (the portal's Instrument Serif
   *  language; Times is jsPDF's built-in serif). No "Presented by"
   *  line (Justin, 2026-12-01) — the instructor stays on the session
   *  record and the signatures carry the authority. */
  const titleY = 212
  doc.setFont('times', 'normal')
  doc.setFontSize(38)
  doc.setTextColor(...NAVY)
  doc.text('Certificate of Continuing Education', W / 2, titleY, { align: 'center' })

  doc.setFillColor(...GOLD)
  const dotSize = 1.8
  ;[-12, 0, 12].forEach((dx) => {
    doc.circle(W / 2 + dx, titleY + 24, dotSize, 'F')
  })

  /* THIS CERTIFIES THAT — reads as one sentence with the name and the
   *  completion line below it (Justin, 2026-12-01: "presented to …
   *  has successfully completed" didn't parse). */
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...MUTED)
  doc.text('THIS CERTIFIES THAT', W / 2, titleY + 56, { align: 'center', charSpace: 2 })

  /* Name — serif, like every display name in the portal */
  const nameY = titleY + 94
  doc.setFont('times', 'normal')
  doc.setFontSize(33)
  doc.setTextColor(...NAVY)
  doc.text(input.studentName, W / 2, nameY, { align: 'center' })

  const nameWidth = Math.max(180, doc.getTextWidth(input.studentName) + 60)
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(1.2)
  doc.line(W / 2 - nameWidth / 2, nameY + 8, W / 2 + nameWidth / 2, nameY + 8)
  doc.setLineWidth(0.4)
  doc.line(W / 2 - nameWidth / 2, nameY + 12, W / 2 + nameWidth / 2, nameY + 12)

  /* Body — serif for the display items (title, name, lecture), one
   *  consistent sans for the supporting lines, like a printed cert. */
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(11.5)
  doc.setTextColor(...INK_SOFT)
  doc.text(
    'has successfully completed the continuing education lecture',
    W / 2,
    nameY + 38,
    { align: 'center' },
  )

  doc.setFont('times', 'normal')
  doc.setFontSize(19)
  doc.setTextColor(...NAVY)
  doc.text(input.lectureTitle, W / 2, nameY + 66, { align: 'center' })

  /* Hours line */
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.setTextColor(...NAVY)
  const hoursTxt = `${input.ceHours} Contact Hours`
  doc.text(hoursTxt, W / 2, nameY + 92, { align: 'center' })

  /* DSHS content area badge */
  if (input.dshsContentArea) {
    const badgeText = `DSHS Content Area · ${input.dshsContentArea}`
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(...INK_SOFT)
    doc.text(badgeText, W / 2, nameY + 110, { align: 'center' })
  }

  /* Texas DSHS CE Program No. — bold navy text sits below the content
   *  area as a clean attestation line. Skipped when the program
   *  number isn't configured. */
  const providerNum = DSHS_CE_PROVIDER_NUMBER.trim()
  if (providerNum) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(...NAVY)
    doc.text(
      `Texas DSHS CE Program No. ${providerNum}`,
      W / 2,
      nameY + 138,
      { align: 'center' },
    )
  }

  /* Signatures — 3 command staff (lead instructor is credited under the
   *  title via "Presented by …" instead of a redundant 4th column,
   *  since the lead is often the medical director). Sized a touch
   *  smaller than the original 4-column layout so the program-number
   *  chip above has room to breathe. */
  const sigBottomY = H - 95
  const sigImgH = 38
  const colW = 158
  const gapW = 22
  const sigs: SigDef[] = [...COMMAND_STAFF_SIGS]
  const totalW = colW * sigs.length + gapW * (sigs.length - 1)
  const startX = W / 2 - totalW / 2

  sigs.forEach((s, i) => {
    const lx = startX + i * (colW + gapW)
    const cx = lx + colW / 2

    const imgBottom = sigBottomY - 4
    const img = makeCursiveSig(s.name, colW, sigImgH)
    if (img) doc.addImage(img, 'PNG', lx, imgBottom - sigImgH, colW, sigImgH)

    doc.setDrawColor(...GOLD_SOFT)
    doc.setLineWidth(0.5)
    doc.line(lx, sigBottomY, lx + colW, sigBottomY)

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...MUTED)
    doc.text(s.title.toUpperCase(), cx, sigBottomY + 14, {
      align: 'center',
      charSpace: 0.6,
    })

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...NAVY)
    doc.text(s.name, cx, sigBottomY + 26, { align: 'center' })
  })

  /* Footer — just the date flourish + per-student cert #. The DSHS
   *  program chip moved up under the content area. */
  const dateY = H - 50
  const certY = H - 32

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...INK_SOFT)
  const dateText = `Issued ${dateStr}`
  const dateW = doc.getTextWidth(dateText)
  const flourishLen = 28
  const flourishGap = 10
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(0.5)
  doc.line(
    W / 2 - dateW / 2 - flourishGap - flourishLen,
    dateY - 3,
    W / 2 - dateW / 2 - flourishGap,
    dateY - 3,
  )
  doc.line(
    W / 2 + dateW / 2 + flourishGap,
    dateY - 3,
    W / 2 + dateW / 2 + flourishGap + flourishLen,
    dateY - 3,
  )
  doc.text(dateText, W / 2, dateY, { align: 'center' })

  /* Per-student certificate number — sits centered under the date
   *  rather than tiny in the corner so it's readable on a printed copy. */
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...MUTED)
  doc.text(`Certificate #: ${input.certNumber}`, W / 2, certY, {
    align: 'center',
  })

  return doc
}

/** Generate a YYYY-XXXXXX cert number from a session + attendee pair.
 *  Uniqueness comes from the (session, attendee) pair; the year prefix is
 *  human-friendly. Last 6 hex chars of the attendee uuid keep it short. */
export function makeCeCertNumber(year: number, attendeeId: string): string {
  const tail = attendeeId.replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase()
  return `${year}-${tail || '000000'}`
}
