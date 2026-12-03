import jsPDF from 'jspdf'

/**
 * FTEP Progress Report — COLOR letterhead PDF (same navy + gold
 * treatment as the monthly Training & Education report) listing every
 * trainee currently in the pipeline, sectioned by the credential level
 * they are working toward and sorted soonest-test-first within each
 * section (Justin, 2026-12-03 — no phase column; the est. test date is
 * highlighted). Rows arrive pre-edited from the builder view
 * (fields are overridable in the UI).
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
  /** What they are working toward — "P2 — In-charge". Section key. */
  toward: string
  /** Program start (ISO) — null prints an em-dash. */
  started: string | null
  /** Null = DORs not tracked for this track (legacy) — prints a dash. */
  dorCount: number | null
  /** Average DOR score across counting DORs (null = none scored). */
  avgDor: number | null
  /** Submitted call evals, preformatted "7/10" (null = not tracked). */
  callEvals: string | null
  /** Advancement-recommendation letters on file (null = no active transition). */
  recs: number | null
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

  /* Column geometry — no phase column; working-toward lives in the
     section headers, so rows carry trainee / started / DORs / est test. */
  const C_NAME = MARGIN
  const C_START = MARGIN + 162
  const C_EVALS = MARGIN + 250
  const C_DORS = MARGIN + 298
  const C_AVG = MARGIN + 336
  const C_RECS = MARGIN + 378
  const C_TEST = MARGIN + 396
  const TEST_HL: [number, number, number] = [247, 238, 219]

  function tableHead() {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('TRAINEE', C_NAME, y, { charSpace: 0.6 })
    doc.text('STARTED', C_START, y, { charSpace: 0.6 })
    doc.text('EVALS', C_EVALS, y, { align: 'right', charSpace: 0.6 })
    doc.text('DORS', C_DORS, y, { align: 'right', charSpace: 0.6 })
    doc.text('AVG', C_AVG, y, { align: 'right', charSpace: 0.6 })
    doc.text('RECS', C_RECS, y, { align: 'right', charSpace: 0.6 })
    doc.text('EST. TEST', C_TEST, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  function sectionHead(label: string, count: number) {
    /* Reserve header + table head + at least one row, so a section
       never opens at the bottom of a page with its data on the next. */
    needRoom(92)
    y += 8
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    const prefix = 'WORKING TOWARD:'
    doc.text(prefix, MARGIN, y, { charSpace: 0.6 })
    const prefixW = doc.getTextWidth(prefix) + prefix.length * 0.6 + 8
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...NAVY)
    doc.text(pdfSafe(label.toUpperCase()), MARGIN + prefixW, y, { charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(`${count} trainee${count === 1 ? '' : 's'}`, W - MARGIN, y, { align: 'right' })
    doc.setDrawColor(...GOLD)
    doc.setLineWidth(1.4)
    doc.line(MARGIN, y + 6, MARGIN + 30, y + 6)
    y += 18
    tableHead()
  }

  /* Sections by credential level worked toward, in ladder order; within
     each, soonest estimated test first (unparseable/blank dates last). */
  const LEVEL_ORDER = [
    'EMT clearance',
    'AEMT upgrade',
    'P1 — Attendant',
    'P1 — Attendant (legacy)',
    'P2 — In-charge',
    'P2 — In-charge (legacy)',
    'P3 — Supervisor ride-up',
  ]
  function testStamp(s: string): number {
    const t = Date.parse(s)
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t
  }
  const groups = new Map<string, FtepProgressRow[]>()
  for (const r of input.rows) {
    const k = r.toward || '—'
    const g = groups.get(k)
    if (g) g.push(r)
    else groups.set(k, [r])
  }
  const sections = [...groups.entries()].sort((a, b) => {
    const ia = LEVEL_ORDER.indexOf(a[0])
    const ib = LEVEL_ORDER.indexOf(b[0])
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    return a[0].localeCompare(b[0])
  })
  for (const [, g] of sections) {
    g.sort((a, b) => testStamp(a.estTest) - testStamp(b.estTest) || a.name.localeCompare(b.name))
  }

  for (const [label, rows] of sections) {
    sectionHead(label, rows.length)
    for (const row of rows) {
      const nameLines = doc.splitTextToSize(pdfSafe(row.name), 150) as string[]
      const credLines = row.credential
        ? (doc.splitTextToSize(pdfSafe(row.credential), 150) as string[])
        : []
      const testLines = doc.splitTextToSize(pdfSafe(row.estTest || '—'), W - MARGIN - C_TEST - 8) as string[]
      const noteLines = row.note
        ? (doc.splitTextToSize(pdfSafe(row.note), W - MARGIN - C_NAME - 11) as string[])
        : []
      const mainLines = Math.max(nameLines.length + credLines.length, testLines.length, 1)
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
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(fmtDate(row.started), C_START, y)
      doc.text(row.callEvals ?? '—', C_EVALS, y, { align: 'right' })
      doc.text(row.dorCount === null ? '—' : String(row.dorCount), C_DORS, y, { align: 'right' })
      doc.setFont('helvetica', 'bold')
      doc.text(row.avgDor === null ? '—' : row.avgDor.toFixed(2), C_AVG, y, { align: 'right' })
      doc.setFont('helvetica', 'normal')
      doc.text(row.recs === null ? '—' : String(row.recs), C_RECS, y, { align: 'right' })

      /* Est. test — soft gold highlight pill behind bold navy text. */
      doc.setFontSize(8.5)
      const testW = Math.max(...testLines.map((l) => doc.getTextWidth(l)), 0)
      if (row.estTest && row.estTest !== '—') {
        doc.setFillColor(...TEST_HL)
        doc.roundedRect(C_TEST - 4, y - 7.5, testW + 8, testLines.length * 9.5 + 3, 2, 2, 'F')
      }
      doc.setTextColor(...NAVY)
      doc.text(testLines, C_TEST, y)
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(...INK)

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
    /* Header + rule + at least two lines stay together. */
    needRoom(72)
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
