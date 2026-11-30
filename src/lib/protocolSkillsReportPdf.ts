import jsPDF from 'jspdf'

/**
 * Protocol-skills completion report — minimal-letterhead B&W PDF.
 * Full-time crews sectioned by shift (levels as sub-headings inside),
 * part-time & volunteers at the bottom; each row is a person with
 * either COMPLETE or the skills they still owe. Built for "send this
 * to the supervisors so they chase their shift".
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

export interface SkillsReportRow {
  name: string
  levelLabel: string
  done: number
  total: number
  missing: string[]
}

export interface SkillsReportGroup {
  title: string
  /** Level sub-sections in display order. */
  levels: { label: string; rows: SkillsReportRow[] }[]
}

export interface SkillsReportPdfInput {
  campaignTitle: string
  dueBy: string | null
  incompleteOnly: boolean
  totals: { people: number; complete: number }
  groups: SkillsReportGroup[]
}

export async function generateProtocolSkillsReportPdf(
  input: SkillsReportPdfInput,
): Promise<jsPDF> {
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
    doc.text('Internal — not for distribution', W - MARGIN, top + 23, { align: 'right' })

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
  doc.setTextColor(...BLACK)
  doc.text('SKILLS VERIFICATION — COMPLETION REPORT', MARGIN, y, { charSpace: 0.6 })
  y += 15
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...INK_SOFT)
  doc.text(pdfSafe(input.campaignTitle), MARGIN, y)
  y += 13
  doc.setFontSize(8.5)
  const dueTxt = input.dueBy
    ? `Due by ${new Date(`${input.dueBy}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
    : 'No due date set'
  const scope = input.incompleteOnly ? 'incomplete employees only' : 'all credentialed employees'
  doc.text(
    pdfSafe(
      `${dueTxt}  ·  ${input.totals.complete} of ${input.totals.people} complete  ·  showing ${scope}`,
    ),
    MARGIN,
    y,
  )
  y += 22

  for (const g of input.groups) {
    const groupRows = g.levels.reduce((n, l) => n + l.rows.length, 0)
    if (groupRows === 0) continue
    needRoom(50)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...BLACK)
    doc.text(pdfSafe(`${g.title.toUpperCase()}  (${groupRows})`), MARGIN, y, { charSpace: 0.6 })
    y += 6
    doc.setDrawColor(...BLACK)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 14

    for (const lvl of g.levels) {
      if (lvl.rows.length === 0) continue
      needRoom(26)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(7.5)
      doc.setTextColor(...INK_SOFT)
      doc.text(pdfSafe(lvl.label.toUpperCase()), MARGIN, y, { charSpace: 0.8 })
      y += 11

      for (const r of lvl.rows) {
        const complete = r.done === r.total
        const detail = complete
          ? `COMPLETE — ${r.done} of ${r.total}`
          : `owes: ${r.missing.join(', ')}`
        const detailLines = doc.splitTextToSize(pdfSafe(detail), CONTENT_W - 170) as string[]
        const rowH = Math.max(detailLines.length, 1) * 9.5 + 6
        needRoom(rowH + 4)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(8.5)
        doc.setTextColor(...INK)
        doc.text(pdfSafe(r.name), MARGIN, y, { maxWidth: 150 })
        doc.setFont('helvetica', complete ? 'normal' : 'bold')
        doc.setTextColor(...(complete ? INK_SOFT : INK))
        doc.text(detailLines, MARGIN + 162, y)
        doc.setFont('helvetica', 'normal')
        doc.setTextColor(...INK_SOFT)
        doc.text(`${r.done}/${r.total}`, W - MARGIN, y, { align: 'right' })
        y += Math.max(detailLines.length, 1) * 9.5 + 2
        doc.setDrawColor(...LINE)
        doc.setLineWidth(0.3)
        doc.line(MARGIN, y, W - MARGIN, y)
        y += 8
      }
      y += 4
    }
    y += 8
  }

  if (input.groups.every((g) => g.levels.every((l) => l.rows.length === 0))) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(...INK_SOFT)
    doc.text(
      input.incompleteOnly
        ? 'Nobody is outstanding — every credentialed employee is complete.'
        : 'No employees owe skills in the active campaign.',
      MARGIN,
      y,
    )
  }

  pageFooter()
  return doc
}
