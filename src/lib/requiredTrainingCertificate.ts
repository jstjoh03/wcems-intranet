import jsPDF from 'jspdf'

/**
 * Auto-generated PDF certificate for required-training completion.
 *
 * Visual language ported from the CE certificate's 2026-12-01 redesign
 * (Justin: the TraumaGel cert surfaced that this file still used the
 * older flat-band layout, 2026-12-03):
 *  - Deep navy gradient header band with the gold shimmer hairline,
 *    not a flat bar with hard gold rules.
 *  - Patch INSIDE the band at the left; wordmark centered on the PAGE
 *    axis (white over the gold sub-line).
 *  - Serif display faces (Times = jsPDF's built-in serif) for the
 *    title, recipient and module; one consistent sans for support.
 *  - "THIS CERTIFIES THAT" lead-in that reads as one sentence with
 *    the name and the completion line.
 *  - Per-column gold rule UNDER each cursive signature; the date
 *    flourish owns the footer center and the verification id sits
 *    quietly on the same baseline at the right.
 *
 * Returns the jsPDF instance — caller decides whether to .save()
 * (auto-download) or .output('datauristring') (POST to a backend).
 */

/* ── Palette (WCEMS) ─────────────────────────────────────────────── */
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

/* Render a cursive name to a transparent canvas and return a PNG data
   URL. Bottom-anchored baseline with clearance below it so descenders
   never touch whatever the certificate places under it. */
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

export interface CertificateInput {
  employeeName: string
  moduleTitle: string
  /** Optional override; defaults to today. */
  completionDate?: Date
  /** Optional logo URL — defaults to the WCEMS patch at the site root. */
  logoUrl?: string
  /** Optional verification id printed in the footer (e.g. last-8 of
   *  the completion row's UUID). */
  verificationId?: string
}

export async function generateRequiredTrainingCertificate(
  input: CertificateInput,
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth() // 792
  const H = doc.internal.pageSize.getHeight() // 612

  const now = input.completionDate ?? new Date()
  const dateStr = now.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })

  /* ── Frame ────────────────────────────────────────────────────── */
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

  /* Header band — deep navy 135° gradient with the gold shimmer
   *  hairline fading in from the edges. jsPDF has no gradients, so
   *  both are approximated with thin interpolated strips. */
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

  /* Patch inside the band at the left; wordmark on the page axis. */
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

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(14.5)
  doc.setTextColor(255, 255, 255)
  doc.text('WALLER COUNTY EMERGENCY MEDICAL SERVICES', W / 2, headerY + 44, {
    align: 'center',
    charSpace: 2.2,
  })
  doc.setFontSize(8.5)
  doc.setTextColor(...GOLD_SOFT)
  doc.text('TRAINING AND EDUCATION', W / 2, headerY + 62, {
    align: 'center',
    charSpace: 1.8,
  })

  /* ── Title — serif display face ───────────────────────────────── */
  const titleY = 212
  doc.setFont('times', 'normal')
  doc.setFontSize(38)
  doc.setTextColor(...NAVY)
  doc.text('Certificate of Completion', W / 2, titleY, { align: 'center' })

  doc.setFillColor(...GOLD)
  const dotSize = 1.8
  ;[-12, 0, 12].forEach((dx) => {
    doc.circle(W / 2 + dx, titleY + 24, dotSize, 'F')
  })

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...MUTED)
  doc.text('THIS CERTIFIES THAT', W / 2, titleY + 56, { align: 'center', charSpace: 2 })

  /* ── Recipient name — serif ───────────────────────────────────── */
  const nameY = titleY + 94
  doc.setFont('times', 'normal')
  doc.setFontSize(33)
  doc.setTextColor(...NAVY)
  doc.text(input.employeeName, W / 2, nameY, { align: 'center' })

  const nameWidth = Math.max(180, doc.getTextWidth(input.employeeName) + 60)
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(1.2)
  doc.line(W / 2 - nameWidth / 2, nameY + 8, W / 2 + nameWidth / 2, nameY + 8)
  doc.setLineWidth(0.4)
  doc.line(W / 2 - nameWidth / 2, nameY + 12, W / 2 + nameWidth / 2, nameY + 12)

  /* ── Body ─────────────────────────────────────────────────────── */
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(11.5)
  doc.setTextColor(...INK_SOFT)
  doc.text('has successfully completed the required training module', W / 2, nameY + 38, {
    align: 'center',
  })

  doc.setFont('times', 'normal')
  doc.setFontSize(19)
  doc.setTextColor(...NAVY)
  doc.text(input.moduleTitle, W / 2, nameY + 66, { align: 'center' })

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10.5)
  doc.setTextColor(...INK_SOFT)
  doc.text(
    'and has attested to reviewing and understanding the content presented.',
    W / 2,
    nameY + 92,
    { align: 'center' },
  )

  /* ── Signature block — three compact columns ──────────────────── */
  const sigBottomY = H - 95
  const sigImgH = 38
  const colW = 158
  const gapW = 22
  const totalW = colW * COMMAND_STAFF_SIGS.length + gapW * (COMMAND_STAFF_SIGS.length - 1)
  const startX = W / 2 - totalW / 2

  COMMAND_STAFF_SIGS.forEach((s, i) => {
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

  /* ── Footer — date flourish owns the center; verification id sits
   *  quietly right-aligned on the same baseline. ─────────────────── */
  const dateY = H - 44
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

  if (input.verificationId) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...MUTED)
    doc.text(`Verification ID: ${input.verificationId}`, W - 46, dateY, { align: 'right' })
  }

  return doc
}
