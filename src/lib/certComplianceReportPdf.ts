import jsPDF from 'jspdf'

/**
 * Certification & Compliance Report — COLOR letterhead PDF built from
 * the compliance board's live queues, one line per person, sectioned
 * like the skills completion report: full-time by shift, then
 * part-time & volunteers (Justin, 2026-12-02). Rows arrive pre-edited
 * from the builder view.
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

export interface CertComplianceRow {
  name: string
  level: string
  /** Issue lines — "ACLS — expires Dec 15, 2026". Empty = compliant. */
  items: string[]
  note: string
}

export interface CertComplianceGroup {
  title: string
  /** % of the section's full roster with no open items (complete). */
  pct?: number | null
  /** People with open items in the FULL section — shown instead of
   *  rows.length so issues-only pages still report the real count. */
  openCount?: number
  rows: CertComplianceRow[]
}

export interface CertCompliancePdfInput {
  issuesOnly: boolean
  /** 'person' (default): sections are shifts, rows are people with all
   *  their items. 'cert': sections are certifications, rows are the
   *  affected people with that item's status (Justin, 2026-12-02). */
  mode?: 'person' | 'cert'
  totals: { people: number; compliant: number }
  groups: CertComplianceGroup[]
  comments?: string | null
}

export async function generateCertComplianceReportPdf(
  input: CertCompliancePdfInput,
): Promise<jsPDF> {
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
    doc.text('Certification & compliance', W - MARGIN, top + 23, { align: 'right' })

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
  doc.text('CERTIFICATION & COMPLIANCE REPORT', MARGIN, y, { charSpace: 0.6 })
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
  const byCert = input.mode === 'cert'
  const scope = byCert
    ? 'grouped by certification'
    : input.issuesOnly
      ? 'showing people with open items only'
      : 'all tracked personnel'
  const overallPct =
    input.totals.people > 0 ? Math.round((input.totals.compliant / input.totals.people) * 100) : 100
  doc.text(
    `${input.totals.compliant} of ${input.totals.people} fully compliant (${overallPct}% complete)  ·  ${scope}`,
    MARGIN,
    y,
  )
  y += 18

  const C_NAME = MARGIN
  const C_LEVEL = MARGIN + 142
  const C_ITEMS = MARGIN + 216
  const ITEMS_W = W - MARGIN - C_ITEMS

  function tableHead() {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('NAME', C_NAME, y, { charSpace: 0.6 })
    doc.text('LEVEL', C_LEVEL, y, { charSpace: 0.6 })
    doc.text(byCert ? 'STATUS' : 'CERTIFICATION & COMPLIANCE ITEMS', C_ITEMS, y, {
      charSpace: 0.6,
    })
    y += 5
    doc.setDrawColor(...NAVY)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  for (const group of input.groups) {
    if (!group.rows.length) continue
    needRoom(56)
    y += 6
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(...NAVY)
    const titleUp = pdfSafe(group.title.toUpperCase())
    doc.text(titleUp, MARGIN, y, { charSpace: 0.8 })
    /* Width measured at the title's own font + its charSpace. */
    const titleW = doc.getTextWidth(titleUp) + titleUp.length * 0.8
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    const headNote =
      group.pct === null || group.pct === undefined
        ? `${group.openCount ?? group.rows.length}`
        : `${group.openCount ?? group.rows.length} open  ·  ${group.pct}% complete`
    doc.text(headNote, MARGIN + titleW + 14, y)
    y += 6
    doc.setDrawColor(...GOLD)
    doc.setLineWidth(1)
    doc.line(MARGIN, y, MARGIN + 34, y)
    y += 14
    tableHead()

    let rowNo = 0
    for (const row of group.rows) {
      const nameLines = doc.splitTextToSize(pdfSafe(row.name), 132) as string[]
      const itemText = row.items.length ? row.items : ['Compliant — nothing outstanding']
      const itemLines = itemText.flatMap(
        (it) => doc.splitTextToSize(pdfSafe(it), ITEMS_W) as string[],
      )
      const noteLines = row.note
        ? (doc.splitTextToSize(pdfSafe(row.note), ITEMS_W) as string[])
        : []
      const lines = Math.max(nameLines.length, itemLines.length + noteLines.length, 1)
      const rowH = lines * 9.5 + 7
      const pageBefore = page
      needRoom(rowH + 4)
      if (page !== pageBefore) tableHead()

      /* Zebra striping — same read aid as the builder table. */
      if (rowNo % 2 === 0) {
        doc.setFillColor(245, 246, 250)
        doc.rect(MARGIN, y - 8, W - MARGIN * 2, lines * 9.5 + 5, 'F')
      }
      rowNo += 1

      const compliant = row.items.length === 0
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(nameLines, C_NAME, y)
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(...INK_SOFT)
      doc.text(pdfSafe(row.level || '—'), C_LEVEL, y)
      doc.setFont('helvetica', compliant ? 'normal' : 'bold')
      doc.setTextColor(...(compliant ? INK_SOFT : INK))
      doc.text(itemLines, C_ITEMS, y)
      if (noteLines.length) {
        doc.setFont('helvetica', 'italic')
        doc.setTextColor(...INK_SOFT)
        doc.text(noteLines, C_ITEMS, y + itemLines.length * 9.5)
      }
      y += lines * 9.5 + 3
      doc.setDrawColor(...LINE)
      doc.setLineWidth(0.3)
      doc.line(MARGIN, y, W - MARGIN, y)
      y += 10
    }
    y += 4
  }

  if (!input.groups.some((g) => g.rows.length)) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...INK_SOFT)
    doc.text(
      input.issuesOnly
        ? 'Nobody has open certification or compliance items.'
        : 'No tracked personnel.',
      MARGIN,
      y,
    )
    y += 20
  }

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
