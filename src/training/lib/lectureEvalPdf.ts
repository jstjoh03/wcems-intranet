// Lecture (CE) evaluation PDF generator.
//
// AHA card-class evals get a fillable-PDF template per discipline
// (BLS/ACLS/PALS). Lectures don't have an AHA template — so we render
// our own form from the answers payload that buildLectureSubmissionPayload
// produced. Output mirrors the question order students saw on the public
// form so the record file is recognizable to anyone who took the eval.
//
// ANONYMOUS by design (Justin, 2026-12-01): evaluations are reported
// without the respondent's identity — the name/email stay ONLY in the
// compliance record (archive path + export filename), never printed on
// the document. Letterhead matches the board-report / compliance PDFs.

import jsPDF from 'jspdf'
import { LIKERT5_LABELS } from './ahaEval'

interface LectureEvalMeta {
  lectureTitle: string
  classDate: string
  dshsContentArea: string
  location: string
  primaryInstructorName: string
  hoursAwarded: string
}

/** Field map driven by the keys that buildLectureSubmissionPayload writes.
 *  Keep these in lockstep with src/lib/lectureEval.ts. */
const LIKERT_QUESTIONS: Array<{ key: string; text: string }> = [
  {
    key: 'Q1_Satisfaction',
    text: '1. Overall, I was satisfied with this lecture.',
  },
  {
    key: 'Q2_KnowledgeGain',
    text: '2. The content increased my knowledge and/or clinical skills.',
  },
  {
    key: 'Q3_Unbiased',
    text: '3. The content was evidence-based, current, and free of commercial bias.',
  },
  {
    key: 'Q4_DshsRelevant',
    text: '4. The content was relevant to my practice as an EMS provider.',
  },
]

const YESNO_QUESTION = {
  key: 'Q5_PracticeImpacted',
  text: '5. My practice will change as a result of something I learned in this lecture.',
}

const FREE_TEXT_QUESTIONS: Array<{ key: string; text: string }> = [
  { key: 'Q8_MostValuable', text: 'What did you find most valuable? (optional)' },
  { key: 'Q7_Suggestions', text: 'Suggestions for improving this lecture (optional)' },
]

function likertLabel(raw: string | undefined): string {
  if (!raw) return '—'
  return LIKERT5_LABELS[String(raw).trim()] || String(raw)
}
function yesNoLabel(raw: string | undefined): string {
  if (!raw) return '—'
  const v = String(raw).trim().toLowerCase()
  if (v === 'yes' || v === '5' || v === 'true') return 'Yes'
  if (v === 'no' || v === '1' || v === 'false') return 'No'
  return raw
}
function fmtDate(d: string): string {
  if (!d) return ''
  try {
    const [y, m, day] = d.split('T')[0].split('-').map(Number)
    return new Date(y, m - 1, day).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
  } catch {
    return d
  }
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

function pdfSafe(s: string): string {
  return s
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/→/g, '->')
    .replace(/[−]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[^ -ÿ–—‘’“”•·…]/g, '')
}

export async function generateLectureEvalPdf(
  answers: Record<string, string>,
  meta: LectureEvalMeta,
): Promise<Uint8Array> {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const MARGIN = 52

  const crest = await loadImageAsBase64(`${window.location.origin}/wcems-patch-bw.jpg`)
  const CREST_W = 40
  const CREST_H = CREST_W * (280 / 262)

  /* Session titles arrive as "Lecture - <name> - YYYY-MM-DD"; the page
   *  already says LECTURE EVALUATION and the box has a DATE cell, so
   *  both the prefix and the date suffix are stripped for display. */
  const rawTitle =
    meta.lectureTitle || String(answers.Title || '').trim() || 'CE Lecture'
  const lectureTitle =
    rawTitle
      .replace(/^lecture\s*[-–:]\s*/i, '')
      .replace(/\s*[-–]\s*\d{4}-\d{2}-\d{2}\s*$/, '')
      .trim() || rawTitle
  const dshs =
    String(answers.DshsContentArea || '').trim() || meta.dshsContentArea || ''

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
    doc.text('TRAINING AND EDUCATION', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    doc.text('Continuing education — lecture evaluation', W - MARGIN, top + 23, { align: 'right' })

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
    doc.text('Waller County EMS  ·  Training and Education', MARGIN, H - 30)
    const generated = new Date().toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    })
    doc.text(pdfSafe(`Generated ${generated}  ·  page ${page}`), W - MARGIN, H - 30, {
      align: 'right',
    })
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
  doc.text('LECTURE EVALUATION', MARGIN, y, { charSpace: 0.6 })
  y += 18

  /* Course header — one boxed grid (the month-summary block language):
   *  the lecture title across the top, the facts as cells beneath.
   *  Compact on purpose (Justin, 2026-12-01: no one-thing-per-line). */
  const PAD = 12
  const innerW = W - MARGIN * 2 - PAD * 2
  const titleLines = doc.splitTextToSize(pdfSafe(lectureTitle), innerW) as string[]
  const cells: Array<[string, string]> = [
    ['DATE', fmtDate(meta.classDate) || '—'],
    ['LOCATION', meta.location || '—'],
    ['INSTRUCTOR', meta.primaryInstructorName || '—'],
    ['DSHS CONTENT AREA', dshs || '—'],
    ['CONTACT HOURS', meta.hoursAwarded || '—'],
  ]
  const cellW = innerW / cells.length
  doc.setFontSize(8.5)
  let cellLinesMax = 1
  const cellLines = cells.map(([, v]) => {
    const ls = doc.splitTextToSize(pdfSafe(v), cellW - 10) as string[]
    cellLinesMax = Math.max(cellLinesMax, ls.length)
    return ls
  })
  const boxH = 14 + titleLines.length * 12 + 8 + 9 + cellLinesMax * 10 + 12
  needRoom(boxH + 10)
  doc.setDrawColor(...BLACK)
  doc.setLineWidth(1)
  doc.rect(MARGIN, y, W - MARGIN * 2, boxH)
  let by = y + 16
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10.5)
  doc.setTextColor(...BLACK)
  doc.text(titleLines, MARGIN + PAD, by)
  by += titleLines.length * 12 + 10
  cells.forEach(([label], i) => {
    const cx = MARGIN + PAD + cellW * i
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(label, cx, by, { charSpace: 0.5 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...INK)
    doc.text(cellLines[i], cx, by + 10)
  })
  y += boxH + 12

  /* Anonymity notice — the identity lives only in the compliance
   *  record, never on the document. */
  needRoom(16)
  doc.setFont('helvetica', 'italic')
  doc.setFontSize(7.5)
  doc.setTextColor(...INK_SOFT)
  doc.text(
    'Submitted anonymously — respondent identity is retained separately in the CE compliance record.',
    MARGIN,
    y,
  )
  y += 20

  /* Responses */
  function sectionHead(label: string) {
    needRoom(26)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text(label, MARGIN, y, { charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...BLACK)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 14
  }

  /* Short answers sit ON the question's line, right-aligned — one row
   *  per question, like the board-report table. Long (free-text)
   *  answers fall back to a block under the question. */
  const ANSWER_W = 110
  function writeQA(q: string, a: string) {
    const answer = pdfSafe(a || '—')
    const inline = doc.getTextWidth(answer) <= ANSWER_W
    const qW = W - MARGIN * 2 - (inline ? ANSWER_W + 14 : 0)
    const qLines = doc.splitTextToSize(pdfSafe(q), qW) as string[]
    if (inline) {
      needRoom(qLines.length * 11 + 10)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(qLines, MARGIN, y)
      doc.setFont('helvetica', 'bold')
      doc.setTextColor(...BLACK)
      doc.text(answer, W - MARGIN, y, { align: 'right' })
      y += qLines.length * 11 - 4
    } else {
      const aLines = doc.splitTextToSize(answer, W - MARGIN * 2 - 14) as string[]
      needRoom(qLines.length * 11 + aLines.length * 11 + 12)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(qLines, MARGIN, y)
      y += qLines.length * 11 + 1
      doc.setFont('helvetica', 'bold')
      doc.setTextColor(...BLACK)
      doc.text(aLines, MARGIN + 14, y)
      y += aLines.length * 11 - 4
    }
    y += 6
    doc.setDrawColor(...LINE)
    doc.setLineWidth(0.3)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  sectionHead('RESPONSES')
  for (const q of LIKERT_QUESTIONS) {
    writeQA(q.text, likertLabel(answers[q.key]))
  }
  writeQA(YESNO_QUESTION.text, yesNoLabel(answers[YESNO_QUESTION.key]))

  /* Instructor ratings (up to 4 in payload) */
  let firstInst = true
  for (let i = 1; i <= 4; i++) {
    const name = answers[`Q6_Inst${i}_Name`] || answers[`Q6_Instructor${i}_Name`] || ''
    const rating =
      answers[`Q6_Inst${i}_Rating`] ||
      answers[`Q6_Instructor${i}_Rating`] ||
      ''
    if (!name && !rating) continue
    if (firstInst) {
      y += 6
      sectionHead('INSTRUCTOR RATINGS')
      firstInst = false
    }
    writeQA(
      `${name || `Instructor ${i}`} presented the material clearly and effectively.`,
      likertLabel(rating),
    )
  }

  /* Free text */
  let firstFree = true
  for (const q of FREE_TEXT_QUESTIONS) {
    const v = String(answers[q.key] || '').trim()
    if (!v) continue
    if (firstFree) {
      y += 6
      sectionHead('COMMENTS')
      firstFree = false
    }
    writeQA(q.text, v)
  }

  pageFooter()
  return new Uint8Array(doc.output('arraybuffer') as ArrayBuffer)
}
