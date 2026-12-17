// Interaction regressions from the redesign audit, exercised in isolated Electron.
const assert = require('node:assert/strict')

const ADD_TEXT = 'Añadir texto en el cabezal'
const LABEL_SEARCH = 'Buscar acción, clip o texto'
const SIZE = 3600
const clip = (id, text, start, end, fields = {}) => ({
  id, text, start, end, source: 'manual',
  style: { fontFamily: 'Anton', fontSize: 48, color: '#FFFFFF', italic: false, x: 0.5, y: 0.5, align: 'center' },
  ...fields
})
const lookup = (doc, id) => doc.tracks.flatMap(track => track.clips).find(item => item.id === id)
const setDoc = (api, doc) => api('/command', { force: true, commands: [{ op: 'setDoc', doc }] })
const choose = (api, id, t) => api('/command', { commands: [{ op: 'select', clipId: id }, { op: 'setPlayhead', t }] })
const timeline = page => page.getByRole('region', { name: 'Línea de tiempo', exact: true })
const timelineClip = (page, text) => timeline(page).getByRole('listitem', { name: new RegExp(`^(Texto|Subtítulo), ${text},`) })
const properties = page => page.getByRole('complementary', { name: 'Propiedades', exact: true })
const panel = (page, name) => page.getByRole('tabpanel', { name, exact: true })

async function until(predicate, description) {
  const end = Date.now() + 7000
  do {
    const result = await predicate()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 40))
  } while (Date.now() < end)
  assert.fail(description)
}

async function mouseDownOnClip(page, text, position = 0.5) {
  const locator = timelineClip(page, text)
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  assert.ok(box)
  const x = box.x + box.width * position
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  return { x, y }
}

// #1 — close pointer gestures across deletion, cancellation, loss of capture
// and unmount. Group numeric edits only for their own field lifetime.
async function gestures({ page, api, empty, project }) {
  await page.keyboard.press('Alt+1')
  const title = clip('audit-drag', 'Arrastre', 0, 4)
  const doc = project([title])
  for (const prior of [false, true]) {
    await setDoc(api, doc)
    if (prior) await api('/command', { op: 'update', clipId: title.id, patch: { text: 'Arrastre previo' } })
    const text = prior ? 'Arrastre previo' : title.text
    const point = await mouseDownOnClip(page, text)
    await page.mouse.move(point.x + 70, point.y, { steps: 2 })
    await page.keyboard.press('Delete')
    await page.mouse.up()
    assert.equal(lookup((await api('/doc')).doc, title.id), undefined)
    await page.keyboard.press('Control+z')
    assert.equal(lookup((await api('/doc')).doc, title.id)?.text, text)
    await api('/command', { op: 'setPlayhead', t: 0.5 })
    if (prior) {
      await page.keyboard.press('Control+z')
      assert.equal(lookup((await api('/doc')).doc, title.id)?.text, title.text)
    }
  }

  await setDoc(api, doc)
  const point = await mouseDownOnClip(page, title.text)
  await page.mouse.move(point.x + 130, point.y, { steps: 4 })
  await page.mouse.up()
  assert.ok(lookup((await api('/doc')).doc, title.id).start > 0)
  await page.keyboard.press('Control+z')
  assert.equal(lookup((await api('/doc')).doc, title.id).start, 0)
  assert.equal(await page.getByRole('button', { name: 'Deshacer', exact: true }).isDisabled(), true)

  await choose(api, title.id, 0)
  const edge = await mouseDownOnClip(page, title.text, 0.98)
  await page.mouse.move(edge.x - 25, edge.y)
  const trimmedEnd = lookup((await api('/doc')).doc, title.id).end
  assert.ok(trimmedEnd < title.end, 'El tirador no recortó el clip')
  await page.keyboard.press('Delete')
  await page.mouse.up()
  await page.keyboard.press('Control+z')
  assert.equal(lookup((await api('/doc')).doc, title.id).end, trimmedEnd)
  await page.keyboard.press('Control+z')
  assert.equal(lookup((await api('/doc')).doc, title.id).end, title.end)

  for (const interruption of ['cancel', 'lost', 'unmount']) {
    const distant = clip('audit-distant', 'Destino', 600, 601)
    await setDoc(api, interruption === 'unmount' ? project([title, distant]) : doc)
    const target = timelineClip(page, title.text)
    await target.evaluate(element => element.addEventListener('pointerdown', event => {
      element.dataset.smokePointer = String(event.pointerId)
    }, { once: true }))
    const start = await mouseDownOnClip(page, title.text)
    await page.mouse.move(start.x + 65, start.y)
    if (interruption === 'unmount') {
      // Moving keyboard focus far away virtualizes the original clip away.
      await page.keyboard.press('ArrowRight')
      await target.waitFor({ state: 'detached' })
    } else {
      await target.evaluate((element, kind) => {
        const pointerId = Number(element.dataset.smokePointer)
        assertCaptured(element, pointerId)
        if (kind === 'cancel') element.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }))
        else element.releasePointerCapture(pointerId)
        function assertCaptured(node, id) {
          if (!node.hasPointerCapture(id)) throw new Error('No se capturó el puntero')
        }
      }, interruption)
      await page.mouse.move(start.x + 100, start.y)
    }
    await api('/command', { op: 'setPlayhead', t: 0.5 })
    await page.mouse.up()
    assert.equal(lookup((await api('/doc')).doc, title.id).start, 0)
  }

  const fieldInterruptions = ['pestaña', 'selección', 'borrado']
  for (const interruption of fieldInterruptions) {
    const other = clip('audit-field-other', 'Otro texto', 8, 9)
    await setDoc(api, project([title, other]))
    await choose(api, title.id, 0)
    await page.keyboard.press('Alt+2')
    if (interruption === 'selección') {
      // Open the list before focusing the spinbutton. The gesture under test
      // must still end through a selection change, not a pointer blur.
      await panel(page, 'Textos').getByRole('tab', { name: 'Lista', exact: true }).click()
    }
    const show = page.getByRole('button', { name: 'Mostrar Propiedades', exact: true })
    if (await show.isVisible()) await show.click()
    const props = properties(page)
    await props.getByRole('tab', { name: 'Texto', exact: true }).click()
    const field = props.getByRole('spinbutton', { name: 'Mover entero a' })
    await field.fill('1')
    assert.equal(lookup((await api('/doc')).doc, title.id).start, 1)
    // Programmatic activation avoids a pointer-induced blur before the field unmounts.
    const dismissal = interruption === 'pestaña' ? props.getByRole('tab', { name: 'Estilo', exact: true }) :
      interruption === 'selección' ? panel(page, 'Textos').getByRole('button', { name: /^Otro texto,/ }) :
      timeline(page).getByRole('button', { name: 'Borrar', exact: true })
    await dismissal.evaluate(control => control.click())
    await api('/command', { op: 'setPlayhead', t: 1 })
    await page.keyboard.press('Control+z')
    if (interruption === 'borrado') {
      assert.equal(lookup((await api('/doc')).doc, title.id).start, 1)
      await page.keyboard.press('Control+z')
    }
    assert.equal(lookup((await api('/doc')).doc, title.id).start, 0)
  }
  await setDoc(api, empty)
  return { deletionWithAndWithoutHistory: true, dragUndoSteps: 1, trimUndoSteps: 2, interruptions: ['cancel', 'lost', 'unmount'], fieldInterruptions }
}

// #2 and #10 — the batch, card and selected clip agree, and Retocar/Intro
// actually open and focus an editable control in folded Properties.
async function review({ page, api, project }) {
  const one = clip('audit-one', 'Lote Uno', 0, 1, { origin: { by: 'agent', batch: 'uno', label: 'Uno' } })
  const two = clip('audit-two', 'Lote Dos', 4, 5, { origin: { by: 'agent', batch: 'dos', label: 'Dos' } })
  const other = clip('audit-other', 'Fuera de revisión', 6, 7)
  await setDoc(api, project([one, two, other]))
  await choose(api, one.id, 0.5)
  await page.keyboard.press('Alt+5')
  const root = panel(page, 'Revisión')
  const batch = root.getByRole('combobox', { name: 'Lote' })
  const card = root.getByRole('group', { name: 'Pieza actual' })
  const agree = async (item) => {
    await card.getByText(`«${item.text}»`, { exact: true }).waitFor()
    const { selectedClipId, playhead } = await api('/doc')
    assert.equal(selectedClipId, item.id)
    assert.equal(playhead, item.start)
  }
  await batch.selectOption('dos')
  await agree(two)
  await batch.focus()
  const switchKey = await batch.evaluate(select => select.selectedIndex === 0 ? 'ArrowDown' : 'ArrowUp')
  await page.keyboard.press(switchKey)
  await agree(one)
  await root.getByRole('heading', { name: 'Revisión', exact: true }).focus()
  await page.keyboard.press('a')
  const accepted = (await api('/doc')).doc
  assert.equal(lookup(accepted, one.id).origin.accepted, true)
  assert.equal(lookup(accepted, two.id).origin.accepted, undefined)

  await batch.selectOption('dos')
  await agree(two)
  await choose(api, other.id, other.start)
  await timelineClip(page, other.text).focus()
  await page.keyboard.press('a')
  assert.equal(lookup((await api('/doc')).doc, two.id).origin.accepted, undefined)
  await page.keyboard.press('Delete')
  const foreign = (await api('/doc')).doc
  assert.ok(lookup(foreign, one.id) && lookup(foreign, two.id))
  assert.equal(lookup(foreign, other.id), undefined)
  await batch.selectOption('uno')
  await batch.selectOption('dos')
  await agree(two)
  await timelineClip(page, two.text).focus()
  await page.keyboard.press('Delete')
  assert.ok(lookup((await api('/doc')).doc, one.id))
  assert.equal(lookup((await api('/doc')).doc, two.id), undefined)
  await api('/command', { op: 'undo' })

  const originalViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const fold = page.getByRole('button', { name: 'Plegar Propiedades', exact: true })
  const methods = ['Retocar', 'Enter']
  try {
    for (const narrow of [false, true]) {
      if (narrow) {
        await page.setViewportSize({ width: 900, height: originalViewport.height })
        await page.waitForFunction(() => innerWidth < 1000)
      }
      for (const method of methods) {
        if (await fold.isVisible()) await fold.click()
        await page.keyboard.press('Alt+5')
        if (await batch.inputValue() !== 'dos') await batch.selectOption('dos')
        await card.getByText('«Lote Dos»', { exact: true }).waitFor()
        assert.equal((await api('/doc')).selectedClipId, two.id)
        if (method === 'Retocar') await card.getByRole('button', { name: 'Retocar', exact: true }).click()
        else {
          await root.getByRole('heading', { name: 'Revisión', exact: true }).focus()
          await page.keyboard.press('Enter')
        }
        await until(() => properties(page).evaluate(element => element.contains(document.activeElement) &&
          document.activeElement.matches('textarea:not([readonly]), input:not([readonly]), select')), 'Propiedades no recibió foco en un campo editable')
        assert.equal((await api('/doc')).selectedClipId, two.id)
        await properties(page).getByRole('heading', { name: 'Texto «Lote Dos»', exact: true }).waitFor()
      }
    }
  } finally {
    await page.setViewportSize(originalViewport)
    await page.keyboard.press('Alt+1')
  }
  return { sameBatchSelectionAndPlayhead: true, foreignDelete: true, retouch: methods, widths: [originalViewport.width, 900] }
}

async function search(page, text) {
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: LABEL_SEARCH })
  await dialog.getByRole('combobox', { name: LABEL_SEARCH }).fill(text)
  const option = dialog.getByRole('option', { name: new RegExp(`^${text}`) })
  await option.waitFor()
  return { dialog, option }
}

// #11 — insertion by both normal entry points, with zero, one locked or two tracks.
async function addText({ page, api, empty, textTrack }) {
  for (const state of ['missing', 'locked', 'second-open', 'both-locked']) {
    const tracks = empty.tracks.filter(track => track.kind !== 'text')
    if (state !== 'missing') tracks.push({ ...textTrack, locked: true })
    if (state === 'second-open' || state === 'both-locked') {
      tracks.push({ ...textTrack, id: 'audit-second-text', locked: state === 'both-locked' })
    }
    const doc = { ...empty, tracks }
    for (const entry of ['button', 'palette']) {
      await setDoc(api, doc)
      await page.keyboard.press('Alt+2')
      const button = panel(page, 'Textos').getByRole('button', { name: ADD_TEXT, exact: true })
      await button.waitFor()
      const reason = state === 'missing' ? 'Añade antes una pista de texto' : 'Todas las pistas de texto están bloqueadas'
      const enabled = state === 'second-open'
      assert.equal(await button.isEnabled(), enabled)
      if (!enabled) {
        const description = await button.evaluate(element => document.getElementById(element.getAttribute('aria-describedby'))?.textContent)
        assert.equal(description, reason)
      }
      if (entry === 'button' && enabled) await button.click()
      if (entry === 'palette') {
        const { dialog, option } = await search(page, ADD_TEXT)
        if (enabled) {
          await page.keyboard.press('Enter')
          await dialog.waitFor({ state: 'detached' })
        } else {
          assert.equal(await option.getAttribute('aria-disabled'), 'true')
          assert.match(await option.innerText(), new RegExp(reason))
          await page.keyboard.press('Enter')
          assert.equal(await dialog.isVisible(), true)
          await page.keyboard.press('Escape')
        }
      }
      if (enabled) {
        const result = await until(async () => {
          const data = await api('/doc')
          return data.selectedClipId && data
        }, `Añadir texto desde ${entry} no seleccionó ningún clip`)
        assert.equal(result.doc.tracks.find(track => track.id === textTrack.id).clips.length, 0)
        assert.equal(result.doc.tracks.find(track => track.id === 'audit-second-text').clips[0].id, result.selectedClipId)
      } else {
        const result = await api('/doc')
        assert.equal(result.selectedClipId, null)
        assert.equal(result.doc.tracks.flatMap(track => track.clips).length, 0)
      }
    }
  }
  return { entryPoints: ['Texto', 'Ctrl+K'], states: ['sin pista', 'una bloqueada', 'segunda desbloqueada', 'ambas bloqueadas'] }
}

function longTexts() {
  return Array.from({ length: SIZE }, (_, index) => clip(
    `audit-long-${index}`, `Texto largo ${(index + 1).toString().padStart(4, '0')}`,
    index, index + 1, { origin: { by: 'agent', batch: 'hora', label: 'Hora' } }
  ))
}

// #15 — instrument full timeline sorts during playback and exercise navigation.
async function timelinePerformance({ page, api, project }) {
  const items = longTexts()
  await page.keyboard.press('Alt+1')
  await setDoc(api, project(items))
  const viewport = timeline(page).getByRole('listitem', { name: /^Texto, Texto largo 0001,/ })
  await viewport.waitFor()
  const zoom = timeline(page).getByRole('button', { name: 'Acercar', exact: true })
  await zoom.click()
  const laneName = await viewport.evaluate(node => node.closest('[role="list"]').getAttribute('aria-label'))
  const header = timeline(page).getByRole('list', { name: laneName, exact: true })
  const scroll = (offset) => header.evaluate((node, left) => {
    const host = node.closest('.overflow-auto')
    if (left !== null) host.scrollLeft = left
    return host.scrollLeft
  }, offset)
  await scroll(0)
  await choose(api, null, 0.5)
  await page.evaluate(size => {
    const sort = Array.prototype.sort
    window.auditSorts = 0
    Array.prototype.sort = function (...args) {
      if (this.length === size && this[0]?.id && Number.isFinite(this[0]?.start) &&
        Number.isFinite(this[0]?.end) && Object.keys(this[0]).length === 3) window.auditSorts++
      return sort.apply(this, args)
    }
    window.restoreAuditSort = () => { Array.prototype.sort = sort }
  }, SIZE)
  const viewer = page.getByRole('main', { name: 'Visor', exact: true })
  let sortCount
  try {
    await setDoc(api, project(items))
    await page.waitForFunction(() => window.auditSorts > 0)
    await choose(api, null, 0.5)
    await page.evaluate(() => { window.auditSorts = 0 })
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click()
    await until(async () => (await api('/doc')).playhead >= 1.5, 'La reproducción no avanzó un segundo')
    await viewer.getByRole('button', { name: 'Pausar', exact: true }).click()
    sortCount = await page.evaluate(() => window.auditSorts)
    assert.equal(sortCount, 0, 'La reproducción reconstruyó el orden completo')
    await choose(api, null, 100)
    const before = await scroll(0)
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click()
    await until(async () => (await scroll(null)) > before, 'El cabezal no provocó el desplazamiento automático')
    await viewer.getByRole('button', { name: 'Pausar', exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('#timeline [role="listitem"][tabindex="0"]').length === 1)
    const visibleTab = await header.evaluate(node => node.querySelector('[tabindex="0"]').getAttribute('aria-label'))
    assert.doesNotMatch(visibleTab, /Texto largo 0001,/)
  } finally {
    await page.evaluate(() => window.restoreAuditSort())
  }

  await scroll(0)
  await viewport.focus()
  await page.keyboard.press('ArrowRight')
  assert.equal((await api('/doc')).selectedClipId, items[1].id)
  await page.keyboard.press('End')
  assert.equal((await api('/doc')).selectedClipId, items.at(-1).id)
  await page.keyboard.press('Home')
  assert.equal((await api('/doc')).selectedClipId, items[0].id)
  await page.keyboard.press('F6')
  assert.ok(await page.getByRole('banner', { name: 'Barra superior', exact: true }).evaluate(node => node.contains(document.activeElement)))
  return { fullSortsPerSecond: sortCount, autoscroll: true, total: SIZE }
}

// #16 — count mounted rows and visit the last item with End and Enter.
async function panelRows({ page, api, project }) {
  const items = longTexts()
  await setDoc(api, project(items))
  await choose(api, items[0].id, 0)
  const rows = {}
  for (const name of ['Textos', 'Revisión']) {
    await page.keyboard.press(name === 'Textos' ? 'Alt+2' : 'Alt+5')
    const root = panel(page, name)
    if (name === 'Textos') await root.getByRole('tab', { name: 'Lista', exact: true }).click()
    const list = root.getByRole('list', { name: name === 'Textos' ? 'Textos del proyecto' : 'Hora', exact: true })
    const first = list.getByRole('button', { name: /Texto largo 0001/ })
    await first.waitFor()
    const atStart = await list.getByRole('listitem').count()
    assert.ok(atStart > 0 && atStart < 60, `${name} montó ${atStart} filas`)
    const filterName = name === 'Textos' ? 'Filtrar textos' : 'Filtrar piezas'
    const filter = name === 'Textos' ? /^Del agente/ : /^Pendientes/
    const totals = root.getByRole('group', { name: filterName }).getByRole('button', { name: filter })
    assert.match(await totals.innerText(), /3600/)
    await totals.click()
    await first.focus()
    await page.keyboard.press('End')
    const last = list.getByRole('button', { name: /Texto largo 3600/ })
    await last.waitFor()
    assert.ok(await last.evaluate(node => node === document.activeElement))
    assert.equal(await last.evaluate(node => node.parentElement.getAttribute('aria-posinset')), String(SIZE))
    await page.keyboard.press('Enter')
    assert.equal((await api('/doc')).selectedClipId, items.at(-1).id)
    const atEnd = await last.evaluate(node => node.closest('ul').querySelectorAll('li').length)
    assert.ok(atEnd > 0 && atEnd < 60, `${name} montó ${atEnd} filas al final`)
    rows[name] = { start: atStart, end: atEnd }
    await choose(api, items[0].id, 0)
  }
  return { total: SIZE, mountedRows: rows }
}

// #18 — route the palette to Silencios and focus inside its tool.
async function silenceRoute({ page, api, empty }) {
  await setDoc(api, empty)
  for (const source of ['Medios', 'Música']) {
    if (source === 'Medios') await page.keyboard.press('Alt+1')
    else await panel(page, 'Audio').getByRole('tab', { name: 'Música', exact: true }).click()
    const { dialog } = await search(page, 'Quitar silencios')
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'detached' })
    const tool = panel(page, 'Audio').getByRole('tabpanel', { name: 'Silencios', exact: true }).getByRole('group', { name: 'Quitar silencios' })
    await tool.waitFor()
    assert.equal(await panel(page, 'Audio').getByRole('tab', { name: 'Silencios', exact: true }).getAttribute('aria-selected'), 'true')
    assert.ok(await tool.evaluate(node => node.contains(document.activeElement)))
  }
  return { from: ['Medios', 'Música'], focused: 'Quitar silencios' }
}

async function auditA({ page, api }) {
  const before = await api('/doc')
  const base = before.doc
  const rail = page.getByRole('tablist', { name: 'Riel de paneles', exact: true })
  const activeTab = rail.getByRole('tab', { selected: true })
  const previousPanel = await activeTab.count() ? await activeTab.evaluate(tab => tab.querySelector('span').textContent) : null
  const hadProperties = await properties(page).isVisible()
  const empty = {
    ...base, assets: [], markers: [], sequences: [],
    tracks: base.tracks.map(track => ({ ...track, locked: false, hidden: false, clips: [] }))
  }
  const textTrack = empty.tracks.find(track => track.kind === 'text')
  const project = clips => ({ ...empty, tracks: empty.tracks.map(track => track === textTrack ? { ...track, clips } : track) })
  const context = { page, api, empty, textTrack, project }
  const result = {
    gestures: await gestures(context),
    review: await review(context),
    addText: await addText(context),
    timelinePerformance: await timelinePerformance(context),
    panelRows: await panelRows(context),
    silenceRoute: await silenceRoute(context)
  }
  await setDoc(api, base)
  await choose(api, before.selectedClipId, before.playhead)
  if (previousPanel) {
    const previousTab = rail.getByRole('tab', { name: previousPanel, exact: true })
    if (await previousTab.getAttribute('aria-selected') !== 'true') await previousTab.click()
  } else if (await activeTab.count()) await activeTab.click()
  if (hadProperties !== await properties(page).isVisible()) {
    await page.getByRole('button', { name: hadProperties ? 'Mostrar Propiedades' : 'Plegar Propiedades', exact: true }).click()
  }
  return result
}

module.exports = { auditA }
