import jsPDF from 'jspdf'

/**
 * Protocol-skills completion report — minimal-letterhead B&W PDF as a
 * CHECKLIST GRID: rows are people, columns are the level's skills,
 * a drawn check = verified, an empty box = outstanding. Read down a
 * column to see who owes a skill; across a row to see what one person
 * owes. Full-time sectioned by shift, part-time & volunteers at the
 * bottom; zebra banding; level blocks kept whole on a page (grids
 * taller than a page re-draw their headers after the break).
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

/** 'done' = verified · 'missing' = outstanding · 'na' = not in this
 *  person's scope (merged display levels can differ slightly). */
export type SkillCell = 'done' | 'missing' | 'na'

export interface SkillsMatrixRow {
  name: string
  cells: SkillCell[]
  done: number
  total: number
}

export interface SkillsMatrixBlock {
  label: string
  skills: string[] // short display names, column order
  rows: SkillsMatrixRow[]
}

export interface SkillsReportGroup {
  title: string
  levels: SkillsMatrixBlock[]
}

export interface SkillsReportPdfInput {
  campaignTitle: string
  dueBy: string | null
  incompleteOnly: boolean
  totals: { people: number; complete: number }
  groups: SkillsReportGroup[]
}

/** Shorten a checkoff title to a scannable column header: cut at the
 *  em-dash/colon qualifier, then clamp. "Cefazolin (Ancef) — mixing &
 *  administration" → "Cefazolin (Ancef)". */
export function shortSkillName(title: string): string {
  let t = title.split('—')[0].split(':')[0].trim()
  if (t.length > 22) t = `${t.slice(0, 20).trimEnd()}…`
  return t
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

  function newPage() {
    pageFooter()
    doc.addPage()
    page += 1
    pageHeader()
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
  y += 12
  /* Legend: the drawn marks, explained once. */
  drawCheck(MARGIN + 4, y - 3)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(...INK_SOFT)
  doc.text('verified', MARGIN + 12, y)
  drawBox(MARGIN + 52, y - 3)
  doc.text('outstanding', MARGIN + 62, y)
  y += 22

  /* ── Grid geometry ─────────────────────────────────────────────── */
  const NAME_W = 148
  const COUNT_W = 28
  const ROW_H = 17
  const HEADER_H = 74 // angled skill labels stay inside this zone
  const LIMIT = H - 56
  const PAGE_TOP = 104

  function drawCheck(cx: number, cy: number) {
    doc.setDrawColor(...BLACK)
    doc.setLineWidth(1.2)
    doc.line(cx - 3, cy, cx - 1, cy + 2.4)
    doc.line(cx - 1, cy + 2.4, cx + 3.4, cy - 3)
  }

  function drawBox(cx: number, cy: number) {
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.9)
    doc.rect(cx - 3.5, cy - 3.5, 7, 7)
  }

  function groupHeader(title: string, count: number, continued: boolean) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...BLACK)
    doc.text(
      pdfSafe(`${title.toUpperCase()}${continued ? '  — CONTINUED' : `  (${count})`}`),
      MARGIN,
      y,
      { charSpace: 0.6 },
    )
    y += 6
    doc.setDrawColor(...BLACK)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 14
  }

  /** The level label + angled skill-column headers. Returns column
   *  center x positions. */
  function matrixHeader(block: SkillsMatrixBlock): number[] {
    const n = block.skills.length
    const colW = (CONTENT_W - NAME_W - COUNT_W) / Math.max(n, 1)
    const centers = block.skills.map((_, i) => MARGIN + NAME_W + colW * i + colW / 2)

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(pdfSafe(block.label.toUpperCase()), MARGIN, y + HEADER_H - 4, { charSpace: 0.8 })

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK)
    block.skills.forEach((s, i) => {
      /* Angled up from the column base so long names clear each other. */
      doc.text(pdfSafe(s), centers[i] - 2, y + HEADER_H - 8, { angle: 58 })
    })
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6.5)
    doc.setTextColor(...INK_SOFT)
    doc.text('DONE', W - MARGIN - COUNT_W / 2, y + HEADER_H - 4, { align: 'center', charSpace: 0.4 })

    y += HEADER_H
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.6)
    doc.line(MARGIN, y - 1, W - MARGIN, y - 1)
    y += 3
    return centers
  }

  function matrixRows(block: SkillsMatrixBlock, centers: number[], g: SkillsReportGroup, groupRows: number) {
    block.rows.forEach((r, i) => {
      if (y + ROW_H > LIMIT) {
        newPage()
        groupHeader(g.title, groupRows, true)
        centers = matrixHeader({ ...block, label: `${block.label} — continued` })
      }
      const top = y - 3
      if (i % 2 === 0) {
        doc.setFillColor(242, 240, 234)
        doc.rect(MARGIN - 4, top, CONTENT_W + 8, ROW_H, 'F')
      }
      const mid = top + ROW_H / 2
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(pdfSafe(r.name), MARGIN + 2, mid + 3, { maxWidth: NAME_W - 10 })
      r.cells.forEach((c, k) => {
        if (c === 'done') drawCheck(centers[k], mid)
        else if (c === 'missing') drawBox(centers[k], mid)
        else {
          doc.setFont('helvetica', 'normal')
          doc.setFontSize(8)
          doc.setTextColor(...INK_SOFT)
          doc.text('–', centers[k], mid + 2.5, { align: 'center' })
        }
      })
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(...INK_SOFT)
      doc.text(`${r.done}/${r.total}`, W - MARGIN - COUNT_W / 2, mid + 2.5, { align: 'center' })
      y += ROW_H
    })
  }

  for (const g of input.groups) {
    const groupRows = g.levels.reduce((n, l) => n + l.rows.length, 0)
    if (groupRows === 0) continue
    const blocks = g.levels.filter((l) => l.rows.length > 0)

    /* Group header never orphaned: needs its first grid header and a
       couple of rows beneath it. */
    const firstNeed = 26 + HEADER_H + Math.min(blocks[0].rows.length, 2) * ROW_H
    if (y + firstNeed > LIMIT) newPage()
    groupHeader(g.title, groupRows, false)

    blocks.forEach((block, bi) => {
      const blockH = HEADER_H + 4 + block.rows.length * ROW_H
      /* Keep a level grid whole when it fits on one page. */
      if (y + blockH > LIMIT && blockH < LIMIT - PAGE_TOP) {
        newPage()
        groupHeader(g.title, groupRows, true)
      }
      const centers = matrixHeader(block)
      matrixRows(block, centers, g, groupRows)
      if (bi < blocks.length - 1) y += 16
    })
    y += 18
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
