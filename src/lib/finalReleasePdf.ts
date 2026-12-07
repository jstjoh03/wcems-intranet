import jsPDF from 'jspdf'

/**
 * Final Release · Credentialing Form — printable letterhead B&W form
 * the Clinical Department fills out AFTER the trainee tests. The CDO
 * and Assistant Chief signatures live on this PAPER form, never in the
 * app (pipelineGates.ts); the portal's sign-off gates (credential
 * effective · form signed & filed · badge issued) are checked once this
 * sheet is executed and filed. Generate blank, or prefilled with the
 * trainee from the FTEP board.
 */

function pdfSafe(s: string): string {
  return s
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/→/g, '->')
    .replace(/[−]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[^ -ÿ–—‘’“”•·…]/g, '')
}

const BLACK: [number, number, number] = [20, 20, 20]
const INK: [number, number, number] = [35, 35, 35]
const INK_SOFT: [number, number, number] = [85, 85, 85]
const MUTED: [number, number, number] = [130, 130, 130]
const LINE: [number, number, number] = [200, 200, 200]

async function loadImageAsBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    return await new Promise((resolve) => {
      const fr = new FileReader()
      fr.onload = () => resolve(String(fr.result))
      fr.onerror = () => resolve(null)
      fr.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

export interface FinalReleasePdfInput {
  traineeName?: string
  certLevel?: string
  /** e.g. "P1 → P2" */
  transitionLabel?: string
  /** The credential being released to, e.g. "P2". */
  toLabel?: string
  /** Letters of recommendation requirement applies (P2 in-charge). */
  requiresLetters?: boolean
}

export async function generateFinalReleasePdf(input: FinalReleasePdfInput = {}): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const MARGIN = 52
  const CONTENT_W = W - MARGIN * 2

  const crest = await loadImageAsBase64(`${window.location.origin}/wcems-patch-bw.jpg`)
  const CREST_W = 40
  const CREST_H = CREST_W * (280 / 262)

  const top = 34
  if (crest) doc.addImage(crest, 'JPEG', MARGIN, top - 6, CREST_W, CREST_H, 'wcems-crest-bw')
  const tx = MARGIN + CREST_W + 14
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.setTextColor(...BLACK)
  doc.text('WALLER COUNTY', tx, top + 10, { charSpace: 1.2 })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...INK)
  doc.text('EMERGENCY MEDICAL SERVICES', tx, top + 23, { charSpace: 1.6 })
  doc.setFontSize(7.5)
  doc.setTextColor(...INK_SOFT)
  doc.text('Hempstead, Texas   ·   Established 1996', tx, top + 34)

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8)
  doc.setTextColor(...BLACK)
  doc.text('FIELD TRAINING & EVALUATION', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(...INK_SOFT)
  doc.text(pdfSafe(input.traineeName ?? 'Credentialing'), W - MARGIN, top + 22, { align: 'right' })
  doc.setFontSize(7.5)
  doc.text('Final Release Form · Confidential', W - MARGIN, top + 33, { align: 'right' })

  const ruleY = top + CREST_H
  doc.setDrawColor(...BLACK)
  doc.setLineWidth(1.4)
  doc.line(MARGIN, ruleY, W - MARGIN, ruleY)
  doc.setLineWidth(0.4)
  doc.line(MARGIN, ruleY + 3, W - MARGIN, ruleY + 3)
  let y = ruleY + 26

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.setTextColor(...BLACK)
  doc.text('Final Release · Credentialing Form', MARGIN, y)
  y += 16
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.setTextColor(...INK_SOFT)
  doc.text(
    pdfSafe('Completed by the Clinical Department after the credentialing test · retain in the employee training file'),
    MARGIN,
    y,
  )
  y += 22

  function sectionRule(label: string) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(pdfSafe(label.toUpperCase()), MARGIN, y, { charSpace: 0.5 })
    doc.setDrawColor(...LINE)
    doc.setLineWidth(0.5)
    doc.line(MARGIN, y + 4, MARGIN + CONTENT_W, y + 4)
    y += 16
  }

  /** "Label  ____________" — prefilled text sits on the line when given. */
  function fieldLine(label: string, value: string | undefined, lineW: number, x = MARGIN): number {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...INK)
    doc.text(pdfSafe(label), x, y)
    const lx = x + doc.getTextWidth(pdfSafe(label)) + 8
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.6)
    doc.line(lx, y + 2, lx + lineW, y + 2)
    if (value) {
      doc.setFont('helvetica', 'normal')
      doc.text(pdfSafe(value), lx + 4, y - 1)
    }
    return lx + lineW
  }

  sectionRule('Trainee')
  fieldLine('Name', input.traineeName, 190)
  fieldLine('Cert level', input.certLevel, 90, MARGIN + 310)
  y += 18
  fieldLine('Transition', input.transitionLabel, 150)
  fieldLine('Released to', input.toLabel, 100, MARGIN + 290)
  y += 24

  sectionRule('A — Testing completed')
  fieldLine('Protocol exam date', undefined, 95)
  fieldLine('Score', undefined, 55, MARGIN + 250)
  fieldLine('Proctor', undefined, 95, MARGIN + 385)
  y += 18
  fieldLine('Megacode date', undefined, 95)
  fieldLine('Result', undefined, 55, MARGIN + 250)
  fieldLine('Examiner', undefined, 95, MARGIN + 385)
  y += 24

  sectionRule('B — Verified on file')
  function checkLine(label: string) {
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.8)
    doc.rect(MARGIN, y - 7, 9, 9)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9.5)
    doc.setTextColor(...INK)
    doc.text(pdfSafe(label), MARGIN + 16, y)
    y += 16
  }
  if (input.requiresLetters !== false)
    checkLine('Two advancement recommendation letters on file, from different recommenders')
  checkLine('Final evaluation phase complete — program day and DOR requirements met')
  checkLine('Credentialing checklist complete for this transition (portal)')
  y += 8

  sectionRule('C — Release')
  const toTxt = input.toLabel ? ` as ${input.toLabel}` : ''
  const relLines = doc.splitTextToSize(
    pdfSafe(
      `The above-named provider is released${toTxt} and is authorized for field duty, overtime, and special events within the authorizations of that credential and the WCEMS protocols in effect.`,
    ),
    CONTENT_W - 30,
  )
  const boxH = relLines.length * 12 + 40
  doc.setFillColor(242, 242, 242)
  doc.rect(MARGIN, y - 4, CONTENT_W, boxH, 'F')
  doc.setDrawColor(...BLACK)
  doc.setLineWidth(2)
  doc.line(MARGIN, y - 4, MARGIN, y - 4 + boxH)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.setTextColor(...BLACK)
  doc.text(relLines, MARGIN + 14, y + 10, { lineHeightFactor: 1.25 })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9.5)
  doc.text('Credential effective date:', MARGIN + 14, y + relLines.length * 12 + 22)
  doc.setDrawColor(...INK)
  doc.setLineWidth(0.6)
  const effX = MARGIN + 14 + doc.getTextWidth('Credential effective date:') + 8
  doc.line(effX, y + relLines.length * 12 + 24, effX + 120, y + relLines.length * 12 + 24)
  y += boxH + 22

  /* Signatures — the two that live only on paper. */
  sectionRule('Approvals')
  const SIG_W = (CONTENT_W - 40) / 2
  function sigBlock(x: number, role: string) {
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.7)
    doc.line(x, y + 40, x + SIG_W, y + 40)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...BLACK)
    doc.text(pdfSafe(role), x, y + 51)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text('Signature', x, y + 61)
    doc.setDrawColor(...INK)
    doc.line(x + SIG_W - 90, y + 58, x + SIG_W, y + 58)
    doc.text('Date', x + SIG_W - 90, y + 67)
  }
  sigBlock(MARGIN, 'Clinical Development Officer')
  sigBlock(MARGIN + SIG_W + 40, 'Assistant Chief')
  y += 80

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7)
  doc.setTextColor(...MUTED)
  doc.text(
    pdfSafe(
      'After execution: mark credential effective, "form signed & filed", and "badge issued" on the portal sign-off gates, and file this sheet in the employee training file.',
    ),
    MARGIN,
    H - 30,
  )

  return doc
}
