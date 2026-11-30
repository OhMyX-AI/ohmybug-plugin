// Pure readers of what the OhMyBug MCP tools and status URL answer. Every
// reader returns undefined on a shape it does not know, and the caller then
// leaves the engine's own drawing alone: this mod renders, it never decides.

export const OMB_TOOL = /^mcp__.*ohmybug.*__(submit_review|get_findings|wait_review|confirm_findings)$/

export const toolKind = (tool: string): string | undefined => OMB_TOOL.exec(tool)?.[1]

/** The text an MCP result carries: a string, content blocks, or { content }. */
export function textOf(output: unknown): string | undefined {
  if (typeof output === 'string') return output
  const blocks = Array.isArray(output) ? output
    : output && typeof output === 'object' && Array.isArray((output as { content?: unknown }).content)
      ? (output as { content: unknown[] }).content : undefined
  if (!blocks) return undefined
  const text = blocks.map(b => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text'
    ? String((b as { text?: unknown }).text ?? '') : '')).join('')
  return text || undefined
}

export type Body = Record<string, unknown>

/** The JSON object an OhMyBug tool answered, or undefined. */
export function bodyOf(output: unknown): Body | undefined {
  const text = textOf(output)
  if (!text) return undefined
  try {
    const v: unknown = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Body) : undefined
  } catch {
    return undefined
  }
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
/** A hunt's label: a deep (full) stage first, then the stage-one mode the server echoes as hunt_mode (lite,
 * snap, fast), then a fast stage, else `otherwise`; a value outside those lists is never drawn. */
export const huntLabel = (body: Record<string, unknown>, otherwise: string): string => {
  const stage = str(body.mode), mode = str(body.hunt_mode)
  if (stage === 'full') return stage
  if (mode === 'lite' || mode === 'snap' || mode === 'fast') return mode
  return stage === 'fast' ? stage : otherwise
}
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** A bug species as the card draws it: the page link is built here from the slug — no URL from the server
 *  is ever drawn — and the name is the catalogue's own, checked against its pattern; one that does not match shows the slug. */
export type Species = { slug: string; name: string; url: string }
const SLUG = /^[a-z0-9-]{1,64}$/
const NAME = /^[A-Za-z0-9 ',-]{1,60}$/
export const BUGS = 'https://mcp.ohmybug.ai/bugs/'
export function speciesOf(v: unknown): Species | undefined {
  const o = v && typeof v === 'object' ? (v as Body) : undefined
  const slug = typeof o?.slug === 'string' && SLUG.test(o.slug) ? o.slug : undefined
  if (!slug) return undefined
  const name = typeof o?.name === 'string' && NAME.test(o.name) ? o.name : slug
  return { slug, name, url: BUGS + slug }
}

/** The first `n` UTF-16 units of `s`, never ending on half of a surrogate pair (an emoji cut in two draws a broken glyph). */
export const cut = (s: string, n: number): string => {
  const t = s.slice(0, n)
  return /[\uD800-\uDBFF]$/.test(t) ? t.slice(0, -1) : t
}

/** `read`: what a second read of the change said of the finding, the service's own sentence on one line, cut. `first`: the severity
 *  a finding delivered as low was first reported with. */
export type Finding = { id: string; severity: string; where: string; title: string; species?: Species; read?: string; first?: string }
const FIRST = ['critical', 'high', 'medium']

export function findingsOf(body: Body): Finding[] {
  const list = Array.isArray(body.findings) ? body.findings : []
  return list.flatMap(f => {
    if (!f || typeof f !== 'object') return []
    const o = f as Body
    const id = str(o.finding_id) ?? str(o.id)
    if (!id) return []
    const line = num(o.line)
    // The bug species the server filed against it.
    const species = speciesOf(o.species)
    const severity = (str(o.severity) ?? '?').toLowerCase()
    // A second read is one of the two the service names, with its sentence; any other shape is no read.
    const r = o.second_read && typeof o.second_read === 'object' ? (o.second_read as Body) : {}
    // Drawn on one line: runs of whitespace as one space, trimmed before the cut; a blank sentence is no read.
    const why = str(r.why)?.replace(/\s+/g, ' ').trim()
    const read = (r.says === 'likely_not_a_defect' || r.says === 'doubted') && why ? cut(why, 240) : undefined
    // The word is drawn from this list, never as sent, and only beside a low: it says what a low was before.
    const first = severity === 'low' ? FIRST.find(w => w === o.reported_severity) : undefined
    return [{ id, severity, title: str(o.title) ?? '',
      where: str(o.file) ? `${o.file}${line ? `:${line}` : ''}` : '',
      ...(species ? { species } : {}), ...(read ? { read } : {}), ...(first ? { first } : {}) }]
  })
}

/** The soft low classes `low_groups` collapses, in the order they are drawn; `other` is not here (its lows are drawn
 *  in full). A class name is drawn only from this list, never as the server sends it. */
const SOFT: readonly [string, string][] = [['style', 'style'], ['perf', 'perf'], ['dead_code', 'dead code'], ['defensive', 'defensive'], ['cleanup', 'cleanup']]
/** One line per soft class, in SOFT's order, each with the ids of `lows` the server put under it: an id is drawn once,
 *  under the first class that names it, and anything else is drawn in full. `lows` is the caller's to choose: the card
 *  passes the listed lows that carry no second read and no first-reported severity (those keep a row of their own). */
export function lowGroupsOf(body: Body, lows: ReadonlySet<string>): { label: string; ids: string[] }[] {
  const list = Array.isArray(body.low_groups) ? body.low_groups : []
  const taken = new Set<string>()
  return SOFT.flatMap(([key, label]) => {
    const ids = list.flatMap(g => {
      const o = g && typeof g === 'object' ? (g as Body) : {}
      return o.class === key && Array.isArray(o.finding_ids) ? o.finding_ids.flatMap(i => str(i) ?? []) : []
    }).filter(i => lows.has(i) && !taken.has(i) && taken.add(i))
    return ids.length ? [{ label, ids }] : []
  })
}

/** The groups a done answer sorts its findings into (`groups`), by token. A heading is drawn only from this list, never
 *  as the server sends it. */
const GROUPS: readonly [string, string][] = [['blocking', 'Blocking'], ['lows', 'Other lows'], ['tests', 'Tests to add'], ['known', 'Known'],
  ['answered', 'Answered before'], ['on_main', 'Outside the changed lines'], ['notes', 'Notes'], ['likely_not', 'Likely not defects']]
/** The groups of this answer in the order the server lists them, each with the ids of `listed` (the findings this
 *  answer lists) it names, or undefined when no entry names a listed finding (no groups to draw by). An id is drawn
 *  once, under the first group that names it; a group takes its place with its first id, and a token named again adds
 *  to it; a token off the list holds its ids and gives no group, so the card draws them after the groups. */
export function groupsOf(body: Body, listed: ReadonlySet<string>): { key: string; label: string; ids: string[] }[] | undefined {
  const list = Array.isArray(body.groups) ? body.groups : []
  const taken = new Set<string>()
  const out: { key: string; label: string; ids: string[] }[] = []
  for (const g of list) {
    const o = g && typeof g === 'object' ? (g as Body) : {}
    if (!Array.isArray(o.finding_ids)) continue
    // Claimed before the token is looked up: a token off the list holds its ids too, so no later group draws them.
    const ids = o.finding_ids.flatMap(i => str(i) ?? []).filter(i => listed.has(i) && !taken.has(i) && taken.add(i))
    const known = GROUPS.find(([key]) => key === o.group)
    if (!known || !ids.length) continue
    const first = out.find(x => x.key === known[0])
    if (first) first.ids.push(...ids)
    else out.push({ key: known[0], label: known[1], ids })
  }
  return taken.size ? out : undefined
}

/** What the review itself says, route aside: the findings card draws this. */
export function statusState(body: Body): 'running' | 'needs_files' | 'done' | 'failed' | undefined {
  const s = str(body.status)
  if (s === 'done' || s === 'failed') return s
  // Either flag means reviewers wait on files; the status word stays 'running'.
  if (body.files_requested === true || body.awaiting_client_files === true || s === 'needs_files') return 'needs_files'
  return s ? 'running' : undefined
}

/** The service route's order. The mod's own rule, not a promise of the service: a lower rank than the row holds is
 *  an older answer and is ignored. 4 is over (final, or closed by the mod itself). */
const RANK: Record<string, number> = { snap_running: 0, awaiting_verdicts: 1, pending: 2, continued: 3, final: 4 }
export const ROUTE_OVER = 4
export type RouteRead = { route?: number; state?: ReturnType<typeof statusState>; next?: string }

/** One answer about a hunt (a poll, an agent read, a confirm answer) against the route rank its row holds. No route
 *  ever named: the review's own status. A body that names no route keeps the held rank; a word the mod does not know
 *  is a route at the held rank, or at the lowest rank on a row that held none. A lower rank than the held one is an older answer: undefined, it moves nothing. While
 *  the route is open the state comes from the rank: verdicts owed (1) read as done, the rest as running, a file
 *  request wins; once over, the status decides. `next` is the review the hunt goes on as. */
export function routeRead(body: Body, held: number | undefined): RouteRead | undefined {
  const w = body.route_state
  const rank = w === undefined || w === null || w === '' ? held
    : typeof w === 'string' && Object.prototype.hasOwnProperty.call(RANK, w) ? RANK[w] : held ?? 0
  const s = statusState(body)
  if (rank === undefined) return { state: s }
  if (held !== undefined && rank < held) return undefined
  const state = rank === ROUTE_OVER || s === 'needs_files' ? s : rank === 1 ? 'done' : 'running'
  const c = rank === 3 ? str(body.continued_by) : undefined
  // An id starts with a letter, digit or underscore: `.` or `..` would walk the status URL's path.
  return { route: rank, state, next: c && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(c) ? c : undefined }
}

/** The merge gate's own words, when it refused a Bash call. Shown, never acted on. */
export function gateReason(text: string | undefined): string | undefined {
  const line = text?.split('\n').map(l => l.trim()).find(l => /^OhMyBug(?: gate)?: /.test(l))
  return line?.replace(/^OhMyBug(?: gate)?: /, '')
}

export const minutes = (ms: number): number => Math.max(0, Math.round(ms / 60000))

/** The confirm's catch: one line per species the answer carries, counted, in first-seen order. */
export function catchOf(body: Body): { species: Species; count: number }[] {
  const out = new Map<string, { species: Species; count: number }>()
  for (const s of Array.isArray(body.species) ? body.species : []) {
    const sp = speciesOf(s)
    if (sp) { const c = out.get(sp.slug); if (c) c.count++; else out.set(sp.slug, { species: sp, count: 1 }) }
  }
  return [...out.values()]
}

/** A pixel mascot: rows of '.' (clear), '#' (body, in `color`) and 'o' (eye). */
export type Sprite = { color: string; rows: string[] }
/** The hunt's one mascot, exactly as the server picked it: the plugin picks nothing itself. */
export type Mascot = Species & { isNew: boolean; caught: number; total: number; sprite: Sprite }

const HEX = /^#[0-9a-f]{6}$/i
const SPRITE_MAX = 24
/** A sprite the card can draw, or undefined: an even number of equal rows, at most 24 by 24, of the three cell kinds. */
export function spriteOf(v: unknown): Sprite | undefined {
  const o = v && typeof v === 'object' ? (v as Body) : undefined
  const color = str(o?.color)
  const rows = Array.isArray(o?.rows) ? (o!.rows as unknown[]) : undefined
  if (!color || !HEX.test(color) || !rows?.length || rows.length > SPRITE_MAX || rows.length % 2) return undefined
  const w = typeof rows[0] === 'string' ? rows[0].length : 0
  if (!w || w > SPRITE_MAX || !rows.every(r => typeof r === 'string' && r.length === w && /^[.#o]+$/.test(r))) return undefined
  return { color, rows: rows as string[] }
}

const whole = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined)
/** The server's `mascot` field, or undefined: the slug, `new`, the counts and the sprite must all read, or nothing is
 *  drawn; a name outside the pattern shows the slug, as everywhere else, and a `url` from the server is never used. */
export function mascotOf(body: Body): Mascot | undefined {
  const o = body.mascot && typeof body.mascot === 'object' ? (body.mascot as Body) : undefined
  const sp = speciesOf(o)
  const caught = whole(o?.caught), total = whole(o?.total)
  const sprite = spriteOf(o?.sprite)
  if (!o || !sp || caught === undefined || total === undefined || caught > total || typeof o.new !== 'boolean' || !sprite) return undefined
  return { ...sp, isNew: o.new, caught, total, sprite }
}

/** The terminal rows of a sprite, one per pair of its rows: per column, the upper and lower pixel's colour, or undefined when clear. */
export function halfBlocks(s: Sprite, eye = '#fafafa'): { top?: string; bottom?: string }[][] {
  const paint = (c: string | undefined) => (c === '#' ? s.color : c === 'o' ? eye : undefined)
  const out: { top?: string; bottom?: string }[][] = []
  for (let y = 0; y < s.rows.length; y += 2) out.push([...s.rows[y]].map((c, x) => ({ top: paint(c), bottom: paint(s.rows[y + 1][x]) })))
  return out
}
