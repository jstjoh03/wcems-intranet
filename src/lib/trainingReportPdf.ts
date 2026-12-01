import jsPDF from 'jspdf'
import type { ReportRow, ReportSummary } from '@/composables/useTrainingReports'

/**
 * Monthly Training & Education Report — COLOR letterhead PDF (navy +
 * gold house palette, color crest) for emailing and presenting at any
 * meeting; the header is meeting-neutral (Justin, 2026-12-01 — no
 * "Board of Directors", it gets used in multiple rooms). The table
 * mirrors the old spreadsheet exactly: DATE · TRAINING · IN-PERSON ·
 * VIRTUAL · TOTAL · NOTES, then the MONTH SUMMARY box.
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

/* House palette: navy carries the text weight, gold the accents. */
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

function fmtDay(iso: string): string {
  if (!iso) return '—'
  const d = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function cnt(n: number | null): string {
  return n === null ? '—' : String(n)
}

export interface TrainingReportPdfInput {
  monthLabel: string
  rows: ReportRow[]
  summary: ReportSummary
  /** Month-level free text — conference attendance, program notes;
   *  prints under ADDITIONAL NOTES after the summary box. */
  comments?: string | null
  filedByName: string | null
  filedAt: string | null
}

export async function generateTrainingReportPdf(input: TrainingReportPdfInput): Promise<jsPDF> {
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
    doc.text('TRAINING AND EDUCATION', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    /* Meeting-neutral — this report gets presented in multiple rooms. */
    doc.text('Monthly report', W - MARGIN, top + 23, { align: 'right' })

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
    doc.text('Waller County EMS  ·  Training and Education', MARGIN, H - 30)
    const filed = input.filedAt
      ? `Filed ${new Date(input.filedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}${input.filedByName ? ` by ${input.filedByName}` : ''}`
      : `Generated ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} from the employee portal`
    doc.text(pdfSafe(`${filed}  ·  page ${page}`), W - MARGIN, H - 30, { align: 'right' })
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
  doc.text('MONTHLY TRAINING & EDUCATION REPORT', MARGIN, y, { charSpace: 0.6 })
  y += 22
  /* The month is what anyone scanning a stack of these looks for —
   *  big, navy, with the gold tick (Justin, 2026-12-01). */
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.setTextColor(...NAVY)
  doc.text(pdfSafe(input.monthLabel), MARGIN, y)
  doc.setDrawColor(...GOLD)
  doc.setLineWidth(1.8)
  doc.line(MARGIN, y + 7, MARGIN + 34, y + 7)
  y += 28

  /* Column geometry (notes get the leftover). */
  const C_DATE = MARGIN
  const C_TITLE = MARGIN + 46
  const C_IP = MARGIN + 268
  const C_V = MARGIN + 318
  const C_TOT = MARGIN + 366
  const C_NOTES = MARGIN + 386
  const NOTES_W = W - MARGIN - C_NOTES

  function tableHead() {
    /* The three number columns are attendance records — say so once,
     *  spanning them (Justin, 2026-12-01). */
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6)
    doc.setTextColor(...GOLD)
    doc.text('ATTENDANCE', MARGIN + 294, y, { align: 'center', charSpace: 1 })
    y += 9
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('DATE', C_DATE, y, { charSpace: 0.6 })
    doc.text('TRAINING', C_TITLE, y, { charSpace: 0.6 })
    doc.text('IN-PERSON', C_IP, y, { align: 'right', charSpace: 0.6 })
    doc.text('VIRTUAL', C_V, y, { align: 'right', charSpace: 0.6 })
    doc.text('TOTAL', C_TOT, y, { align: 'right', charSpace: 0.6 })
    doc.text('NOTES', C_NOTES, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  tableHead()

  for (const row of input.rows) {
    const titleLines = doc.splitTextToSize(pdfSafe(row.title), 212) as string[]
    const noteLines = row.notes ? (doc.splitTextToSize(pdfSafe(row.notes), NOTES_W) as string[]) : []
    const lines = Math.max(titleLines.length, noteLines.length, 1)
    const rowH = lines * 9.5 + 7
    const pageBefore = page
    needRoom(rowH + 4)
    if (page !== pageBefore) tableHead()
    /* Canceled sessions stay on the record, muted — offered, didn't run. */
    const muted = !!row.canceled
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...(muted ? INK_SOFT : INK))
    doc.text(fmtDay(row.on), C_DATE, y)
    doc.setFont('helvetica', muted ? 'normal' : 'bold')
    doc.text(titleLines, C_TITLE, y)
    doc.setFont('helvetica', 'normal')
    doc.text(cnt(row.inPerson), C_IP, y, { align: 'right' })
    doc.text(cnt(row.virtual), C_V, y, { align: 'right' })
    doc.setFont('helvetica', muted ? 'normal' : 'bold')
    doc.text(row.total === null ? (muted ? '—' : 'None') : String(row.total), C_TOT, y, { align: 'right' })
    if (noteLines.length) {
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(...INK_SOFT)
      doc.text(noteLines, C_NOTES, y)
    }
    y += lines * 9.5 + 3
    doc.setDrawColor(...LINE)
    doc.setLineWidth(0.3)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 10
  }

  if (input.rows.length === 0) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...INK_SOFT)
    doc.text('No trainings recorded for this month.', MARGIN, y)
    y += 20
  }

  /* MONTH SUMMARY box — the spreadsheet's closing block. */
  needRoom(78)
  y += 8
  const boxH = 58
  doc.setDrawColor(...NAVY)
  doc.setLineWidth(1)
  doc.rect(MARGIN, y, W - MARGIN * 2, boxH)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.setTextColor(...NAVY)
  doc.text('MONTH SUMMARY', MARGIN + 14, y + 16, { charSpace: 0.8 })
  const cells: Array<[string, string]> = [
    [String(input.summary.trainings), 'TRAININGS HELD'],
    [String(input.summary.inPerson), 'ATTENDED IN-PERSON'],
    [String(input.summary.virtual), 'ATTENDED VIRTUAL'],
    [String(input.summary.total), 'TOTAL ATTENDANCE'],
  ]
  const cellW = (W - MARGIN * 2 - 28) / 4
  cells.forEach(([n, label], i) => {
    const cx = MARGIN + 14 + cellW * i
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(15)
    doc.setTextColor(...NAVY)
    doc.text(n, cx, y + 38)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(6.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(label, cx, y + 48, { charSpace: 0.6 })
  })
  y += boxH

  /* ADDITIONAL NOTES — the month-level comments: things that aren't a
   *  class (conference attendance, program notes). Same block language
   *  as the table head: small caps label, heavy rule, body text. */
  const comments = (input.comments ?? '').trim()
  if (comments) {
    needRoom(46)
    y += 22
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('ADDITIONAL NOTES', MARGIN, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 13
    /* Line breaks are the formatting (pdfSafe strips \n, which once ran
       every bullet together — Justin, 2026-12-01): render the typed
       lines one by one. A blank line is a paragraph gap; a -, • or *
       line becomes a hanging-indent bullet. */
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
