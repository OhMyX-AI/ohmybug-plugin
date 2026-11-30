import { tagged } from './register'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const SUBMIT = 'mcp__plugin_bughunter_ohmybug__submit_review'
const GET = 'mcp__plugin_bughunter_ohmybug__get_findings'
const WAIT = 'mcp__plugin_bughunter_ohmybug__wait_review'
const VIEW = { scroll: { top: 0, bodyRows: 10 }, view: {} }

/** The texts a component draws, as the person would read them. */
async function drawn($: Dollar, component: string, props: Record<string, unknown>, requestId = 'x') {
  const ui = await $.ui.mount({ plugin: 'bughunter', surface: 'terminal', component, requestId, props } as never)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
  await ui.unmount()
  return texts
}
const BAND = { plugin: 'bughunter', surface: 'terminal', component: 'AbovePrompt', requestId: 'x',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100, ...VIEW } }
const band = ($: Dollar) => drawn($, 'AbovePrompt', BAND.props)
/** The keys of the Buttons the band draws. */
async function buttons($: Dollar) {
  const ui = await $.ui.mount(BAND as never)
  const keys = (await ui.findAll({ type: 'Button' })).map(b => String(b.key))
  await ui.unmount()
  return keys
}
async function press($: Dollar, key: string) {
  const ui = await $.ui.mount(BAND as never)
  await ui.press({ key })
  await ui.unmount()
}
const pane = ($: Dollar) => drawn($, 'Pane', { title: 'OhMyBug hunts', isFocused: false, bodyColumns: 60, placement: 'dock', ...VIEW }, 'bughunter-hunts')

const submitted = JSON.stringify({ review_id: 'rev_1', status: 'running', mode: 'fast',
  status_url: 'https://status.test/r/rev_1/status', recent_median_minutes: 38 })
const done = JSON.stringify({ review_id: 'rev_1', status: 'done', mode: 'fast', next_step: 'Verify each finding.',
  findings: [
    { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 3, title: 'Log line leaks the email domain' },
    { finding_id: 'f_1', severity: 'high', file: 'billing/refund.ts', line: 88, title: 'Refund retried twice on timeout' },
  ] })

/** The world beneath the plugin: a status URL, the toasts, the status line, the prompts it queues. */
/** What every test needs beneath the plugin: a session to start in, a command table, a drawing. */
let sessionNow = 's1'
function engine(on: On) {
  sessionNow = 's1'
  on('session.id', async () => ({ value: sessionNow }) as never)
  on('session.start', async ($, e) => ({ cwd: e.cwd }))
  on('session.cwd', async () => ({ value: '/repo' }) as never)
  on('command.register', async () => ({ value: undefined }) as never)
  on('turn.complete', async ($, e) => ({ text: e.answer }))
  on('turn.start', async () => ({ turnId: 't1' }) as never)
  on('ui.render', async ($, e) => { const { Text } = $.ui.resolve(e); return Text({ children: 'engine drawing' } as never) })
}

/** What a POST answers in `world` (the deep offer's buttons): a status and a body, or null for no answer at all. */
const GONE = '<404>'
let postReply: (url: string) => { status: number; text: string } | null | 'hang' = () => ({ status: 404, text: '{}' })
function world(on: On, status: string | null | string[] | (() => Promise<string>)) {
  postReply = () => ({ status: 404, text: '{}' })
  const replies = Array.isArray(status) ? [...status] : null
  const seen = { toasts: [] as string[], status: [] as (string | undefined)[], prompts: [] as string[], urls: [] as string[],
    posts: [] as { url: string; press?: string }[] }
  engine(on)
  const statusReply = async (url: string) => {
    seen.urls.push(url)
    if (status === null) return { deny: 'refused by policy' } as never
    const text = typeof status === 'function' ? await status() : replies ? (replies.length > 1 ? replies.shift()! : replies[0]!) : status
    // GONE: the status door answers 404 (the review is gone).
    return { value: text === GONE ? { status: 404, ok: false, headers: {}, text: '{}' } : { status: 200, ok: true, headers: {}, text } } as never
  }
  on('http.fetch', async ($, e) => {
    const { url, init } = e as { url?: unknown; init?: { method?: string; headers?: Record<string, string> } }
    if (init?.method !== 'POST') return statusReply(String(url))
    seen.posts.push({ url: String(url), press: init.headers?.['x-ohmybug-press'] })
    const r = postReply(String(url))
    if (r === 'hang') return new Promise(() => {}) as never
    if (r === null) return { deny: 'refused by policy' } as never
    return { value: { status: r.status, ok: r.status >= 200 && r.status < 300, headers: {}, text: r.text } } as never
  })
  on('ui.toast', async ($, e) => { seen.toasts.push(e.text); return { value: undefined } as never })
  on('ui.status', async ($, e) => { seen.status.push(e.text); return { value: undefined } as never })
  on('prompt.submit', async ($, e) => { seen.prompts.push(e.text); return { text: e.text } })
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: submitted }))
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: done }))
  return seen
}

test('a hunt that finishes raises a toast and a band, and starts no turn by itself', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2, next_poll_after_s: 60 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT, meta: { repo: 'o/r', ref: 'abc', base_branch: 'main' } } as never)
  expect(seen.status.at(-1)).toMatch(/bughunt fast 0\/~38 min/)

  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).toContain('rev_1 is done · 2 findings')
  expect(await band($)).toContain('Hunt rev_1 is done · 2 findings.')
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
  // Without OHMYBUG_AUTO_RESUME nothing is sent, not even when a turn ends idle.
  await drawn($, 'PromptHint', { isDraft: false, isWorking: false, hint: '' })
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(seen.prompts).toHaveLength(0)
})

// The stage-one mode the server echoes, else the stage, else fast; a deep (full) answer stays full; nothing else is drawn.
for (const [mode, hunt_mode, label] of [['fast', 'lite', 'lite'], ['fast', 'snap', 'snap'], ['fast', 'x\u001b[2J', 'fast'],
  ['x\u001b[2J', undefined, 'fast'], ['full', 'lite', 'full']] as const) {
  test(`a submit answer with mode ${JSON.stringify(mode)} and hunt_mode ${JSON.stringify(hunt_mode)} reads "bughunt ${label}" on the status line`, async ($, on) => {
    mock.clock(on)
    mock.store(on)
    mock.env(on, {})
    const status: (string | undefined)[] = []
    engine(on)
    on('http.fetch', async () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ status: 'running', next_poll_after_s: 60 }) } }) as never)
    on('ui.status', async ($, e) => { status.push(e.text); return { value: undefined } as never })
    on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: JSON.stringify({ review_id: 'rev_m', status: 'running',
      mode, hunt_mode, status_url: 'https://status.test/r/rev_m/status', recent_median_minutes: 3 }) }))
    await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
    await $.tool.call({ tool: SUBMIT, meta: { repo: 'o/r', ref: 'abc', base_branch: 'main' } } as never)
    expect(status.at(-1)).toMatch(new RegExp(`^bughunt ${label} 0/~3 min`))
  })
}

// The service route: a routed step 1 says `done` before the hunt is over. The row stays running through `pending`
// (no done toast), then follows `continued_by` to the child's own status page, one hunt to the person, and the
// child's `done` is the one announced.
test('a routed step 1 stays running until it continues, then the row follows the child to its end', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, [
    JSON.stringify({ status: 'done', route_state: 'pending', final: false, next_poll_after_s: 60 }),
    JSON.stringify({ status: 'done', route_state: 'continued', continued_by: 'rev_c', final: false, next_poll_after_s: 60 }),
    JSON.stringify({ status: 'done', findings: 1, next_poll_after_s: 60 }),
  ])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT, meta: { repo: 'o/r', ref: 'abc', base_branch: 'main' } } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).not.toContain('is done')
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
  expect(seen.toasts.join('\n')).not.toContain('rev_1 is done')
  expect(seen.toasts.join('\n')).toContain('rev_c is done')
})

// The agent's own reads of a routed step 1: while the route is open the deep offer waits, a confirm keeps the row
// polled (the service decides after the verdicts), and a `continued` read moves the row to the child's page.
test('a routed step 1 read by the agent: no deep offer while open, polled after the confirm, followed when continued', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const reads = [findingsWith({ route_state: 'awaiting_verdicts', final: false, deep_offer: { pitch: 'Go deep.' } }),
    findingsWith({ route_state: 'continued', continued_by: 'rev_c', final: false })]
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: reads.shift()! }))
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] },
    text: JSON.stringify({ review_id: 'rev_1', confirmed: 2, route_state: 'pending', final: false }) }))
  const seen = world(on, JSON.stringify({ status: 'done', route_state: 'pending', final: false, next_poll_after_s: 60 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await buttons($)).not.toContain('deep-yes')
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  const polls = seen.urls.length
  await clock.advance(75_000)
  expect(seen.urls.length, 'the confirmed step 1 is polled again').toBeGreaterThan(polls)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_1/status?w=mod')
  expect(seen.toasts.join('\n')).not.toContain('is done')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

// The service waits for step 1's verdicts: that is news (the agent owes them), the card shows the findings to judge,
// and after the confirm the row is polled on without a second "done" when the route ends final.
test('a routed step 1 awaiting verdicts is announced, its card shows the findings, and its final end is no news', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] },
    text: JSON.stringify({ review_id: 'rev_1', confirmed: 2, route_state: 'pending', final: false }) }))
  const seen = world(on, [JSON.stringify({ status: 'done', findings: 2, route_state: 'awaiting_verdicts', final: false, next_poll_after_s: 60 }),
    JSON.stringify({ status: 'done', findings: 2, route_state: 'final', final: true, next_poll_after_s: 60 })])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).toContain('rev_1 waits for your verdicts · 2 findings')
  expect(seen.toasts.join('\n')).not.toContain('rev_1 is done')
  const card = await drawn($, 'ToolResult', { tool_use_id: 'g1', tool: GET, isErrored: false,
    output: findingsWith({ route_state: 'awaiting_verdicts', final: false }) }, 'g1')
  expect(card).toContain('Refund retried twice on timeout')
  // ...and so does the card of a step 1 the service is still deciding on: the findings are the review's.
  expect(await drawn($, 'ToolResult', { tool_use_id: 'g2', tool: GET, isErrored: false,
    output: findingsWith({ route_state: 'pending', final: false }) }, 'g2')).toContain('Refund retried twice on timeout')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  const toasts = seen.toasts.length
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.urls.length, 'the confirmed step 1 is polled on').toBeGreaterThan(1)
  expect(seen.toasts.length, 'a final end after the verdicts is no news').toBe(toasts)
})

// The confirm answer itself can name the child: the row follows it at once.
test('a confirm answer that names the child moves the row to it', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] },
    text: JSON.stringify({ review_id: 'rev_1', confirmed: 0, route_state: 'continued', continued_by: 'rev_c', final: false }) }))
  const seen = world(on, JSON.stringify({ status: 'running', next_poll_after_s: 60 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  await clock.advance(15_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

// A child the row cannot reach (no /r/<id>/ in its status URL to rewrite) is not followed: the row keeps polling
// step 1 at the server's cadence, never on every tick.
test('a continued step 1 whose status URL cannot be rewritten keeps its cadence', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] },
    text: JSON.stringify({ review_id: 'rev_1', status: 'running', mode: 'fast', status_url: 'https://status.test/status?id=rev_1' }) }))
  const seen = world(on, JSON.stringify({ status: 'done', route_state: 'continued', continued_by: 'rev_c', final: false, next_poll_after_s: 120 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  // One poll at 60 s, the next one 120 s later: the 15-second ticks in between fetch nothing.
  await clock.advance(135_000)
  expect(seen.urls.length, 'no poll before next_poll_after_s').toBe(1)
  expect(seen.urls.every(u => u.startsWith('https://status.test/status?id=rev_1'))).toBe(true)
})

// --- the routed row, cell by cell (the table: row state x answer x staleness) --------------------------------------
/** A routed step 1's status body (or read answer) at a route state. */
const R = (rs: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ review_id: 'rev_1', status: 'done', findings: 2, route_state: rs, final: rs === 'final', next_poll_after_s: 60, ...extra })
/** The agent's get_findings answers, in order; the last one repeats. */
function reads(on: On, answers: string[]) {
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: answers.length > 1 ? answers.shift()! : answers[0]! }))
}
function confirms(on: On, answer: Record<string, unknown>) {
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] }, text: JSON.stringify({ review_id: 'rev_1', confirmed: 2, ...answer }) }))
}
const verdictsLine = async ($: Dollar) => {
  const { sections } = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  return sections.filter(x => x.id === 'bughunter:next-step').map(x => x.text).join('\n')
}
async function routedStart($: Dollar, on: On, polls: string[] | (() => Promise<string>)) {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('prompt.compose', async () => ({ sections: [] }))
  const seen = world(on, polls)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  return { clock, seen }
}
const toastsOf = (seen: { toasts: string[] }) => seen.toasts.join('\n')

test('route: a step 1 the agent read at awaiting_verdicts is still polled and follows the child', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('continued', { continued_by: 'rev_c' })])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
  expect(toastsOf(seen)).not.toContain('rev_1')
})

test('route: a read step 1 that ends final is silent, polled no more, and still asks for its verdicts', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  const { clock, seen } = await routedStart($, on, [R('final')])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  const polls = seen.urls.length
  await clock.advance(150_000)
  expect(seen.urls.length).toBe(polls)
  expect(seen.toasts).toHaveLength(0)
  expect(await verdictsLine($)).toContain('confirm_findings for rev_1')
})

test('route: an announced, unread step 1 follows the child; its band goes', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('continued', { continued_by: 'rev_c' })])
  await clock.advance(75_000)
  expect(toastsOf(seen)).toContain('rev_1 waits for your verdicts')
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
  expect(await band($)).not.toContain('rev_1')
})

test('route: awaiting_verdicts then pending is announced once and polled on', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('pending')])
  await clock.advance(75_000)
  await clock.advance(75_000)
  const polls = seen.urls.length
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(1)
  expect(await band($)).not.toContain('rev_1')
  expect(seen.urls.length).toBeGreaterThan(polls)
})

test('route: awaiting_verdicts then final is one toast, then the slow clock', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('final')])
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(1)
  expect(await pane($)).toContain('not read yet')
  const polls = seen.urls.length
  await clock.advance(225_000)
  expect(seen.urls.length, 'unread and over: only the slow 240 s re-read').toBeLessThanOrEqual(polls + 1)
})

// The race: a body fetched before the confirm lands after it. It is older than the rank the confirm
// wrote, so it moves nothing, and the row goes on to the child.
test('route: an awaiting_verdicts body that lands after the confirm is stale and moves nothing', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  confirms(on, { route_state: 'pending', final: false })
  let n = 0
  const { clock, seen } = await routedStart($, on, async () => {
    n += 1
    if (n === 1) return R('awaiting_verdicts')
    if (n === 2) { await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never); return R('awaiting_verdicts') }
    return n === 3 ? R('pending') : R('continued', { continued_by: 'rev_c' })
  })
  await clock.advance(75_000)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  expect(await verdictsLine($), 'judged: no verdict line').not.toContain('confirm_findings for rev_1')
  const after = seen.urls.length
  await clock.advance(15_000)
  expect(seen.urls.length, 'the stale body set the server cadence, not every tick').toBe(after)
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

test('route: pending then final with nothing to judge is announced once as done', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('pending', { findings: 0 }), R('final', { findings: 0 })])
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(0)
  await clock.advance(75_000)
  expect(seen.toasts).toEqual(['OhMyBug: Hunt rev_1 is done · 0 findings.'])
})

test('route: a failed step 1 with an open route is not a failure; it follows the child', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('pending', { status: 'failed' }), R('continued', { status: 'failed', continued_by: 'rev_c' })])
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(toastsOf(seen)).not.toContain('failed')
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

test('route: a failed step 1 that ends final is announced failed once', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('pending', { status: 'failed' }), R('final', { status: 'failed' })])
  await clock.advance(75_000)
  await clock.advance(75_000)
  const polls = seen.urls.length
  await clock.advance(150_000)
  expect(seen.toasts).toEqual(['OhMyBug: Hunt rev_1 failed.'])
  expect(seen.urls.length).toBe(polls)
})

// The child is a new review: its own done is news and its own verdicts are owed.
test('route: the followed child resets seen and judged', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false }), findingsWith({ review_id: 'rev_c' })])
  confirms(on, { route_state: 'pending', final: false })
  const { clock, seen } = await routedStart($, on, [R('continued', { continued_by: 'rev_c' }),
    JSON.stringify({ review_id: 'rev_c', status: 'done', findings: 1, next_poll_after_s: 60 })])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  await clock.advance(15_000)
  await clock.advance(75_000)
  expect(toastsOf(seen)).toContain('rev_c is done · 1 finding')
  await $.tool.call({ tool: GET, review_id: 'rev_c' } as never)
  expect(await verdictsLine($)).toContain('confirm_findings for rev_c')
})

test('route: a route word the mod does not know is not the end', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('deciding'), R('constructor'), R('final')])
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(0)
  await clock.advance(75_000)
  expect(toastsOf(seen)).toContain('rev_1 is done')
})

test('route: a body with no route_state on a routed row keeps its rank', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('snap_running', { status: 'running' }),
    JSON.stringify({ status: 'done', findings: 2, next_poll_after_s: 60 }), R('pending'), R('final')])
  for (let i = 0; i < 3; i++) await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(0)
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(1)
})

test('route: continued with no usable id keeps polling step 1; a read naming the child moves it', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false }), findingsWith({ route_state: 'continued', continued_by: 'rev_c', final: false })])
  const { clock, seen } = await routedStart($, on, [R('continued')])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(seen.urls.every(u => u.includes('/r/rev_1/'))).toBe(true)
  expect(seen.toasts).toHaveLength(0)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

test('route: a 404 closes a routed row for good', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  const { clock, seen } = await routedStart($, on, [GONE])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  await clock.advance(600_000)
  expect(seen.urls).toHaveLength(1)
  expect(seen.toasts).toHaveLength(0)
})

test('route: a confirm answer that says final closes the row', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  confirms(on, { route_state: 'final', final: true })
  const { clock, seen } = await routedStart($, on, [R('final')])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  await clock.advance(150_000)
  expect(seen.urls).toHaveLength(0)
  expect(await verdictsLine($)).not.toContain('rev_1')
  expect(seen.toasts).toHaveLength(0)
})

for (const [label, answer] of [['awaiting_verdicts', { route_state: 'awaiting_verdicts', final: false }], ['no route_state', {}]] as const) {
  test(`route: after a confirm that answers ${label} the row is still polled and follows the child`, async ($, on) => {
    reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
    confirms(on, answer)
    const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('continued', { continued_by: 'rev_c' })])
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
    await clock.advance(75_000)
    await clock.advance(75_000)
    expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
  })
}

test('route: a read at pending counts as read; the final after it is silent and asks for verdicts', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'pending', final: false })])
  const { clock, seen } = await routedStart($, on, [R('pending'), R('final')])
  await clock.advance(75_000)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(0)
  expect(await verdictsLine($)).toContain('confirm_findings for rev_1')
})

test('route: a file request older than the confirmed rank is stale', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  confirms(on, { route_state: 'pending', final: false })
  const { clock, seen } = await routedStart($, on, [R('snap_running', { status: 'running', files_requested: true })])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  await clock.advance(75_000)
  const polls = seen.urls.length
  await clock.advance(75_000)
  expect(toastsOf(seen)).not.toContain('asked for files')
  expect(seen.urls.length).toBeGreaterThan(polls)
})

test('route: a confirm on a row nobody read polls it at once', async ($, on) => {
  confirms(on, { route_state: 'pending', final: false })
  const { clock, seen } = await routedStart($, on, [R('pending')])
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  await clock.advance(15_000)
  expect(seen.urls).toHaveLength(1)
  expect(seen.toasts).toHaveLength(0)
})

// The service does not promise a route only moves up: the mod's own rule is that a lower rank than it holds is
// ignored, so the row keeps waiting and the higher rank still arrives. What the service does promise: continued only
// ever goes on to final.
test('route: an announced step 1 that the server says was read elsewhere settles, and still follows', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts'), R('awaiting_verdicts', { read_after_done: true }),
    R('continued', { continued_by: 'rev_c' })])
  await clock.advance(75_000)
  expect(await pane($)).toContain('not read yet')
  await clock.advance(75_000)
  expect(await pane($)).not.toContain('not read yet')
  expect(await band($)).not.toContain('rev_1')
  await clock.advance(75_000)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

test('route: a step 1 closed because its child is tracked already is polled no more', async ($, on) => {
  const submits = [JSON.stringify({ review_id: 'rev_c', status: 'running', mode: 'fast', status_url: 'https://status.test/r/rev_c/status' }), submitted]
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: submits.shift()! }))
  const { clock, seen } = await routedStart($, on, async () => {
    const step1 = seen.urls.filter(u => u.includes('/r/rev_1/')).length
    return step1 <= 1 ? R('pending') : R('continued', { continued_by: 'rev_c' })
  })
  await $.tool.call({ tool: SUBMIT } as never)
  for (let i = 0; i < 6; i++) await clock.advance(75_000)
  expect(seen.urls.filter(u => u.includes('/r/rev_1/')).length).toBe(2)
})

test('route: while verdicts are owed on a routed step 1 the status line and the next step say it waits for them', async ($, on) => {
  reads(on, [findingsWith({ route_state: 'awaiting_verdicts', final: false })])
  const { clock, seen } = await routedStart($, on, [R('awaiting_verdicts')])
  await clock.advance(75_000)
  expect(seen.status.at(-1)).toContain('rev_1 waits for verdicts')
  expect(seen.status.at(-1)).not.toContain('done')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  const told = await verdictsLine($)
  expect(told).toContain('OhMyBug hunt rev_1 waits for your verdicts. Next: verify each finding, then confirm_findings for rev_1.')
  expect(told).not.toContain('is done')
})

test('route: auto-resume on a routed step 1 asks for the verdicts, not for a finished hunt', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  const seen = world(on, [R('awaiting_verdicts')])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.prompts).toEqual(['The OhMyBug hunt rev_1 waits for your verdicts. Read it with get_findings (review_id rev_1), judge its findings with confirm_findings and continue the bughunter flow.'])
})

// Another chat stored a row for the child after this chat's last write: follow() judges against the store it just read.
test('route: a child another chat stored since this chat last wrote is not tracked twice', async ($, on) => {
  const clock = mock.clock(on)
  mock.env(on, {})
  readableStore(on)
  on('prompt.compose', async () => ({ sections: [] }))
  const seen = world(on, async () => {
    const hunts = stored.hunts as Record<string, unknown>[]
    if (!hunts.some(h => h.id === 'rev_c')) stored.hunts = [...hunts, { ...hunts[0], id: 'rev_c', statusUrl: 'https://status.test/r/rev_c/status', session: 'other', route: undefined }]
    return R('continued', { continued_by: 'rev_c' })
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  const ids = (stored.hunts as { id: string }[]).map(h => h.id)
  expect(ids.filter(id => id === 'rev_c')).toHaveLength(1)
  const polls = seen.urls.length
  await clock.advance(60_000)
  expect(seen.urls.length, 'the closed step 1 is not fetched on every tick').toBe(polls)
})

test('route: a lower rank than the row holds is ignored (the mod\'s rule, not a server promise)', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('pending'), R('awaiting_verdicts'), R('continued', { continued_by: 'rev_c' })])
  for (let i = 0; i < 3; i++) await clock.advance(75_000)
  expect(seen.toasts).toHaveLength(0)
  expect(seen.urls.at(-1)).toBe('https://status.test/r/rev_c/status?w=mod')
})

test('route: continued then final is accepted as the end', async ($, on) => {
  const { clock, seen } = await routedStart($, on, [R('continued'), R('final')])
  await clock.advance(75_000)
  await clock.advance(75_000)
  expect(toastsOf(seen)).toContain('rev_1 is done')
})

test('every status poll the mod makes names its waiter: w=mod, appended after any query the URL already has', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 0, next_poll_after_s: 60 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT, meta: { repo: 'o/r', ref: 'abc', base_branch: 'main' } } as never)
  await clock.advance(75_000)
  expect(seen.urls.length).toBeGreaterThan(0)
  for (const u of seen.urls) expect(u).toBe('https://status.test/r/rev_1/status?w=mod')
  expect(tagged('https://status.test/r/rev_1/status?t=1')).toBe('https://status.test/r/rev_1/status?t=1&w=mod')
})

test('a hunt another chat of the same repository started is not this chat\'s: no band, no toast, no status', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  // Positive control: the submitting chat is told.
  await clock.advance(75_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  // The same store and cwd, another chat.
  sessionNow = 's2'
  seen.toasts.length = 0
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await clock.advance(300_000)
  sessionNow = 's1'
  expect(await band($)).toBe('engine drawing')
  expect(seen.toasts).toEqual([])
  expect(seen.status.at(-1)).toBeUndefined()
})

test('a hunt that finishes mid-turn raises no band until the turn ends, and none if the agent read it meanwhile', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.turn.start({ prompt: 'x' } as never)
  await clock.advance(75_000)
  expect(await band($)).toBe('engine drawing')
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(await band($)).toContain('Hunt rev_1 is done')
  // Read by the agent in the next turn: the band is gone, nothing is re-raised.
  await $.turn.start({ prompt: 'y' } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'end_turn' } as never)
  expect(await band($)).toBe('engine drawing')
})

test('another chat of the same repository neither polls nor raises a band for a hunt that is still running', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2, next_poll_after_s: 30 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  // The second chat starts while the first chat's hunt is still running.
  sessionNow = 's2'
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  seen.toasts.length = 0
  await clock.advance(300_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't9', reason: 'end_turn' } as never)
  expect(seen.toasts, 'chat s2 polled and announced s1\'s hunt').toEqual([])
  expect(await band($)).toBe('engine drawing')
})

test('a file request the agent read itself mid-turn raises no band at the turn end', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const files = JSON.stringify({ status: 'running', files_requested: true, next_poll_after_s: 30 })
  world(on, files)
  on('tool.call', { tool: WAIT }, async () => ({ result: { content: [] }, text: JSON.stringify({ review_id: 'rev_1', ...JSON.parse(files) }) }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.turn.start({ prompt: 'x' } as never)
  await clock.advance(75_000)
  await $.tool.call({ tool: WAIT, review_id: 'rev_1' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(await band($)).toBe('engine drawing')
})

// #2343: the agent's watch wakes it on done, failed and needs_files, so a hunt band offers no choice; only money asks.
for (const [state, says] of [['done', 'Hunt rev_1 is done'], ['failed', 'Hunt rev_1 failed'], ['needs_files', 'Reviewers of hunt rev_1 asked for files']] as const) {
  test(`a ${state} hunt band says so and offers no button`, async ($, on) => {
    const clock = mock.clock(on)
    mock.store(on)
    mock.env(on, {})
    const seen = world(on, JSON.stringify(state === 'needs_files' ? { status: 'running', awaiting_client_files: true } : { status: state, findings: 2 }))
    await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
    await $.tool.call({ tool: SUBMIT } as never)
    await clock.advance(75_000)
    expect(await band($)).toContain(says)
    expect(await buttons($)).toEqual([])
    expect(seen.prompts).toHaveLength(0)
  })
}

// A file request wins over the service route: a routed step 1 whose reviewers ask for files is not "running".
test('a routed step 1 that asks for files raises the files band', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'running', route_state: 'snap_running', final: false, files_requested: true }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(await band($)).toContain('Reviewers of hunt rev_1 asked for files')
})

// The child is tracked already (its own submit): following would track one id twice. Step 1's row closes instead.
test('a continued step 1 whose child is tracked already closes instead of duplicating the child', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const submits = [JSON.stringify({ review_id: 'rev_c', status: 'running', mode: 'fast', status_url: 'https://status.test/r/rev_c/status' }), submitted]
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: submits.shift()! }))
  const seen = world(on, async () => JSON.stringify({ status: 'done', route_state: 'continued', continued_by: 'rev_c', final: false, next_poll_after_s: 60 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await clock.advance(75_000)
  const rows = (await pane($)).split('\n').filter(l => l.includes('rev_c'))
  expect(rows, (await pane($))).toHaveLength(1)
  expect(seen.urls.filter(u => u.includes('/r/rev_1/')).length, 'step 1 is polled no more once closed').toBe(1)
})

test('with OHMYBUG_AUTO_RESUME=1, a hunt parked behind a draft resumes when the person sends it: their turn does not take the band away', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await drawn($, 'PromptHint', { isDraft: true, isWorking: false, hint: '' })
  await clock.advance(75_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(seen.prompts).toHaveLength(0)
  await drawn($, 'PromptHint', { isDraft: false, isWorking: true, hint: '' })
  await $.turn.start({ prompt: 'the draft' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(seen.prompts).toEqual(['The OhMyBug hunt rev_1 is done. Read it with get_findings (review_id rev_1) and continue the bughunter flow.'])
})

test('a subagent\'s turn inside the main one leaves the hunt band; the person\'s next turn takes it', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await $.turn.start({ prompt: 'sub', agentId: 'a1' } as never)
  expect(await band($)).toContain('Hunt rev_1 is done')
  await $.turn.start({ prompt: 'next' } as never)
  expect(await band($)).toBe('engine drawing')
})

test('a merge refusal band goes when the next turn starts', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'running' }))
  on('tool.call', { tool: 'Bash' }, async () => ({ deny: RUNNING }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --squash' } as never)
  expect(await band($)).toContain('Merge blocked')
  await $.turn.start({ prompt: 'next' } as never)
  expect(await band($)).toBe('engine drawing')
})

test('a hunt band nobody reads goes when the next turn starts', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  await $.turn.start({ prompt: 'something else' } as never)
  expect(await band($)).toBe('engine drawing')
})

test('a hunt the agent has read since loses its band', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await band($)).toBe('engine drawing')
  expect(seen.prompts).toHaveLength(0)
})

test('with OHMYBUG_AUTO_RESUME=1, a finished hunt resumes an idle session with its id', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await drawn($, 'PromptHint', { isDraft: false, isWorking: false, hint: '' })
  await clock.advance(75_000)
  expect(seen.prompts.join('\n')).toContain('get_findings (review_id rev_1)')
})

test('without OHMYBUG_AUTO_RESUME an idle session gets no prompt when a hunt finishes', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await drawn($, 'PromptHint', { isDraft: false, isWorking: false, hint: '' })
  await clock.advance(75_000)
  expect(seen.prompts).toHaveLength(0)
})

test('a submit answered already_running keeps the one record and its start time', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  engine(on)
  on('ui.status', async () => ({ value: undefined }) as never)
  on('http.fetch', async () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ status: 'running' }) } }) as never)
  const replies = [submitted, JSON.stringify({ ...JSON.parse(submitted), already_running: true })]
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: replies.shift()! }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(5 * 60_000)
  await $.tool.call({ tool: SUBMIT } as never)
  const list = await pane($)
  expect(list.match(/rev_1/g)).toHaveLength(1)
  expect(list).toContain('5 min ago')
})

test('a file request that arrives mid-turn gets its band when the turn ends', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'running', files_requested: true, next_poll_after_s: 30 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.turn.start({ prompt: 'x' } as never)
  await clock.advance(75_000)
  expect(await band($)).toBe('engine drawing')
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(await band($)).toContain('asked for files')
})

test('a submit answered already_running by another chat\'s hunt is adopted by the chat that asked', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  engine(on)
  on('ui.status', async () => ({ value: undefined }) as never)
  on('http.fetch', async () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ status: 'running' }) } }) as never)
  const replies = [submitted, JSON.stringify({ ...JSON.parse(submitted), already_running: true })]
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: replies.shift()! }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  sessionNow = 's2'
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  expect(await pane($)).not.toContain('rev_1')
  await clock.advance(1000)
  await $.tool.call({ tool: SUBMIT } as never)
  sessionNow = 's1'
  expect(await pane($)).toContain('rev_1')
})

test('files served and the hunt running again is not announced as done', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, [JSON.stringify({ status: 'running', files_requested: true, next_poll_after_s: 30 }),
    JSON.stringify({ status: 'running', files_requested: false, next_poll_after_s: 30 })])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).toContain('asked for files')
  await clock.advance(45_000)
  expect(seen.toasts.join('\n')).not.toContain('is done')
})

test('a file request flagged only by awaiting_client_files is announced', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'running', awaiting_client_files: true }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).toContain('asked for files')
})

test('a hunt the agent read while the poll was in flight is not announced again', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, async () => {
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    return JSON.stringify({ status: 'done', findings: 2 })
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).not.toContain('is done')
  expect(await pane($)).not.toContain('not read yet')
})

test('a file request the agent read while the poll was in flight is not announced again', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const asked = JSON.stringify({ review_id: 'rev_1', status: 'running', files_requested: true })
  on('tool.call', { tool: WAIT }, async () => ({ result: { content: [] }, text: asked }))
  const seen = world(on, async () => {
    await $.tool.call({ tool: WAIT, review_id: 'rev_1' } as never)
    return asked
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.toasts.join('\n')).not.toContain('asked for files')
})

test('reading the result itself marks the hunt read', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  const list = await pane($)
  expect(list).toContain('2 found')
  expect(list).not.toContain('not read yet')
})

const RUNNING = 'OhMyBug: a hunt is RUNNING for this diff and has not returned yet. Poll get_findings until it says done, then merge.'
const UNHUNTED = 'OhMyBug: the current diff has not been hunted, or has CHANGED since the hunt (fixes count — re-hunt them).'

test('the gate\'s RUNNING refusal with a tracked open hunt says so and offers no button: the agent has the refusal (#2343)', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, JSON.stringify({ status: 'running' }))
  on('tool.call', { tool: 'Bash' }, async () => ({ deny: RUNNING }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --squash' } as never)
  expect(await band($)).toContain('Merge blocked: a hunt is RUNNING for this diff')
  expect(await buttons($)).toEqual([])
  expect(seen.prompts).toHaveLength(0)
})

test('a hunt that finishes mid-turn replaces the merge refusal that was waiting for it, at the turn end', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2, next_poll_after_s: 30 }))
  on('tool.call', { tool: 'Bash' }, async () => ({ deny: RUNNING }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.turn.start({ prompt: 'x' } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --squash' } as never)
  await clock.advance(75_000)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
})

for (const [kind, reason] of [['RUNNING', RUNNING], ['unhunted', UNHUNTED]] as const) {
  test(`a ${kind} gate refusal without a tracked hunt shows its text and no button`, async ($, on) => {
    mock.clock(on)
    mock.store(on)
    mock.env(on, {})
    const seen = world(on, JSON.stringify({ status: 'running' }))
    on('tool.call', { tool: 'Bash' }, async () => ({ deny: reason }))
    await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
    await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --squash' } as never)
    expect(await band($)).toContain(`Merge blocked: ${reason.replace('OhMyBug: ', '')}`)
    expect(await buttons($)).toEqual([])
    expect(seen.prompts).toHaveLength(0)
  })
}

test('a gate refusal after the tracked hunt finished offers no button', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, JSON.stringify({ status: 'done', findings: 2 }))
  on('tool.call', { tool: 'Bash' }, async () => ({ deny: UNHUNTED }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12' } as never)
  expect(await buttons($)).toEqual([])
})

const findingsWith = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(done), ...extra })

test('the deep hunt buttons come only with deep_offer, and Not now sends nothing', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const answers = [done, findingsWith({ deep_offer: { pitch: 'A deep hunt reads the whole repository.' } })]
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: answers.shift()! }))
  const seen = world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await buttons($)).not.toContain('deep-yes')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await band($)).toContain('Deep hunt offered for rev_1: A deep hunt reads the whole repository.')
  expect(await buttons($)).toEqual(['deep-yes', 'deep-no', 'deep-snooze'])
  // The offer waits for the person's answer: a new turn does not take it away (#2343).
  await $.turn.start({ prompt: 'x' } as never)
  expect(await buttons($)).toEqual(['deep-yes', 'deep-no', 'deep-snooze'])
  await press($, 'deep-no')
  expect(seen.prompts).toHaveLength(0)
  expect(await band($)).toBe('engine drawing')
})

test('the band names the offer price beside Run, past the 280-character cut, on a strong and a regular offer', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  // A pitch as long as the server's (#5371): the clean-pass lead alone is past 280 characters, and the price is the last sentence.
  const lead = 'Clean fast pass - that is real, but it only saw the diff and the files the reviewers asked for. The bugs that survive a diff review are the ones that live outside it: a caller three modules away that still passes the old shape, a config the change silently invalidated, an invariant two files hold together.'
  const price = 'It costs 12 USD, or 24 USD for a very wide change (one spread over many parts of the codebase), if your own agent confirms a real bug, or about an hour after the result if your agent leaves a medium or worse finding unrejected; $0 if every such finding is rejected as not a real bug.'
  const pitch = `${lead} The deep hunt pulls o/r in on the server side and reviews the change against the whole codebase; it takes longer than the fast hunt. ${price}`
  expect(pitch.indexOf(price)).toBeGreaterThan(280)
  // The offer's own `price`, strong and regular, then a short pitch that ends with its price; then an older server's offer.
  const answers = [findingsWith({ deep_offer: { pitch, price, strength: 'strong' } }), findingsWith({ deep_offer: { pitch, price, strength: 'regular' } }),
    findingsWith({ deep_offer: { pitch: 'Go deep. It costs 12 USD.', price: 'It costs 12 USD.', strength: 'regular' } }),
    findingsWith({ deep_offer: { pitch: 'Go deep.', strength: 'regular' } })]
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: answers.shift()! }))
  world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  for (const strong of [true, false]) {
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    const drawn = await band($)
    expect(drawn).toContain(`Deep hunt ${strong ? 'recommended' : 'offered'} for rev_1: Clean fast pass`)
    expect(drawn).toContain(price)
    expect(drawn.split(price)).toHaveLength(2)
    expect(await buttons($)).toEqual(['deep-yes', 'deep-no', 'deep-snooze'])
  }
  // A short pitch that ends with its price: the price is drawn once, on its own line.
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  const short = await band($)
  expect(short).toContain('Deep hunt offered for rev_1: Go deep.')
  expect(short.split('It costs 12 USD.')).toHaveLength(2)
  // An older server sends no `price`: the pitch alone, as before.
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  const old = await band($)
  expect(old).toContain('Deep hunt offered for rev_1: Go deep.')
  expect(old).not.toContain('It costs')
})

test('Run deep hunt sends the consent for the offered id', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: findingsWith({ deep_offer: { pitch: 'Go deep.' } }) }))
  const seen = world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await press($, 'deep-yes')
  expect(seen.prompts).toEqual(['Yes, run the deep hunt for rev_1.'])
})

test('Not today asks the agent for a one-day pause of the deep offer and clears the band', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: findingsWith({ deep_offer: { pitch: 'Go deep.' } }) }))
  const seen = world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  await press($, 'deep-snooze')
  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toContain('set_policy')
  expect(seen.prompts[0]).toContain('{"deep": 24}')
  expect(seen.prompts[0], 'Not today must not read as consent to the deep hunt').not.toMatch(/run the deep hunt/i)
  expect(await band($)).toBe('engine drawing')
})

test('a deep_offer for a hunt the mod does not track draws no band', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: findingsWith({ review_id: 'rev_x', deep_offer: { pitch: 'Go deep.' } }) }))
  world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_x' } as never)
  expect(await buttons($)).toEqual([])
})

// The deep offer's own buttons: one test per row of the press table (answer x the deep hunt's record x what is said).
const START = 'https://status.test/deep-offer/rev_1/' + 'a'.repeat(48) + '/start'
const SNOOZE = 'https://status.test/deep-offer/rev_1/' + 'a'.repeat(48) + '/snooze'
const withButtons = (extra: Record<string, unknown> = {}) => findingsWith({ deep_offer: { pitch: 'Go deep.', start_url: START, snooze_url: SNOOZE, ...extra } })
async function note($: Dollar) {
  const { sections } = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  return sections.filter(x => x.id === 'bughunter:next-step').map(x => x.text).join('\n')
}
/** A store the test reads back: the mod's hunts list as it saved it. */
let stored: Record<string, unknown> = {}
function readableStore(on: On) {
  stored = {}
  on('store.get', async ($, e) => ({ value: stored[(e as { key: string }).key] }) as never)
  on('store.set', async ($, e) => { const { key, value } = e as { key: string; value: unknown }; stored[key] = value; return { value: undefined } as never })
}
/** What the stubbed tools answer next: switched by a test after it started (hooks are registered before). */
const answer = { get: '', submit: '', status: '' }
/** A session with the fast hunt rev_1 tracked and its offer, with buttons, on the band. */
async function offered($: Dollar, on: On, offer = withButtons()) {
  const clock = mock.clock(on)
  readableStore(on)
  mock.env(on, {})
  answer.get = offer; answer.submit = submitted
  on('prompt.compose', async () => ({ sections: [] }))
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: answer.get }))
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: answer.submit }))
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] }, text: confirmed('rev_1') }))
  answer.status = JSON.stringify({ status: 'running' })
  const seen = world(on, async () => answer.status)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  return { seen, clock }
}
const started = (id: string, isNew = true) => ({ status: 200, text: JSON.stringify({ review_id: id, started: isNew, status_url: `https://status.test/r/${id}/status` }) })
const hunts = (_$?: Dollar) => (stored.hunts ?? []) as { id: string; mode: string; state: string; session?: string; cwd: string; pressed?: { parent: string }; startedAt: number }[]

test('Run deep hunt with a start URL posts it with the press header: no chat message, the band closes, the hunt is tracked and the agent told until it reads it', async ($, on) => {
  const { seen } = await offered($, on)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  expect(seen.posts).toEqual([{ url: START, press: '1' }])
  expect(seen.prompts).toEqual([])
  expect(await buttons($)).toEqual([])
  expect(seen.toasts.at(-1)).toBe('OhMyBug: deep hunt rev_deep1 started for rev_1.')
  const h = hunts($).find(x => x.id === 'rev_deep1')
  expect(h).toMatchObject({ mode: 'full', state: 'running', session: 's1', cwd: '/repo', pressed: { parent: 'rev_1' } })
  expect(await note($)).toContain('The person started OhMyBug deep hunt rev_deep1 from the offer button for rev_1')
  // Read to its end by the agent: the note goes.
  answer.get = JSON.stringify({ review_id: 'rev_deep1', status: 'done', mode: 'full', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_deep1' } as never)
  expect(await note($)).not.toContain('rev_deep1 from the offer button')
})

test('a pressed deep hunt is polled by the mod: nobody else watches it', async ($, on) => {
  const { seen, clock } = await offered($, on)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  seen.urls.length = 0
  await clock.advance(60_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't9', reason: 'end_turn' } as never)
  expect(seen.urls.some(u => u.startsWith('https://status.test/r/rev_deep1/status'))).toBe(true)
})

test('a stored record older than 6 hours does not count as tracked: the press tracks the hunt here', async ($, on) => {
  await offered($, on)
  const now = hunts($).find(x => x.id === 'rev_1')!.startedAt
  stored.hunts = [...hunts($), { id: 'rev_old', mode: 'fast', state: 'running', statusUrl: 'https://status.test/r/rev_old/status', cwd: '/repo',
    session: 's9', startedAt: now - 7 * 3600_000, seen: false, nextAt: now }]
  postReply = () => started('rev_old', false)
  await press($, 'deep-yes')
  // Older than the window: nobody tracks it any more, so this chat does, from the press.
  expect(hunts($).filter(h => h.id === 'rev_old')).toMatchObject([{ session: 's1', pressed: { parent: 'rev_1' }, startedAt: now }])
})

// Hunts shared between chats (one per-hunt write, and an owner change): one test per row of the table
// writer x who holds the record x what the other chat sees next.
const TURN = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't9', reason: 'end_turn' } as never
const theirs = (id: string, at: number, extra: Record<string, unknown> = {}) => ({ id, mode: 'fast', state: 'running',
  statusUrl: `https://status.test/r/${id}/status`, cwd: '/repo', session: 's9', startedAt: at, seen: false, nextAt: at, ...extra })
const t0 = () => hunts().find(x => x.id === 'rev_1')!.startedAt

test('a write here never undoes another chat\'s record written since: only the one hunt is written', async ($, on) => {
  await offered($, on)
  const other = theirs('rev_6', t0())
  stored.hunts = [...hunts(), other]
  answer.get = JSON.stringify({ review_id: 'rev_1', status: 'done', mode: 'fast', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(hunts().find(x => x.id === 'rev_6')).toEqual(other)
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ findings: 0, seen: true })
})

test('a hunt another chat adopted since is no longer polled or announced here', async ($, on) => {
  const { seen, clock } = await offered($, on)
  answer.submit = JSON.stringify({ review_id: 'rev_9', status: 'running', mode: 'fast', status_url: 'https://status.test/r/rev_9/status' })
  await $.tool.call({ tool: SUBMIT } as never)
  stored.hunts = hunts().map(h => h.id === 'rev_9' ? { ...h, session: 's9' } : h)
  seen.urls.length = 0
  await clock.advance(120_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete(TURN)
  expect(seen.urls.filter(u => u.includes('rev_9'))).toEqual([])
  expect(hunts().find(x => x.id === 'rev_9')).toMatchObject({ session: 's9' })
})

test('already_escalated for a deep hunt another chat read: it stays with the chat that owes its verdicts until this agent reads it', async ($, on) => {
  await offered($, on)
  const other = theirs('rev_8', t0(), { mode: 'full', state: 'done', seen: true, findings: 0 })
  stored.hunts = [...hunts(), other]
  answer.submit = JSON.stringify({ review_id: 'rev_8', mode: 'full', already_escalated: true, status_url: 'https://status.test/r/rev_8/status' })
  await $.tool.call({ tool: SUBMIT, deep: 'rev_1' } as never)
  expect(hunts().find(x => x.id === 'rev_8')).toEqual(other)
  expect(await note($)).not.toContain('rev_8')
  // Read to its end here: now this chat owes the verdicts.
  answer.get = JSON.stringify({ review_id: 'rev_8', status: 'done', mode: 'full', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_8' } as never)
  expect(hunts().find(x => x.id === 'rev_8')).toMatchObject({ session: 's1', seen: true })
  expect(await note($)).toContain('confirm_findings for rev_8')
})

test('already_escalated for an unread deep hunt another chat tracks: adopted here, and a verdict sent stays sent', async ($, on) => {
  await offered($, on)
  stored.hunts = [...hunts(), theirs('rev_7', t0(), { mode: 'full', state: 'running', judged: true })]
  answer.submit = JSON.stringify({ review_id: 'rev_7', mode: 'full', already_escalated: true, status_url: 'https://status.test/r/rev_7/status' })
  await $.tool.call({ tool: SUBMIT, deep: 'rev_1' } as never)
  expect(hunts().find(x => x.id === 'rev_7')).toMatchObject({ session: 's1', seen: false, judged: true })
  answer.get = JSON.stringify({ review_id: 'rev_7', status: 'done', mode: 'full', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_7' } as never)
  expect(await note($)).not.toContain('rev_7')
})

test('a read that is not the end moves nothing: an error with no state, or a running answer, leaves the hunt and its press note with the chat that owns it', async ($, on) => {
  await offered($, on)
  const other = theirs('rev_4', t0(), { mode: 'full', pressed: { parent: 'rev_7' } })
  stored.hunts = [...hunts(), other]
  answer.get = JSON.stringify({ error: 'payment_required', review_id: 'rev_4' })
  await $.tool.call({ tool: GET, review_id: 'rev_4' } as never)
  expect(hunts().find(x => x.id === 'rev_4')).toEqual(other)
  answer.get = JSON.stringify({ review_id: 'rev_4', status: 'running', mode: 'full' })
  await $.tool.call({ tool: GET, review_id: 'rev_4' } as never)
  expect(hunts().find(x => x.id === 'rev_4')).toEqual(other)
})

test('a running read of this chat\'s pressed hunt keeps its note, and the note says the hunt has not ended', async ($, on) => {
  await offered($, on)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  answer.get = JSON.stringify({ review_id: 'rev_deep1', status: 'running', mode: 'full' })
  await $.tool.call({ tool: GET, review_id: 'rev_deep1' } as never)
  expect(await note($)).toContain('Read it with get_findings (review_id rev_deep1) when it ends.')
})

test('a pressed hunt this chat read under the previous version (pressed and seen, not settled) is not told again', async ($, on) => {
  await offered($, on)
  stored.hunts = [...hunts(), { ...theirs('rev_deep0', t0(), { mode: 'full', state: 'done', seen: true, pressed: { parent: 'rev_1' } }), session: 's1' }]
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  const told = await note($)
  expect(told).not.toContain('rev_deep0 from the offer button')
  // Its verdicts are still owed here: that line stays.
  expect(told).toContain('rev_deep0 is done')
})

test('a poll answer for a hunt another chat adopted during the fetch writes nothing: the new owner keeps it', async ($, on) => {
  const clock = mock.clock(on)
  readableStore(on)
  mock.env(on, {})
  on('prompt.compose', async () => ({ sections: [] }))
  answer.submit = submitted
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: answer.submit }))
  // The status read lands after another chat took the hunt over.
  world(on, async () => { stored.hunts = hunts().map(h => ({ ...h, session: 's9' })); return JSON.stringify({ status: 'done', findings: 2 }) })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(120_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete(TURN)
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ session: 's9', state: 'running' })
})

test('two writes in one chat at once both land: one write at a time per session', async ($, on) => {
  await offered($, on)
  stored.hunts = hunts().map(h => h.id === 'rev_1' ? { ...h, seen: false, judged: undefined } : h)
  await Promise.all([$.tool.call({ tool: GET, review_id: 'rev_1' } as never), $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)])
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ seen: true, judged: true })
})

test('the slow re-read of a done hunt another chat adopted during the fetch leaves that chat\'s schedule alone', async ($, on) => {
  const clock = mock.clock(on)
  readableStore(on)
  mock.env(on, {})
  on('prompt.compose', async () => ({ sections: [] }))
  answer.submit = submitted
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: answer.submit }))
  let reads = 0
  world(on, async () => {
    // The first read finds it done (announced, unread here); the slow re-read lands after another chat took it over.
    if (++reads > 1) stored.hunts = hunts().map(h => ({ ...h, session: 's9', nextAt: 42 }))
    return JSON.stringify({ status: 'done', findings: 2 })
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(120_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete(TURN)
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ state: 'done', seen: false })
  await clock.advance(600_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete(TURN)
  expect(reads).toBeGreaterThan(1)
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ session: 's9', nextAt: 42 })
})

test('started:false for a deep hunt another chat tracks: adopted by this chat that pressed, unread here, and its agent told', async ($, on) => {
  const { seen } = await offered($, on)
  // Pressed in that chat from another offer: this press is the one this agent is told about.
  const other = theirs('rev_deep2', t0(), { mode: 'full', cwd: '/other', pressed: { parent: 'rev_7' } })
  stored.hunts = [...hunts(), other]
  postReply = () => started('rev_deep2', false)
  await press($, 'deep-yes')
  expect(hunts().find(x => x.id === 'rev_deep2')).toEqual({ ...other, session: 's1', cwd: '/repo', seen: false, pressed: { parent: 'rev_1' } })
  expect(seen.toasts.at(-1)).toBe('OhMyBug: deep hunt rev_deep2 already exists for rev_1.')
  expect(await note($)).toContain('rev_deep2 from the offer button')
})

test('a press for a deep hunt another chat already read: adopted unread, told to read it, and no verdicts owed yet', async ($, on) => {
  await offered($, on)
  stored.hunts = [...hunts(), theirs('rev_deep6', t0(), { mode: 'full', state: 'done', seen: true, findings: 0 })]
  postReply = () => started('rev_deep6', false)
  await press($, 'deep-yes')
  expect(hunts().find(x => x.id === 'rev_deep6')).toMatchObject({ session: 's1', seen: false, pressed: { parent: 'rev_1' } })
  const told = await note($)
  expect(told).toContain('rev_deep6 from the offer button')
  expect(told).not.toContain('confirm_findings for rev_deep6')
})

test('a press takeover of a hunt another chat read keeps its note through the server saying it was read, until this agent reads it', async ($, on) => {
  const { clock } = await offered($, on)
  stored.hunts = [...hunts(), theirs('rev_deep6', t0(), { mode: 'full', state: 'done', seen: true, findings: 0 })]
  postReply = () => started('rev_deep6', false)
  await press($, 'deep-yes')
  expect(await note($)).toContain('Read it with get_findings (review_id rev_deep6) now: it has ended.')
  // The slow re-read: the server says the result was read (by the other chat).
  answer.status = JSON.stringify({ status: 'done', findings: 0, read_after_done: true })
  await clock.advance(600_000)
  await $.turn.start({ prompt: 'x' } as never)
  await $.turn.complete(TURN)
  expect(hunts().find(x => x.id === 'rev_deep6')).toMatchObject({ settled: true })
  expect(await note($)).toContain('rev_deep6 from the offer button')
  answer.get = JSON.stringify({ review_id: 'rev_deep6', status: 'done', mode: 'full', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_deep6' } as never)
  expect(await note($)).not.toContain('rev_deep6 from the offer button')
})

test('reading another chat\'s hunt here makes it this chat\'s: the verdicts are owed here, not by the chat whose agent never read it', async ($, on) => {
  await offered($, on)
  stored.hunts = [...hunts(), theirs('rev_5', t0(), { state: 'done', seen: false, findings: 0 })]
  answer.get = JSON.stringify({ review_id: 'rev_5', status: 'done', mode: 'fast', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_5' } as never)
  expect(hunts().find(x => x.id === 'rev_5')).toMatchObject({ session: 's1', cwd: '/repo', seen: true })
  expect(await note($)).toContain('confirm_findings for rev_5')
})

test('already_running for this chat\'s own read hunt seen from another directory moves it here and keeps it read', async ($, on) => {
  await offered($, on)
  stored.hunts = hunts().map(h => h.id === 'rev_1' ? { ...h, cwd: '/elsewhere' } : h)
  answer.submit = JSON.stringify({ ...JSON.parse(submitted), already_running: true })
  await $.tool.call({ tool: SUBMIT } as never)
  expect(hunts().find(x => x.id === 'rev_1')).toMatchObject({ cwd: '/repo', seen: true })
})

test('the press note is told to the agent with the status line off too', async ($, on) => {
  mock.clock(on)
  readableStore(on)
  mock.env(on, { OHMYBUG_STATUS: '0' })
  on('prompt.compose', async () => ({ sections: [] }))
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: withButtons() }))
  world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  expect(await note($)).toContain('rev_deep1 from the offer button')
})

test('started:false for a deep hunt this session tracks keeps the record exactly as it was, read state and all', async ($, on) => {
  const { seen, clock } = await offered($, on)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  await clock.advance(60_000)
  answer.get = JSON.stringify({ review_id: 'rev_deep1', status: 'done', mode: 'full', findings: [] })
  await $.tool.call({ tool: GET, review_id: 'rev_deep1' } as never)
  const before = hunts($).find(x => x.id === 'rev_deep1')
  expect(before).toMatchObject({ state: 'done', seen: true })
  answer.get = withButtons()
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  postReply = () => started('rev_deep1', false)
  await press($, 'deep-yes')
  expect(hunts($).filter(x => x.id === 'rev_deep1')).toEqual([before])
  expect(seen.toasts.at(-1)).toBe('OhMyBug: deep hunt rev_deep1 already exists for rev_1.')
})

test('started:false for the deep hunt the agent itself started here keeps its record: not marked pressed, so the agent is not told it is someone else\'s', async ($, on) => {
  await offered($, on)
  answer.submit = JSON.stringify({ review_id: 'rev_deep5', status: 'running', mode: 'full', status_url: 'https://status.test/r/rev_deep5/status' })
  await $.tool.call({ tool: SUBMIT, deep: 'rev_1' } as never)
  const before = hunts($).find(x => x.id === 'rev_deep5')
  expect(before?.pressed).toBeUndefined()
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  postReply = () => started('rev_deep5', false)
  await press($, 'deep-yes')
  expect(hunts($).find(x => x.id === 'rev_deep5')).toEqual(before)
  expect(await note($)).not.toContain('rev_deep5')
})

test('a pressed deep hunt of another session or checkout is never told to this agent', async ($, on) => {
  await offered($, on)
  const base = { mode: 'full', state: 'running', statusUrl: 'https://status.test/r/x/status', startedAt: Date.now(), seen: false, nextAt: 1, pressed: { parent: 'rev_7' } }
  stored.hunts = [...hunts($), { ...base, id: 'rev_deep8', cwd: '/repo', session: 's9' }, { ...base, id: 'rev_deep9', cwd: '/other', session: 's1' }]
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  const told = await note($)
  expect(told).not.toContain('rev_deep8')
  expect(told).not.toContain('rev_deep9')
})

test('started:false for a deep hunt nobody here tracks is tracked as pressed, and the agent told', async ($, on) => {
  const { seen } = await offered($, on)
  postReply = () => started('rev_deep3', false)
  await press($, 'deep-yes')
  expect(hunts($).find(x => x.id === 'rev_deep3')).toMatchObject({ state: 'running', pressed: { parent: 'rev_1' } })
  expect(seen.toasts.at(-1)).toBe('OhMyBug: deep hunt rev_deep3 already exists for rev_1.')
  expect(await note($)).toContain('rev_deep3 from the offer button')
})

test('a 4xx is "not started" in the status\'s own words, and nothing is tracked or told', async ($, on) => {
  const { seen } = await offered($, on)
  const words: [number, string][] = [[400, 'the button is out of date, update the plugin'], [402, 'no credit for a deep hunt'],
    [403, 'the key that ran this review is revoked or expired'], [404, 'this offer is no longer valid'], [409, 'ask in the chat to see why'],
    [429, 'a limit is reached, try later']]
  for (const [status, said] of words) {
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    postReply = () => ({ status, text: '{"error":"x"}' })
    await press($, 'deep-yes')
    expect(seen.toasts.at(-1)).toBe(`OhMyBug: deep hunt not started: ${said}.`)
  }
  expect(hunts($).map(h => h.id)).toEqual(['rev_1'])
  expect(seen.prompts).toEqual([])
  expect(await note($)).not.toContain('offer button')
})

test('no answer, a timeout, a 5xx (503 included), another 4xx (408), an unreadable 2xx, or one without a review id or a status URL on the door\'s own server is unknown: never "not started", and the press falls back to the chat', async ($, on) => {
  const { seen, clock } = await offered($, on)
  const replies: (ReturnType<typeof postReply>)[] = [null, 'hang', { status: 500, text: '{}' }, { status: 503, text: '{}' }, { status: 408, text: '{}' },
    { status: 200, text: 'not json' }, { status: 200, text: '{"started":true}' }, { status: 200, text: '{"review_id":"rev_x","started":true}' },
    { status: 200, text: JSON.stringify({ review_id: 'rev_x', started: true, status_url: 'http://status.test/r/rev_x/status' }) },
    { status: 200, text: JSON.stringify({ review_id: 'rev_x', started: true, status_url: 'https://other.test/r/rev_x/status' }) }]
  for (const r of replies) {
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    postReply = () => r
    seen.prompts.length = 0
    const posted = seen.posts.length
    const pressed = press($, 'deep-yes')
    if (r === 'hang') {
      // The wait starts with the request: move the clock on once the POST is out.
      while (seen.posts.length === posted) await new Promise(res => setTimeout(res, 1))
      await new Promise(res => setTimeout(res, 1))
      await clock.advance(30_000)
    }
    await pressed
    expect(seen.toasts.at(-1), JSON.stringify(r)).toBe('OhMyBug: no answer from the server: asking in the chat instead.')
    expect(seen.prompts, JSON.stringify(r)).toEqual(['Yes, run the deep hunt for rev_1.'])
  }
  expect(hunts($).map(h => h.id)).toEqual(['rev_1'])
})

test('Not today with a snooze URL posts it: the pause said with its end, refusals and lost answers said apart, nothing stored', async ($, on) => {
  const { seen } = await offered($, on)
  const until = '2026-11-12T10:00:00.000Z'
  postReply = () => ({ status: 200, text: JSON.stringify({ snoozed_until: until }) })
  await press($, 'deep-snooze')
  expect(seen.posts).toEqual([{ url: SNOOZE, press: '1' }])
  expect(seen.prompts).toEqual([])
  expect(seen.toasts.at(-1)).toBe(`OhMyBug: deep offers paused until ${new Date(until).toLocaleString()}.`)
  expect(await buttons($)).toEqual([])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  postReply = () => ({ status: 404, text: '{}' })
  await press($, 'deep-snooze')
  expect(seen.toasts.at(-1)).toBe('OhMyBug: deep offers not paused: this offer is no longer valid.')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  for (const r of [null, { status: 200, text: JSON.stringify({ snoozed_until: 'soon' }) }]) {
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    postReply = () => r
    seen.prompts.length = 0
    await press($, 'deep-snooze')
    expect(seen.toasts.at(-1)).toBe('OhMyBug: no answer from the server: asking in the chat instead.')
    expect(seen.prompts[0]).toContain('{"deep": 24}')
  }
  expect(await buttons($)).toEqual([])
  expect(hunts($).map(h => h.id)).toEqual(['rev_1'])
})

test('button URLs off the hunt\'s own server, not https, with a query or off the door\'s path keep the chat buttons: nothing is posted', async ($, on) => {
  const offers = [
    { start_url: 'https://evil.test/deep-offer/rev_1/x/start', snooze_url: 'https://evil.test/deep-offer/rev_1/x/snooze' },
    { start_url: 'http://status.test/deep-offer/rev_1/x/start', snooze_url: 'http://status.test/deep-offer/rev_1/x/snooze' },
    { start_url: `${START}?force=1`, snooze_url: `${SNOOZE}#x` },
    { start_url: 'https://status.test/live/x/start', snooze_url: 'https://status.test/live/x/snooze' },
    { start_url: 'https://u:p@status.test/deep-offer/rev_1/x/start', snooze_url: `${SNOOZE}?` },
  ]
  let offer = withButtons(offers[0])
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: offer }))
  const seen = world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  for (const o of offers) {
    offer = withButtons(o); seen.prompts.length = 0
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    await press($, 'deep-yes')
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    await press($, 'deep-snooze')
    expect(seen.posts).toEqual([])
    expect(seen.toasts.filter(t => t.includes('no answer')), 'the chat button itself, not a fallback').toEqual([])
    expect(seen.prompts[0]).toBe('Yes, run the deep hunt for rev_1.')
    expect(seen.prompts[1]).toContain('{"deep": 24}')
  }
})

test('the agent\'s own escalation answered already_escalated keeps the pressed record as it is', async ($, on) => {
  await offered($, on)
  postReply = () => started('rev_deep1')
  await press($, 'deep-yes')
  const before = hunts($).find(x => x.id === 'rev_deep1')
  answer.submit = JSON.stringify({ review_id: 'rev_deep1', already_escalated: true, mode: 'full', status_url: 'https://status.test/r/rev_deep1/status' })
  await $.tool.call({ tool: SUBMIT, deep: 'rev_1' } as never)
  expect(hunts($).find(x => x.id === 'rev_deep1')).toEqual(before)
})

test('a status URL the network refuses is said in the status line, not hidden', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, null)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(seen.status.at(-1)).toContain('status unreachable here')
})

const CONFIRM = 'mcp__plugin_bughunter_ohmybug__confirm_findings'
const confirmCard = async ($: Dollar, species: unknown[]) => drawn($, 'ToolResult', { tool_use_id: 'c1', tool: CONFIRM,
  output: JSON.stringify({ confirmed: 1, species }), isErrored: false }, 'c1')

test('the confirm card shows each species with its page and field notes', async ($, on) => {
  mock.store(on)
  engine(on)
  const texts = await confirmCard($, [{ finding_id: 'f_1', slug: 'retry-twice', name: 'Retry twice',
    url: 'https://bugs.test/retry-twice', lessons: ['Make the retry idempotent.', 'Key the write by request id.'] }])
  expect(texts).toContain('Retry twice')
  expect(texts, 'the page link is built from the slug, not drawn from the server').toContain('https://mcp.ohmybug.ai/bugs/retry-twice')
  expect(texts).not.toContain('bugs.test')
  expect(texts).toContain('+1 Retry twice')
  expect(texts).toContain('    · Make the retry idempotent.')
  expect(texts).toContain('2 field notes from other hunters are in the agent\'s context')
})

test('a medium-confidence species is drawn like any other, with no "likely" marker', async ($, on) => {
  mock.store(on)
  engine(on)
  const texts = await confirmCard($, [{ finding_id: 'f_1', slug: 'retry-twice', name: 'Retry twice', confidence: 'medium',
    url: 'https://bugs.test/retry-twice' }])
  expect(texts).toContain('Retry twice')
  expect(texts).not.toMatch(/likely|probably/i)
})

test('the catch counts each species once per finding, and a bad slug or name never reaches the card', async ($, on) => {
  mock.store(on)
  engine(on)
  const texts = await confirmCard($, [
    { finding_id: 'f_1', slug: 'retry-twice', name: 'Retry twice' },
    { finding_id: 'f_2', slug: 'retry-twice', name: 'Retry twice' },
    { finding_id: 'f_3', slug: 'helpers-tested', name: 'Helpers Tested, Entry Point Untested' },
    { finding_id: 'f_4', slug: 'odd-name', name: 'Odd\u202Ename' },
    { finding_id: 'f_5', slug: 'Bad Slug', name: 'Bad slug' },
    { finding_id: 'f_6', slug: 'evil', name: 'https://evil.test' },
  ])
  expect(texts).toContain('+2 Retry twice')
  expect(texts, 'a catalogue name with a comma is drawn as is').toContain('+1 Helpers Tested, Entry Point Untested')
  expect(texts, 'a name outside the pattern falls back to the slug').toContain('+1 odd-name')
  expect(texts).not.toContain('\u202E')
  expect(texts, 'a slug outside the pattern is no species').not.toContain('Bad slug')
  expect(texts, 'a URL-shaped name is not drawn').not.toContain('evil.test')
  expect(texts).toContain('+1 evil')
})

test('the confirm card draws the server mascot above the catch, and none without the field', async ($, on) => {
  mock.store(on)
  engine(on)
  const mascot = { slug: 'retry-twice', name: 'Retry twice', new: true, caught: 1, total: 120, sprite: { color: '#22e36a', rows: ['.#', '#.'] } }
  const card = async (rid: string, extra: object) => drawn($, 'ToolResult', { tool_use_id: rid, tool: CONFIRM,
    output: JSON.stringify({ confirmed: 1, species: [{ finding_id: 'f_1', slug: 'retry-twice', name: 'Retry twice' }], ...extra }), isErrored: false }, rid)
  const withIt = await card('c2', { mascot })
  expect(withIt).toContain('Retry twice — new!')
  expect(withIt.indexOf('Retry twice — new!')).toBeLessThan(withIt.indexOf('+1 Retry twice'))
  expect(await card('c3', {})).not.toContain('— new!')
})

test('a species without lessons draws no field-note lines', async ($, on) => {
  mock.store(on)
  engine(on)
  const texts = await confirmCard($, [{ finding_id: 'f_1', slug: 'retry-twice', name: 'Retry twice' }])
  expect(texts).toContain('Retry twice')
  expect(texts).not.toContain('field note')
  expect(texts).not.toContain('    · ')
})

/** The prompt text the mod adds, as the model would read it. */
async function nextStep($: Dollar) {
  const { sections } = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  return sections.filter(x => x.id === 'bughunter:next-step').map(x => x.text).join('\n')
}
const composeBeneath = (on: On) =>
  on('prompt.compose', async () => ({ sections: [{ id: 'intro', text: 'engine', scope: 'shared' as const }] }))
const confirmed = (id: string) => JSON.stringify({ review_id: id, confirmed: 1 })

test('a read hunt without verdicts is named in the prompt and the status line until confirm', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  composeBeneath(on)
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] }, text: confirmed('rev_1') }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  expect(await nextStep($)).toBe('')
  await clock.advance(75_000)
  expect(await nextStep($)).toBe('')
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await nextStep($)).toBe('OhMyBug hunt rev_1 is done and its verdicts are not sent. Next: verify each finding, then confirm_findings for rev_1.')
  expect(seen.status.at(-1)).toBe('bughunt rev_1 · verdicts not sent')
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_1' } as never)
  expect(await nextStep($)).toBe('')
  expect(seen.status.at(-1)).toBeUndefined()
})

test('a read hunt with 0 findings is told to confirm with an empty verdict list', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  composeBeneath(on)
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: JSON.stringify({ review_id: 'rev_1', status: 'done', findings: [] }) }))
  world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await nextStep($)).toBe('OhMyBug hunt rev_1 is done with 0 findings and is not confirmed yet. Next: confirm_findings for rev_1 with verdicts: [].')
})

test('a running hunt wins the status line over an earlier one without verdicts', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const ids = ['rev_a', 'rev_b']
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: JSON.stringify({ ...JSON.parse(submitted), review_id: ids.shift() }) }))
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: findingsWith({ review_id: 'rev_a' }) }))
  const seen = world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_a' } as never)
  expect(seen.status.at(-1)).toBe('bughunt rev_a · verdicts not sent')
  await $.tool.call({ tool: SUBMIT } as never)
  expect(seen.status.at(-1)).toMatch(/^bughunt fast 0/)
})

test('of two read hunts only the one without verdicts is named', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  composeBeneath(on)
  engine(on)
  const answer = (id: string) => JSON.stringify({ review_id: id, status: 'done', mode: 'fast',
    status_url: `https://status.test/r/${id}/status` })
  const ids = ['rev_a', 'rev_b']
  on('tool.call', { tool: SUBMIT }, async () => ({ result: { content: [] }, text: answer(ids.shift()!) }))
  on('tool.call', { tool: CONFIRM }, async () => ({ result: { content: [] }, text: confirmed('rev_a') }))
  on('ui.status', async () => ({ value: undefined }) as never)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: CONFIRM, review_id: 'rev_a' } as never)
  const text = await nextStep($)
  expect(text).toContain('hunt rev_b is done')
  expect(text).not.toContain('rev_a')
})

test('OHMYBUG_STATUS=0 keeps the status line clear and the prompt line out', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_STATUS: '0' })
  composeBeneath(on)
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(seen.status).toHaveLength(0)
  expect(await nextStep($)).toBe('')
})

test('the findings card heads a lite hunt with its mode, and a deep one with full', async ($, on) => {
  mock.store(on)
  engine(on)
  for (const [extra, head] of [[{ hunt_mode: 'lite' }, 'lite hunt rev_1 · done'], [{ mode: 'full', hunt_mode: 'lite' }, 'full hunt rev_1 · done']] as const) {
    const output = JSON.stringify({ ...JSON.parse(done), ...extra })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface: 'terminal', component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output, isErrored: false } } as never)
    expect((await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')).toContain(head)
    await ui.unmount()
  }
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the findings card lists findings by severity on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: done, isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(texts).toContain('fast hunt rev_1 · done · 2 findings')
    expect(texts.indexOf('Refund retried twice')).toBeLessThan(texts.indexOf('Log line leaks'))
  })

  test(`the findings card draws other lows in full and each soft class as one line with its ids on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const grouped = JSON.stringify({ ...JSON.parse(done), findings: [
      { finding_id: 'f_1', severity: 'high', file: 'a.ts', line: 1, title: 'Refund retried twice on timeout' },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 2, title: 'Real low kept in full' },
      { finding_id: 'f_3', severity: 'low', file: 'a.ts', line: 3, title: 'Rename the helper' },
      { finding_id: 'f_4', severity: 'low', file: 'a.ts', line: 4, title: 'Unused branch' },
      { finding_id: 'f_5', severity: 'low', file: 'a.ts', line: 5, title: 'Odd class low' },
      { finding_id: 'f_6', severity: 'low', file: 'a.ts', line: 6, title: 'Second style low' }],
      // Out of order, with a class off the list and prototype keys naming a real low (drawn in full, never as a line),
      // a repeated class and a repeated id (one line, the id once), and a group naming a high or an unlisted id (neither).
      low_groups: [{ class: 'dead_code', count: 1, finding_ids: ['f_4', 'f_3'] }, { class: 'other', count: 1, finding_ids: ['f_2'] },
        { class: '<b>x</b>', count: 1, finding_ids: ['f_5'] }, { class: '__proto__', count: 1, finding_ids: ['f_5'] }, { class: 'constructor', count: 1, finding_ids: ['f_5'] },
        { class: 'style', count: 1, finding_ids: ['f_3', 'f_3'] }, { class: 'style', count: 1, finding_ids: ['f_6'] },
        { class: 'perf', count: 2, finding_ids: ['f_1', 'f_9'] }] })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: grouped, isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(texts).toContain('· done · 6 findings')
    expect(texts).toContain('Real low kept in full')
    expect(texts).toContain('Odd class low')
    expect(texts).not.toContain('Rename the helper')
    expect(texts).not.toContain('Unused branch')
    expect(texts).not.toContain('Second style low')
    expect(texts).toContain('Refund retried twice on timeout')
    expect(texts).not.toContain('perf')
    expect(texts).not.toContain('f_9')
    expect(texts).not.toMatch(/\d: .*f_5/)  // drawn in full, on no class line
    expect(texts).not.toContain('<b>x</b>')
    expect(texts.match(/^.*style \d.*$/gm)).toEqual([expect.stringContaining('style 2: f_3, f_6')])
    expect(texts).toContain('dead code 1: f_4')
    expect(texts.indexOf('Real low kept in full')).toBeLessThan(texts.indexOf('style 2: f_3, f_6'))
    expect(texts.indexOf('style 2: f_3, f_6')).toBeLessThan(texts.indexOf('dead code 1: f_4'))
  })

  test(`the findings card draws the answer's groups in its order, each under the plugin's own heading, on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const grouped = JSON.stringify({ ...JSON.parse(done), findings: [
      { finding_id: 'f_1', severity: 'low', file: 'a.ts', line: 1, title: 'Rename the helper' },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 2, title: 'A plain low' },
      { finding_id: 'f_3', severity: 'high', file: 'a.ts', line: 3, title: 'Refund retried twice on timeout' },
      { finding_id: 'f_4', severity: 'low', file: 'a.ts', line: 4, title: 'Answered style low' },
      { finding_id: 'f_5', severity: 'low', file: 'a.ts', line: 5, title: 'Docs line is stale' },
      { finding_id: 'f_6', severity: 'medium', file: 'a.ts', line: 6, title: 'In a group this plugin does not know' },
      { finding_id: 'f_7', severity: 'low', file: 'a.ts', line: 7, title: 'In no group at all' },
      { finding_id: 'f_8', severity: 'medium', file: 'a.ts', line: 8, title: 'Second blocking one' },
      { finding_id: 'f_10', severity: 'low', file: 'a.ts', line: 10, title: 'Classed low in no group' }],
      // The server's order is kept even when it is not the usual one. Beside the plain rows: a token off the list and
      // prototype keys (no heading; the finding is drawn after the groups), a token named again (one heading), an id
      // named by two groups (drawn under the first, also when the first is a token off the list: f_6 is named by notes
      // after it), an id this answer does not list, and a group with no list.
      // The first notes entry names nothing this answer lists: the Notes heading keeps the place of the later one.
      groups: [{ group: 'notes', count: 1, finding_ids: ['f_9'] }, { group: 'lows', count: 1, finding_ids: ['f_2'] }, { group: 'blocking', count: 1, finding_ids: ['f_3', 'f_9'] },
        { group: '<b>urgent</b>', count: 1, finding_ids: ['f_6'] }, { group: '__proto__', count: 1, finding_ids: ['f_6'] }, { group: 'constructor', count: 1, finding_ids: ['f_6'] },
        { group: 'answered', count: 1, finding_ids: ['f_4', 'f_3'] }, { group: 'notes', count: 2, finding_ids: ['f_1', 'f_5', 'f_4', 'f_6'] },
        { group: 'blocking', count: 1, finding_ids: ['f_8'] }, { group: 'tests', count: 1 }, { group: 'known', count: 1, finding_ids: ['f_9'] }],
      // Three style lows are classed; only the one in the notes group is folded into a class line.
      low_groups: [{ class: 'style', count: 3, finding_ids: ['f_1', 'f_4', 'f_10'] }, { class: 'other', count: 1, finding_ids: ['f_2'] }] })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: grouped, isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    const at = (s: string) => { const i = texts.indexOf(s); expect(i, s).toBeGreaterThanOrEqual(0); return i }
    expect(texts).toContain('· done · 9 findings')
    // Headings: the plugin's words by the token, once each, in the order received, with the count of what is drawn.
    expect(texts.match(/^(Other lows|Blocking|Answered before|Notes|Tests to add|Known|Likely not defects|Other findings): \d+$/gm)).toEqual(['Other lows: 1', 'Blocking: 2', 'Answered before: 1', 'Notes: 2', 'Other findings: 3'])
    expect(at('Other lows: 1')).toBeLessThan(at('A plain low'))
    expect(at('A plain low')).toBeLessThan(at('Blocking: 2'))
    expect(at('Blocking: 2')).toBeLessThan(at('Refund retried twice on timeout'))
    expect(at('Refund retried twice on timeout')).toBeLessThan(at('Second blocking one')) // by severity inside a group
    expect(at('Second blocking one')).toBeLessThan(at('Answered before: 1'))
    // A classed low outside the notes group is drawn in full; inside it, as its class line.
    expect(at('Answered before: 1')).toBeLessThan(at('Answered style low'))
    expect(at('Answered style low')).toBeLessThan(at('Notes: 2'))
    expect(at('Notes: 2')).toBeLessThan(at('Docs line is stale'))
    expect(at('Docs line is stale')).toBeLessThan(at('style 1: f_1'))
    expect(texts).not.toContain('Rename the helper')
    // After the groups, under a heading of their own and in full: the finding of an unknown group, the one no group
    // names, and a classed low no group names (drawn as a row, on no class line).
    expect(at('style 1: f_1')).toBeLessThan(at('Other findings: 3'))
    expect(at('Other findings: 3')).toBeLessThan(at('In a group this plugin does not know'))
    expect(at('In a group this plugin does not know')).toBeLessThan(at('In no group at all'))
    expect(at('In no group at all')).toBeLessThan(at('Classed low in no group'))
    expect(texts).not.toMatch(/style \d+: .*f_10/)
    // Each finding once; nothing of the server's own strings, and no id the answer does not list.
    for (const title of ['A plain low', 'Refund retried twice on timeout', 'Answered style low', 'Docs line is stale', 'In a group this plugin does not know', 'In no group at all', 'Second blocking one', 'Classed low in no group']) {
      expect(texts.split(title), title).toHaveLength(2)
    }
    expect(texts).not.toContain('urgent')
    expect(texts).not.toContain('f_9')
    expect(texts).not.toMatch(/^(Tests to add|Known)/m)
  })

  test(`the findings card names each of the eight groups with the plugin's own heading on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const order = ['blocking', 'lows', 'tests', 'known', 'answered', 'on_main', 'notes', 'likely_not']
    const all = JSON.stringify({ ...JSON.parse(done),
      findings: order.map((g, i) => ({ finding_id: `f_${i}`, severity: i ? 'low' : 'high', file: 'a.ts', line: i + 1, title: `One of ${g}` })),
      groups: order.map((g, i) => ({ group: g, count: 1, finding_ids: [`f_${i}`] })) })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: all, isErrored: false } } as never)
    const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n').split('\n')
    const names = ['Blocking: 1', 'Other lows: 1', 'Tests to add: 1', 'Known: 1', 'Answered before: 1', 'Outside the changed lines: 1', 'Notes: 1', 'Likely not defects: 1']
    expect(lines.filter(l => /^[A-Z][a-z ]+: 1$/.test(l))).toEqual(names)
    // Each finding sits between its own heading and the next one; nothing is left for a leftovers heading.
    const heading = names.map(h => lines.indexOf(h))
    for (const [i, g] of order.entries()) {
      const at = lines.findIndex(l => l.includes(`One of ${g}`))
      expect(at, g).toBeGreaterThan(heading[i]!)
      expect(at, g).toBeLessThan(heading[i + 1] ?? lines.length)
    }
    expect(lines.join('\n')).not.toContain('Other findings')
  })

  test(`the findings card draws a second read's sentence under its finding and the first-reported severity of a low beside it on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const doubt = 'A second read doubts this: the failing state cannot occur, see a.ts:12.'
    const moved = 'A read of the change found the case handled at a.ts:30.'
    const long = `A second read doubts this: ${'x'.repeat(300)}`
    const f = (n: number, severity: string, title: string, more: object = {}) => ({ finding_id: `f_${n}`, severity, file: 'a.ts', line: n, title, ...more })
    const answer = JSON.stringify({ ...JSON.parse(done), findings: [
      f(1, 'high', 'Refund retried twice on timeout', { second_read: { says: 'doubted', why: doubt, at: 'a.ts:12' } }),
      f(2, 'low', 'Cache key ignores the tenant', { reported_severity: 'medium', second_read: { says: 'likely_not_a_defect', why: moved, at: 'a.ts:30' } }),
      f(3, 'low', 'A plain low'),
      f(4, 'medium', 'Long doubt', { second_read: { says: 'doubted', why: long, at: null } }),
      // A second read of a shape the plugin does not know draws nothing of it.
      f(5, 'low', 'Unknown says', { second_read: { says: 'confirmed', why: 'never-5' } }),
      f(6, 'low', 'Says in capitals', { second_read: { says: 'Doubted', why: 'never-6' } }),
      f(7, 'low', 'Why is no string', { second_read: { says: 'doubted', why: ['never-7'] } }),
      f(8, 'low', 'Why is empty', { second_read: { says: 'doubted', why: '' } }),
      f(9, 'low', 'Read is a string', { second_read: 'doubted never-9' }),
      f(10, 'low', 'Read is a list', { second_read: [{ says: 'doubted', why: 'never-10' }] }),
      f(11, 'low', 'Read is null', { second_read: null }),
      // The first-reported word is one of three, on a low only.
      f(12, 'low', 'Was critical', { reported_severity: 'critical' }),
      f(13, 'low', 'Was high', { reported_severity: 'high' }),
      f(14, 'low', 'Was low', { reported_severity: 'low' }),
      f(15, 'low', 'Was in capitals', { reported_severity: 'Medium' }),
      f(16, 'low', 'Was a number', { reported_severity: 7 }),
      f(17, 'low', 'Was a prototype key', { reported_severity: 'constructor' }),
      f(18, 'low', 'Was a list', { reported_severity: ['medium'] }),
      f(19, 'high', 'High with the word', { reported_severity: 'critical' })],
      groups: [{ group: 'blocking', count: 3, finding_ids: ['f_1', 'f_4', 'f_19'] }, { group: 'lows', count: 15, finding_ids: [3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => `f_${n}`) },
        { group: 'likely_not', count: 1, finding_ids: ['f_2'] }] })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: answer, isErrored: false } } as never)
    const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n').split('\n')
    // The row of each finding (its line starts with the dot), with what follows the title; then every line that is no
    // row: the place and the sentence right under it (under a plain row the next line is the next finding's place).
    const rows = lines.filter(l => l.startsWith('●') && / f_\d+ /.test(l)).map(l => l.replace(/^● \w+\s+/, ''))
    // (A nested Text is listed again on a line of its own: the dot with the severity, the label.)
    const under = (title: string) => { const i = lines.findIndex(l => l.startsWith('●') && l.includes(title)); return lines.slice(i + 1).filter(l => !/^(●|\s+·)/.test(l)).slice(0, 2).map(l => l.trim()) }
    expect({ labelled: rows.filter(r => r.includes('first reported')),
      doubted: under('Refund retried twice on timeout'), moved: under('Cache key ignores the tenant'), long: under('Long doubt'), plain: under('A plain low'),
      sentences: lines.filter(l => /second read|read of the change|never-/.test(l)).map(l => l.trim()),
      headings: lines.filter(l => /^[A-Z][a-z ]+: \d+$/.test(l)) }).toEqual({
      labelled: ['f_12  Was critical  · first reported critical', 'f_13  Was high  · first reported high', 'f_2  Cache key ignores the tenant  · first reported medium'],
      doubted: ['a.ts:1', doubt], moved: ['a.ts:2', moved], long: ['a.ts:4', long.slice(0, 240)], plain: ['a.ts:3', 'a.ts:5'],
      sentences: [doubt, long.slice(0, 240), moved],
      headings: ['Blocking: 3', 'Other lows: 15', 'Likely not defects: 1'] })
  })

  test(`a second read's sentence is drawn on one line and cut whole; a row keeps its label beside a species and its read with no place on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const head = 'A second read doubts this:'
    const emoji = `${head} ${'x'.repeat(212)}\u{1F600} tail` // the emoji's two units fall on the 240th and 241st
    const findings = [
      { finding_id: 'f_1', severity: 'low', file: 'a.ts', line: 1, title: 'Blank why', second_read: { says: 'doubted', why: ' \n\t ' } },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 2, title: 'Why over lines', second_read: { says: 'doubted', why: `  ${head}\n   the guard\tholds.  ` } },
      { finding_id: 'f_3', severity: 'low', file: 'a.ts', line: 3, title: 'Emoji at the cut', second_read: { says: 'doubted', why: emoji } },
      { finding_id: 'f_4', severity: 'low', title: 'No place', second_read: { says: 'likely_not_a_defect', why: 'A read of the change found it handled.' } },
      { finding_id: 'f_5', severity: 'LOW', file: 'a.ts', line: 5, title: 'Capital severity', reported_severity: 'medium' },
      { finding_id: 'f_6', severity: 'low', file: 'a.ts', line: 6, title: 'Label and species', reported_severity: 'high',
        species: { slug: 'lost-update', name: 'Lost update' } }]
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: JSON.stringify({ ...JSON.parse(done), findings, groups: undefined }), isErrored: false } } as never)
    const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n').split('\n')
    const after = (title: string) => { const i = lines.findIndex(l => l.startsWith('●') && l.includes(title)); return lines.slice(i + 1).filter(l => !/^(●|\s+·)/.test(l)).slice(0, 2).map(l => l.trim()) }
    expect({ blank: after('Blank why'), lines: after('Why over lines'), noPlace: after('No place'),
      rows: lines.filter(l => /^● .* f_[56] /.test(l)).map(l => l.replace(/^● \w+\s+/, '')) }).toEqual({
      blank: ['a.ts:1', 'a.ts:2'], lines: ['a.ts:2', `${head} the guard holds.`], noPlace: ['A read of the change found it handled.', 'a.ts:5'],
      rows: ['f_5  Capital severity  · first reported medium', 'f_6  Label and species  · first reported high  · Lost update'] })
    expect(lines.filter(l => l.trim() === `${head} the guard holds.`)).toHaveLength(1)
    const cutLine = lines.find(l => l.trim().startsWith(`${head} xxx`))!.trim()
    expect([cutLine.length, cutLine.endsWith('x'), /[\uD800-\uDFFF]/.test(cutLine)]).toEqual([239, true, false])
    expect(lines.filter(l => /^\s*$/.test(l) && l.length > 0)).toEqual([])
  })

  test(`a low with both a second read and a first-reported severity keeps one row, with its place, its label and its read, on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const doubt = 'A second read doubts this: nothing calls it.'
    const findings = [
      { finding_id: 'f_1', severity: 'low', file: 'a.ts', line: 1, title: 'Rename the helper' },
      { finding_id: 'f_2', severity: 'low', file: 'b.ts', line: 2, title: 'Both fields', reported_severity: 'medium', second_read: { says: 'doubted', why: doubt } }]
    const ids = findings.map(f => f.finding_id)
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: JSON.stringify({ ...JSON.parse(done), findings,
        low_groups: [{ class: 'style', count: 2, finding_ids: ids }], groups: [{ group: 'notes', count: 2, finding_ids: ids }] }), isErrored: false } } as never)
    const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n').split('\n')
    expect(lines.filter(l => /^● .* f_\d |^\s+(a|b)\.ts:|second read|style \d/.test(l)).map(l => l.replace(/^● \w+\s+/, '').trim()))
      .toEqual(['f_2  Both fields  · first reported medium', 'b.ts:2', doubt, 'style 1: f_1'])
  })

  test(`a low that carries a second read or a first-reported severity is never folded into a class line on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const doubt = 'A second read doubts this: the task asks for this behaviour.'
    const findings = [
      { finding_id: 'f_1', severity: 'low', file: 'a.ts', line: 1, title: 'Rename the helper' },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 2, title: 'Doubted style low', second_read: { says: 'doubted', why: doubt, at: null } },
      // A read of a shape the plugin does not know is no read: the low is folded as any other.
      { finding_id: 'f_3', severity: 'low', file: 'a.ts', line: 3, title: 'Style low with a read off the list', second_read: { says: 'later', why: 'never' } },
      // A class line has no place for the label either; a word off the list is no label, and that low is folded.
      { finding_id: 'f_4', severity: 'low', file: 'a.ts', line: 4, title: 'Style low that was medium', reported_severity: 'medium' },
      { finding_id: 'f_5', severity: 'low', file: 'a.ts', line: 5, title: 'Style low with a word off the list', reported_severity: 'low' }]
    const ids = findings.map(f => f.finding_id)
    const low_groups = [{ class: 'style', count: 5, finding_ids: ids }]
    // In the notes group, and in the one list of an answer with no groups.
    for (const groups of [[{ group: 'notes', count: 5, finding_ids: ids }], undefined]) {
      const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
        props: { tool_use_id: 't1', tool: GET, output: JSON.stringify({ ...JSON.parse(done), findings, low_groups, groups }), isErrored: false } } as never)
      const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n').split('\n')
      expect(lines.filter(l => /^● .* f_\d |second read|style \d|Rename|off the list/.test(l)).map(l => l.replace(/^● \w+\s+/, '').trim()), String(!!groups))
        .toEqual(['f_2  Doubted style low', doubt, 'f_4  Style low that was medium  · first reported medium', 'style 3: f_1, f_3, f_5'])
      await ui.unmount()
    }
  })

  test(`a groups list that names nothing drawable leaves the card as one list on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    for (const groups of [[], 'blocking', [{ group: 'blocking', finding_ids: ['f_9'] }], [{ group: 'later', finding_ids: ['f_9'] }], [{ group: 'notes' }], [null, 7]]) {
      const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
        props: { tool_use_id: 't1', tool: GET, output: JSON.stringify({ ...JSON.parse(done), groups }), isErrored: false } } as never)
      const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
      expect(texts, JSON.stringify(groups)).not.toMatch(/^(Blocking|Other lows|Notes|Other findings): /m)
      expect(texts.indexOf('Refund retried twice')).toBeLessThan(texts.indexOf('Log line leaks'))
      expect(texts.indexOf('Refund retried twice')).toBeGreaterThanOrEqual(0)
      await ui.unmount()
    }
  })

  test(`an answer whose groups this plugin does not know draws every finding in full under the leftovers heading on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    // A newer server: the only group is one this plugin has no name for. Its findings are not folded into class lines
    // (the one list of an answer with no groups would fold the style low), and they do not go without a heading.
    const newer = JSON.stringify({ ...JSON.parse(done), findings: [
      { finding_id: 'f_1', severity: 'high', file: 'a.ts', line: 1, title: 'Refund retried twice on timeout' },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 2, title: 'Rename the helper' }],
      groups: [{ group: 'later', count: 2, finding_ids: ['f_1', 'f_2'] }],
      low_groups: [{ class: 'style', count: 1, finding_ids: ['f_2'] }] })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't1',
      props: { tool_use_id: 't1', tool: GET, output: newer, isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(texts.match(/^[A-Z][a-z ]+: \d+$/gm)).toEqual(['Other findings: 2'])
    expect(texts.indexOf('Other findings: 2')).toBeLessThan(texts.indexOf('Refund retried twice on timeout'))
    expect(texts.indexOf('Refund retried twice on timeout')).toBeLessThan(texts.indexOf('Rename the helper'))
    expect(texts).not.toMatch(/style \d+:/)
    expect(texts).not.toContain('later')
  })

  test(`a finding with a filed species shows its name and links to its page on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const withSpecies = JSON.stringify({ ...JSON.parse(done), findings: [
      { finding_id: 'f_1', severity: 'high', file: 'billing/refund.ts', line: 88, title: 'Refund retried twice on timeout',
        species: { slug: 'lost-update', name: 'Lost update', url: 'https://mcp.ohmybug.ai/bugs/lost-update' } },
      { finding_id: 'f_2', severity: 'low', file: 'a.ts', line: 3, title: 'Log line leaks the email domain' },
      { finding_id: 'f_3', severity: 'low', file: 'b.ts', line: 4, title: 'A third',
        species: { slug: 'x', name: 'Not a web page', url: 'javascript:alert(1)' } },
    ] })
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't3',
      props: { tool_use_id: 't3', tool: GET, output: withSpecies, isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(texts).toContain('Lost update')
    expect(texts, 'the species rides on the finding line').toMatch(/Refund retried twice on timeout\s+· /)
    const links = await ui.findAll({ type: 'Link' })
    expect(links.map(l => (l as unknown as { props?: { href?: string } }).props?.href),
      'links are built from the slug; the server URL is never drawn').toEqual(['https://mcp.ohmybug.ai/bugs/lost-update', 'https://mcp.ohmybug.ai/bugs/x'])
  })

  test(`the mascot is drawn only from the server's field, pixels on the terminal only, on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    // A hostile `url` rides along: the link must still be the one built from the slug.
    const mascot = { slug: 'silent-fallback', name: 'Silent Fallback', new: true, caught: 7, total: 120, url: 'javascript:alert(1)',
      sprite: { color: '#22e36a', rows: ['.##.', '#oo#', '#..#', '.##.'] } }
    const mount = async (rid: string, m: unknown) => {
      const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: rid,
        props: { tool_use_id: rid, tool: GET, output: JSON.stringify({ ...JSON.parse(done), ...(m === undefined ? {} : { mascot: m }) }), isErrored: false } } as never)
      const hrefs = (await ui.findAll({ type: 'Link' })).map(l => (l as unknown as { props?: { href?: string } }).props?.href)
      return Object.assign((await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n'), { hrefs })
    }
    const drawn = await mount('m1', mascot)
    expect(drawn.hrefs, 'the mascot link is built from the slug; the server url is never drawn').toEqual(['https://mcp.ohmybug.ai/bugs/silent-fallback'])
    expect(String(drawn)).not.toContain('javascript')
    expect(String(await mount('m0', { ...mascot, new: false }))).toContain('in your Bugarium · 7 of 120 caught')
    expect(String(drawn)).toContain('Silent Fallback — new!')
    expect(String(drawn)).toContain('new to your Bugarium · 7 of 120 caught')
    expect(String(drawn).includes('▀') || String(drawn).includes('▄'), 'pixels on the terminal, none elsewhere').toBe(surface === 'terminal')
    // No field, or any part that does not read, draws no mascot at all: the plugin never picks one itself.
    for (const [rid, m] of [['m2', undefined], ['m3', { ...mascot, caught: 121 }], ['m4', { ...mascot, new: 'yes' }],
      ['m5', { ...mascot, slug: 'Silent Fallback' }], ['m6', { ...mascot, sprite: { color: '#22e36a', rows: ['.##', '#o#', '#..'] } }],
      ['m7', { ...mascot, sprite: { color: 'red', rows: ['.##.', '#oo#'] } }], ['m8', { ...mascot, caught: 1.5 }],
      ['m9', { ...mascot, sprite: { color: '#22e36a', rows: ['.##.', '#o#'] } }], ['ma', { ...mascot, sprite: { color: '#22e36a', rows: ['.#x.', '#oo#'] } }],
      ['mb', { ...mascot, sprite: { color: '#22e36a', rows: ['#'.repeat(25), '#'.repeat(25)] } }],
      ['mc', { ...mascot, sprite: { color: '#22e36a', rows: Array(26).fill('##') } }]] as const) {
      const t = String(await mount(rid, m))
      expect(t, `${rid}: no mascot`).not.toContain('Silent Fallback')
      expect(t, `${rid}: the head line stays`).toContain('fast hunt rev_1 · done · 2 findings')
    }
  })

  test(`an answer the card cannot read is drawn by the engine on ${surface}`, async ($, on) => {
    mock.store(on)
    engine(on)
    const ui = await $.ui.mount({ plugin: 'bughunter', surface, component: 'ToolResult', requestId: 't2',
      props: { tool_use_id: 't2', tool: GET, output: 'not json', isErrored: false } } as never)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(texts).not.toContain('hunt')
  })
}

const card = ($: Dollar, output: string) => drawn($, 'ToolResult', { tool_use_id: 'g1', tool: GET, output, isErrored: false }, 'g1')

test('the card points above the prompt only when the deep band is drawn for that hunt', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const offered = findingsWith({ deep_offer: { pitch: 'Go deep.' } })
  on('tool.call', { tool: GET }, async () => ({ result: { content: [] }, text: offered }))
  world(on, JSON.stringify({ status: 'running' }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  // Untracked: no band, so nothing to point at.
  expect(await card($, offered)).toContain('a deep hunt is on offer')
  expect(await card($, offered)).not.toContain('see above the prompt')
  await $.tool.call({ tool: SUBMIT } as never)
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await card($, offered)).toContain('a deep hunt is on offer (see above the prompt)')
})

test('with OHMYBUG_AUTO_RESUME=1, a hunt that finishes during a turn resumes when the turn ends', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await drawn($, 'PromptHint', { isDraft: false, isWorking: true, hint: '' })
  await clock.advance(75_000)
  expect(seen.prompts).toHaveLength(0)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(seen.prompts).toEqual(['The OhMyBug hunt rev_1 is done. Read it with get_findings (review_id rev_1) and continue the bughunter flow.'])
  expect(await band($)).toBe('engine drawing')
})

test('with OHMYBUG_AUTO_RESUME=1, a draft in the prompt is never overrun', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  const seen = world(on, JSON.stringify({ status: 'done', findings: 2 }))
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await drawn($, 'PromptHint', { isDraft: true, isWorking: false, hint: '' })
  await clock.advance(75_000)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  expect(seen.prompts).toHaveLength(0)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
})

// The server's read journal is the fact; this session's `seen` is a guess.
const readElsewhere = JSON.stringify({ status: 'done', findings: 2, read_after_done: true, judged: false })
const judgedOnly = JSON.stringify({ status: 'done', findings: 2, read_after_done: false, judged: true })
const unreadDone = JSON.stringify({ status: 'done', findings: 2, read_after_done: false, judged: false })
const idle = ($: Dollar, working = false) => drawn($, 'PromptHint', { isDraft: false, isWorking: working, hint: '' })
const endTurn = ($: Dollar) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)

test('a hunt the server says was already read raises nothing here and owes nothing here', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  composeBeneath(on)
  const seen = world(on, readElsewhere)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await idle($)
  await clock.advance(75_000)
  expect(seen.toasts).toEqual([])
  expect(seen.prompts).toEqual([])
  expect(await band($)).toBe('engine drawing')
  // Read, not judged, by someone else: this session is not told to verify findings it never read.
  expect(await nextStep($)).toBe('')
  expect(seen.status.at(-1)).toBeUndefined()
  // ...until it reads them itself: then the verdicts are its own to send.
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await nextStep($)).toContain('confirm_findings for rev_1')
})

test('a hunt judged elsewhere stays judged when this session reads it later', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  composeBeneath(on)
  const seen = world(on, judgedOnly)
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(await buttons($)).toEqual([])
  await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
  expect(await nextStep($)).toBe('')
  expect(seen.prompts).toEqual([])
})

test('a done hunt read elsewhere after its band went up loses the band and its unread status on the next slow poll', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, [unreadDone, readElsewhere])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
  expect(seen.status.at(-1)).toContain('rev_1 done')
  await clock.advance(240_000)
  expect(await buttons($)).toEqual([])
  expect(await band($)).toBe('engine drawing')
  expect(seen.status.at(-1)).toBeUndefined()
  expect(seen.prompts).toEqual([])
})

test('with OHMYBUG_AUTO_RESUME=1, a hunt read elsewhere before the turn ends is not resumed, and the turn end makes no network call', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { OHMYBUG_AUTO_RESUME: '1' })
  let fetches = 0
  const seen = world(on, async () => { fetches++; return fetches === 1 ? unreadDone : readElsewhere })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await idle($, true)
  await clock.advance(75_000)
  await clock.advance(240_000)
  const before = fetches
  await endTurn($)
  expect(fetches).toBe(before)
  expect(seen.prompts).toEqual([])
})

test('without auto-resume, a hunt held through a turn and read elsewhere meanwhile gets no band at its end', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  world(on, [unreadDone, readElsewhere])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await idle($, true)
  await clock.advance(75_000)
  await clock.advance(240_000)
  await endTurn($)
  expect(await band($)).toBe('engine drawing')
})

test('a status URL that fails on the slow poll leaves the nudge as it was', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  const seen = world(on, [unreadDone, 'not json'])
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await clock.advance(240_000)
  expect(await band($)).toContain('Hunt rev_1 is done')
  expect(await buttons($)).toEqual([])
  expect(seen.prompts).toHaveLength(0)
})

test('a read here while the slow poll is in flight wins over the server saying it was read', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, {})
  composeBeneath(on)
  let fetches = 0
  world(on, async () => {
    fetches++
    if (fetches === 1) return unreadDone
    // This session's own read lands during the fetch; the server then counts it.
    await $.tool.call({ tool: GET, review_id: 'rev_1' } as never)
    return readElsewhere
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal' } as never)
  await $.tool.call({ tool: SUBMIT } as never)
  await clock.advance(75_000)
  await clock.advance(240_000)
  expect(fetches).toBe(2)
  expect(await nextStep($)).toContain('confirm_findings for rev_1')
})
