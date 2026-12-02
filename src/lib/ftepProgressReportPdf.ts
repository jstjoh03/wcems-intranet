import jsPDF from 'jspdf'

/**
 * FTEP Progress Report — COLOR letterhead PDF (same navy + gold
 * treatment as the monthly Training & Education report) listing every
 * trainee currently in the pipeline: phase they're working, program
 * start, DOR count, average DOR score, and the estimated
 * eligible-to-test date. Rows arrive pre-edited from the builder view
 * (Justin, 2026-12-02 — fields are overridable in the UI).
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

const NAVY: [number, number, number] = [15, 26, 51]
const INK: [number, number, number] = [35, 42, 60]
const INK_SOFT: [number, number, number] = [95, 103, 120]
const LINE: [number, number, number] = [205, 210, 220]
const GOLD: [number, number, number] = [176, 141, 66]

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

function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export interface FtepProgressRow {
  name: string
  /** Current credential — "EMT-P · cleared P1". Prints under the name. */
  credential: string
  /** What they are working toward — "P2 — In-charge". */
  toward: string
  /** Phase currently being worked; for legacy tracks this carries the
   *  call-eval count ("7 of 10 call evals submitted"). */
  phase: string
  /** Program start (ISO) — null prints an em-dash. */
  started: string | null
  /** Null = DORs not tracked for this track (legacy) — prints a dash. */
  dorCount: number | null
  /** Average DOR score across counting DORs (null = none scored). */
  avgDor: number | null
  /** Free text — prefilled from the projection, editable in the UI. */
  estTest: string
  note: string
}

export interface FtepProgressPdfInput {
  rows: FtepProgressRow[]
  comments?: string | null
}

export async function generateFtepProgressReportPdf(input: FtepProgressPdfInput): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const MARGIN = 52

  const crest = await loadImageAsBase64(`${window.location.origin}/wcems-patch.png`)
  const CREST_W = 40
  const CREST_H = CREST_W * (280 / 262)

  let y = 0
  let page = 1

  function pageHeader() {
    const top = 34
    if (crest) doc.addImage(crest, 'PNG', MARGIN, top - 6, CREST_W, CREST_H, 'wcems-crest')
    const tx = MARGIN + CREST_W + 14
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(15)
    doc.setTextColor(...NAVY)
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
    doc.setTextColor(...NAVY)
    doc.text('CLINICAL DEVELOPMENT', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    doc.text('Field Training & Evaluation Program', W - MARGIN, top + 23, { align: 'right' })

    doc.setDrawColor(...NAVY)
    doc.setLineWidth(1.2)
    doc.line(MARGIN, top + 46, W - MARGIN, top + 46)
    doc.setDrawColor(...GOLD)
    doc.setLineWidth(0.6)
    doc.line(MARGIN, top + 50, W - MARGIN, top + 50)
    y = top + 70
  }

  function pageFooter() {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text('Waller County EMS  ·  Clinical Development', MARGIN, H - 30)
    const gen = `Generated ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} from the employee portal`
    doc.text(pdfSafe(`${gen}  ·  page ${page}`), W - MARGIN, H - 30, { align: 'right' })
  }

  function needRoom(h: number) {
    if (y + h > H - 56) {
      pageFooter()
      doc.addPage()
      page += 1
      pageHeader()
    }
  }

  pageHeader()

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.setTextColor(...NAVY)
  doc.text('FTEP PROGRESS REPORT', MARGIN, y, { charSpace: 0.6 })
  y += 22
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.setTextColor(...NAVY)
  doc.text(
    new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
    MARGIN,
    y,
  )
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(1.8)
  doc.line(MARGIN, y + 7, MARGIN + 34, y + 7)
  y += 20
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...INK_SOFT)
  doc.text(
    `${input.rows.length} trainee${input.rows.length === 1 ? '' : 's'} currently in the pipeline`,
    MARGIN,
    y,
  )
  y += 18

  /* Column geometry. */
  const C_NAME = MARGIN
  const C_TOWARD = MARGIN + 114
  const C_PHASE = MARGIN + 204
  const C_START = MARGIN + 322
  const C_DORS = MARGIN + 404
  const C_AVG = MARGIN + 442
  const C_TEST = MARGIN + 452

  function tableHead() {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('TRAINEE', C_NAME, y, { charSpace: 0.6 })
    doc.text('WORKING TOWARD', C_TOWARD, y, { charSpace: 0.6 })
    doc.text('PHASE', C_PHASE, y, { charSpace: 0.6 })
    doc.text('STARTED', C_START, y, { charSpace: 0.6 })
    doc.text('DORS', C_DORS, y, { align: 'right', charSpace: 0.6 })
    doc.text('AVG', C_AVG, y, { align: 'right', charSpace: 0.6 })
    doc.text('EST. TEST', C_TEST, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  tableHead()

  for (const row of input.rows) {
    const nameLines = doc.splitTextToSize(pdfSafe(row.name), 104) as string[]
    const credLines = row.credential
      ? (doc.splitTextToSize(pdfSafe(row.credential), 104) as string[])
      : []
    const towardLines = doc.splitTextToSize(pdfSafe(row.toward || '—'), 82) as string[]
    const phaseLines = doc.splitTextToSize(pdfSafe(row.phase), 110) as string[]
    const testLines = doc.splitTextToSize(pdfSafe(row.estTest || '—'), W - MARGIN - C_TEST) as string[]
    const noteLines = row.note
      ? (doc.splitTextToSize(pdfSafe(row.note), W - MARGIN - C_NAME - 11) as string[])
      : []
    const mainLines = Math.max(
      nameLines.length + credLines.length,
      towardLines.length,
      phaseLines.length,
      testLines.length,
      1,
    )
    const rowH = mainLines * 9.5 + (noteLines.length ? noteLines.length * 9.5 + 4 : 0) + 7
    const pageBefore = page
    needRoom(rowH + 4)
    if (page !== pageBefore) tableHead()

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...INK)
    doc.text(nameLines, C_NAME, y)
    if (credLines.length) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7)
      doc.setTextColor(...INK_SOFT)
      doc.text(credLines, C_NAME, y + nameLines.length * 9.5)
    }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8.5)
    doc.setTextColor(...NAVY)
    doc.text(towardLines, C_TOWARD, y)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(...INK)
    doc.text(phaseLines, C_PHASE, y)
    doc.text(fmtDate(row.started), C_START, y)
    doc.text(row.dorCount === null ? '—' : String(row.dorCount), C_DORS, y, { align: 'right' })
    doc.setFont('helvetica', 'bold')
    doc.text(row.avgDor === null ? '—' : row.avgDor.toFixed(2), C_AVG, y, { align: 'right' })
    doc.setFont('helvetica', 'normal')
    doc.text(testLines, C_TEST, y)
    let bottom = y + mainLines * 9.5
    if (noteLines.length) {
      doc.setFontSize(7.5)
      doc.setTextColor(...INK_SOFT)
      doc.text(noteLines, C_NAME + 11, bottom + 2)
      bottom += noteLines.length * 9.5 + 4
    }
    y = bottom - 6
    doc.setDrawColor(...LINE)
    doc.setLineWidth(0.3)
    doc.line(MARGIN, y + 9, W - MARGIN, y + 9)
    y += 19
  }

  if (input.rows.length === 0) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...INK_SOFT)
    doc.text('Nobody is actively progressing in the pipeline.', MARGIN, y)
    y += 20
  }

  /* ADDITIONAL NOTES — same block language as the training report. */
  const comments = (input.comments ?? '').trim()
  if (comments) {
    needRoom(46)
    y += 14
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('ADDITIONAL NOTES', MARGIN, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 13
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...INK)
    for (const raw of comments.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line) {
        y += 5
        continue
      }
      const bullet = /^[-•*]\s+/.test(line)
      const content = bullet ? line.replace(/^[-•*]\s+/, '') : line
      const indent = bullet ? 11 : 0
      const wrapped = doc.splitTextToSize(pdfSafe(content), W - MARGIN * 2 - indent) as string[]
      needRoom(wrapped.length * 11 + 4)
      if (bullet) doc.text('•', MARGIN, y)
      for (const ln of wrapped) {
        needRoom(12)
        doc.text(ln, MARGIN + indent, y)
        y += 11
      }
      y += 2
    }
  }

  pageFooter()
  return doc
}
