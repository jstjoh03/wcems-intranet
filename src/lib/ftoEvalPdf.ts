import jsPDF from 'jspdf'
import {
  FTO_EVAL_AREAS,
  FTO_EVAL_NARRATIVES,
  FTO_EVAL_SCALE_NOTE,
  type FtoEvalPayload,
} from '@/constants/ftepForms'

/**
 * Trainee-Evaluation-of-FTO — minimal-letterhead B&W PDF, printable.
 * `attributed: false` omits the trainee's name (program policy is to
 * share feedback with FTOs without attribution), for a copy that can
 * be handed to the FTO.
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

export interface FtoEvalPdfInput {
  ftoName: string
  traineeName: string
  phase: string | null
  submittedAt: string
  payload: FtoEvalPayload
  /** false omits the trainee's name for a copy shareable with the FTO. */
  attributed: boolean
}

export async function generateFtoEvalPdf(input: FtoEvalPdfInput): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const MARGIN = 52
  const CONTENT_W = W - MARGIN * 2

  const crest = await loadImageAsBase64(`${window.location.origin}/wcems-patch-bw.jpg`)
  const CREST_W = 40
  const CREST_H = CREST_W * (280 / 262)

  let y = 0
  let page = 1

  function pageHeader() {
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
    doc.text('CLINICAL DEVELOPMENT', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    doc.text(
      input.attributed ? 'Clinical file copy — confidential' : 'FTO copy — attribution withheld',
      W - MARGIN,
      top + 23,
      { align: 'right' },
    )

    doc.setDrawColor(...BLACK)
    doc.setLineWidth(1.2)
    doc.line(MARGIN, top + 46, W - MARGIN, top + 46)
    doc.setLineWidth(0.4)
    doc.line(MARGIN, top + 50, W - MARGIN, top + 50)
    y = top + 70
  }

  function pageFooter() {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text('Waller County EMS  ·  Clinical Development', MARGIN, H - 30)
    doc.text(
      `Generated ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} from the employee portal  ·  page ${page}`,
      W - MARGIN,
      H - 30,
      { align: 'right' },
    )
  }

  const LIMIT = H - 56

  function ensure(height: number) {
    if (y + height > LIMIT) {
      pageFooter()
      doc.addPage()
      page += 1
      pageHeader()
    }
  }

  pageHeader()

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.setTextColor(...BLACK)
  doc.text('TRAINEE EVALUATION OF FTO', MARGIN, y, { charSpace: 0.6 })
  y += 16

  const ratings = input.payload.ratings ?? {}
  const scores = Object.values(ratings)
    .map((r) => r.score)
    .filter((s): s is number => typeof s === 'number')
  const avg = scores.length
    ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)
    : '—'

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...INK)
  doc.text(pdfSafe(`FTO ${input.ftoName}`), MARGIN, y)
  y += 13
  doc.setFontSize(8.5)
  doc.setTextColor(...INK_SOFT)
  const submitted = new Date(input.submittedAt).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
  const who = input.attributed ? `Submitted by ${input.traineeName}  ·  ` : ''
  doc.text(
    pdfSafe(
      `${who}${input.phase ? `${input.phase}  ·  ` : ''}Submitted ${submitted}  ·  Average ${avg}`,
    ),
    MARGIN,
    y,
  )
  y += 24

  /* ── Rated areas: score | label (+ comment) ─────────────────────── */
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7)
  doc.setTextColor(...INK_SOFT)
  doc.text('SCORE', MARGIN + 2, y, { charSpace: 0.6 })
  doc.text('AREA', MARGIN + 50, y, { charSpace: 0.6 })
  y += 5
  doc.setDrawColor(...INK)
  doc.setLineWidth(0.6)
  doc.line(MARGIN, y, W - MARGIN, y)
  y += 13

  const TEXT_X = MARGIN + 50
  const TEXT_W = W - MARGIN - 2 - TEXT_X
  const LINE_H = 10

  FTO_EVAL_AREAS.forEach((a, i) => {
    const r = ratings[String(a.no)]
    const comment = r?.comment?.trim()
    doc.setFontSize(8.5)
    const commentLines = comment
      ? (doc.splitTextToSize(pdfSafe(`“${comment}”`), TEXT_W - 10) as string[])
      : []
    const rowH = LINE_H + commentLines.length * LINE_H + 7
    ensure(rowH)
    if (i % 2 === 0) {
      doc.setFillColor(242, 240, 234)
      doc.rect(MARGIN - 4, y - 8, CONTENT_W + 8, rowH, 'F')
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...BLACK)
    doc.text(String(r?.score ?? '—'), MARGIN + 14, y, { align: 'center' })
    doc.setFontSize(8.5)
    doc.setTextColor(...INK)
    doc.text(pdfSafe(a.label), TEXT_X, y)
    if (commentLines.length) {
      doc.setFont('helvetica', 'italic')
      doc.setTextColor(...INK_SOFT)
      doc.text(commentLines, TEXT_X + 10, y + LINE_H)
    }
    y += rowH
  })

  y += 4
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.setTextColor(...INK_SOFT)
  const scaleLines = doc.splitTextToSize(pdfSafe(FTO_EVAL_SCALE_NOTE), CONTENT_W) as string[]
  ensure(scaleLines.length * 9 + 6)
  doc.text(scaleLines, MARGIN, y)
  y += scaleLines.length * 9 + 16

  /* ── Narratives ─────────────────────────────────────────────────── */
  for (const n of FTO_EVAL_NARRATIVES) {
    const body = input.payload.narratives?.[n.key]?.trim()
    if (!body) continue
    doc.setFontSize(8.5)
    const bodyLines = doc.splitTextToSize(pdfSafe(body), CONTENT_W) as string[]
    const blockH = 14 + bodyLines.length * LINE_H + 10
    ensure(Math.min(blockH, LIMIT - 140))
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...BLACK)
    doc.text(pdfSafe(n.label), MARGIN, y)
    y += 13
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(...INK)
    for (const line of bodyLines) {
      ensure(LINE_H)
      doc.text(line, MARGIN, y)
      y += LINE_H
    }
    y += 10
  }

  pageFooter()
  return doc
}
