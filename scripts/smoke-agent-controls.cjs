const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function agentControls({ page, api, profile, project }) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const screenshots = path.join(profile, 'agent-controls')
  await fs.mkdir(screenshots)
  const accessibility = {}
  const scan = async name => {
    accessibility[name] = await page.evaluate(async tags =>
      (await axe.run(document, { runOnly: { type: 'tag', values: tags } })).violations.map(violation => ({
        id: violation.id,
        nodes: violation.nodes.map(node => ({ target: node.target, summary: node.failureSummary }))
      })), AXE_TAGS)
    assert.deepEqual(accessibility[name], [], name + '\n' + JSON.stringify(accessibility[name], null, 2))
  }
  const capture = name => page.screenshot({ path: path.join(screenshots, name + '.png'), animations: 'disabled' })
  const read = async () => (await api('/doc')).doc
  const clip = (doc, id) => doc.tracks.flatMap(track => track.clips).find(item => item.id === id)
  const undo = async before => {
    await page.getByRole('button', { name: 'Deshacer', exact: true }).click()
    assert.deepEqual(await read(), before)
  }
  const select = clipId => api('/command', { op: 'select', clipId })
  const fillColor = (locator, color) => locator.evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, color)
  const description = locator => locator.evaluate(element =>
    document.getElementById(element.getAttribute('aria-describedby'))?.textContent ?? '')

  const fixture = structuredClone(project)
  const videoTrack = fixture.tracks.find(track => track.kind === 'video' && track.clips.length)
  const audioTrack = fixture.tracks.find(track => track.kind === 'audio' && track.clips.length)
  const textTrack = fixture.tracks.find(track => track.kind === 'text')
  const style = textTrack.clips[0].style
  const origin = { by: 'agent', batch: 'reel-01', label: 'Gancho y subtítulos' }
  const video = { ...videoTrack.clips[0], id: 'agent-video', start: 0, linkId: 'fixture-link',
    origin: { ...origin, ref: 'reel:video:1' }, effect: { type: 'shake', intensity: 0.65, freq: 8 } }
  const audio = { ...audioTrack.clips[0], id: 'agent-audio', start: 0, linkId: 'fixture-link',
    origin: { ...origin, touchedByUser: true } }
  const title = { id: 'agent-text', text: 'Hola cámara', start: 0.25, end: 1.25, source: 'agent', style,
    speaker: 'Javier', karaoke: true, words: [{ text: 'Hola', start: 0, end: 0.45 }, { text: 'cámara', start: 0.45, end: 1 }],
    origin: { ...origin, ref: 'reel:text:1' } }
  const userText = { id: 'user-text', text: 'Otro plano', start: 0.5, end: 0.98, source: 'manual', style: { ...style, y: 0.6, color: '#ffffff' },
    speaker: 'Javier', origin: { by: 'user' } }
  const transcription = { id: 'spoken-text', text: 'Segunda voz', start: 1, end: 2, source: 'transcription', style: { ...style, y: 0.72 },
    speaker: 'Otra voz', origin: { ...origin, batch: 'reel-02' } }
  const fx = { id: 'agent-fx', start: 1.3, end: 1.7, effect: { type: 'flash', intensity: 0.5 }, origin: { by: 'agent' } }
  videoTrack.clips = [video]
  audioTrack.clips = [audio]
  textTrack.name = 'Títulos'
  textTrack.clips = [title]
  fixture.tracks = fixture.tracks.filter(track => !['video', 'audio', 'text', 'effect'].includes(track.kind) || [videoTrack, audioTrack, textTrack].includes(track))
  fixture.tracks.push({ id: 'other-text', name: 'Subtítulos', kind: 'text', clips: [userText, transcription] })
  fixture.tracks.push({ id: 'agent-fx-track', name: 'Video FX', kind: 'effect', clips: [fx] })

  await api('/command', { force: true, op: 'setDoc', doc: fixture })
  await api('/command', { commands: [{ op: 'select', clipId: userText.id }, { op: 'setPlayhead', t: 0.75 }] })
  const initial = await api('/doc')
  const currentClips = () => page.locator('#timeline [role="listitem"][aria-current="true"]')
  const agentTab = page.getByRole('tab', { name: 'Revisión', exact: true })
  const panelRail = page.getByRole('tablist', { name: 'Riel de paneles' })
  await panelRail.locator('[role="tab"][tabindex="0"]').press('End')
  await page.keyboard.press('ArrowUp')
  assert.equal(await agentTab.getAttribute('aria-selected'), 'true')
  const panel = page.getByRole('tabpanel', { name: 'Revisión' })
  // Opening Revisión makes the first pending piece of the batch current:
  // selected (with its linked audio) and under the playhead.
  const card = panel.getByRole('group', { name: 'Pieza actual' })
  const waitFor = async (check, message) => {
    for (let tries = 0; tries < 50; tries++) {
      if (await check()) return
      await page.waitForTimeout(100)
    }
    assert.fail(message)
  }
  await waitFor(async () => (await api('/doc')).selectedClipId === video.id, 'Revisión selects the first pending piece')
  assert.equal((await api('/doc')).playhead, video.start)
  assert.equal(await currentClips().count(), 2)
  assert.equal(await panel.getByRole('combobox').inputValue(), 'reel-01')
  assert.equal(await panel.getByRole('progressbar', { name: 'Piezas revisadas' }).getAttribute('aria-valuetext'), '0 de 3 revisadas')
  // Review mode: the owner's clips are dimmed and the current piece is marked.
  await waitFor(async () => await page.locator('#timeline [role="listitem"][aria-label*="atenuado"]').count() === 1, 'Review mode dims the owner clip')
  assert.match(await page.locator('#timeline [role="listitem"][aria-label*="pieza en revisión"]').getAttribute('aria-label'), /del agente, pendiente/)
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'))
  await scan('agente')
  await capture('lotes-del-agente')

  const batchMenu = async item => {
    await panel.getByRole('button', { name: 'Acciones del lote' }).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  const confirmRemoval = async (title, button) => {
    const dialog = page.getByRole('dialog', { name: title })
    await dialog.getByRole('button', { name: button, exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
  }
  await batchMenu(/^Seleccionar el lote/)
  assert.equal(await currentClips().count(), 3)
  assert.equal(await page.locator('#timeline [role="listitem"][aria-current="true"][aria-label*="del agente, retocado"]').count(), 1)
  await page.keyboard.press('Control+z')
  assert.equal(await currentClips().count(), 2)
  await page.keyboard.press('Control+y')
  assert.equal(await currentClips().count(), 3)
  await panel.getByRole('button', { name: 'Seleccionar Gancho y subtítulos' }).click()
  assert.equal(await currentClips().count(), 3)

  // A row makes its piece current; Aceptar accepts it and moves to the next pending one.
  await panel.getByRole('button', { name: /Hola cámara/ }).click()
  assert.equal((await api('/doc')).playhead, title.start)
  assert.equal((await api('/doc')).selectedClipId, title.id)
  assert.equal(await currentClips().count(), 1)
  await card.getByRole('button', { name: 'Aceptar', exact: true }).click()
  const acceptedDoc = await read()
  assert.deepEqual(clip(acceptedDoc, title.id).origin, { ...title.origin, accepted: true })
  assert.equal(clip(acceptedDoc, title.id).source, 'agent')
  await panel.getByRole('status').filter({ hasText: 'Pieza aceptada. Queda 1 pendiente.' }).waitFor()
  assert.equal((await api('/doc')).selectedClipId, video.id)
  assert.equal(await panel.getByRole('progressbar', { name: 'Piezas revisadas' }).getAttribute('aria-valuetext'), '1 de 3 revisadas')
  await panel.getByRole('group', { name: 'Filtrar piezas' }).getByRole('button', { name: /^Aceptadas/ }).click()
  await panel.getByRole('button', { name: /Hola cámara.*Aceptada/ }).click()
  await card.getByRole('button', { name: 'Volver a pendiente' }).waitFor()
  // Accepted pieces survive the bulk removal of untouched pieces.
  await batchMenu(/^Quitar lo no retocado ni aceptado/)
  await confirmRemoval('¿Quitar 1 pieza pendiente?', 'Quitar 1 pieza')
  let edited = await read()
  assert.ok(!clip(edited, video.id))
  assert.deepEqual(clip(edited, title.id), clip(acceptedDoc, title.id))
  await undo(acceptedDoc)
  await card.getByRole('button', { name: 'Volver a pendiente' }).click()
  assert.deepEqual(await read(), initial.doc)
  await undo(acceptedDoc)
  await undo(initial.doc)

  await batchMenu(/^Quitar lo no retocado ni aceptado/)
  await confirmRemoval('¿Quitar 2 piezas pendientes?', 'Quitar 2 piezas')
  edited = await read()
  assert.ok(!clip(edited, video.id) && !clip(edited, title.id))
  assert.deepEqual(clip(edited, audio.id), clip(initial.doc, audio.id))
  assert.deepEqual(clip(edited, userText.id), clip(initial.doc, userText.id))
  await undo(initial.doc)
  await batchMenu(/^Quitar el lote/)
  await page.getByRole('dialog', { name: '¿Quitar el lote entero?' }).getByRole('button', { name: 'Cancelar', exact: true }).click()
  assert.deepEqual(await read(), initial.doc)
  await batchMenu(/^Quitar el lote/)
  await confirmRemoval('¿Quitar el lote entero?', 'Quitar 3 piezas')
  edited = await read()
  assert.ok([video, audio, title].every(item => !clip(edited, item.id)))
  assert.ok([userText, transcription, fx].every(item => clip(edited, item.id)))
  await undo(initial.doc)

  // Review keys: A, Alt+↓/↑, Mayús+Espacio, Intro and Supr.
  await panel.getByRole('group', { name: 'Filtrar piezas' }).getByRole('button', { name: /^Todas/ }).click()
  await panel.getByRole('button', { name: /Hola cámara/ }).click()
  await page.keyboard.press('a')
  assert.equal(clip(await read(), title.id).origin.accepted, true)
  assert.equal((await api('/doc')).selectedClipId, video.id)
  await page.keyboard.press('Alt+ArrowDown')
  assert.notEqual((await api('/doc')).selectedClipId, video.id)
  await page.keyboard.press('Alt+ArrowUp')
  assert.equal((await api('/doc')).selectedClipId, video.id)
  const loopButton = card.getByRole('button', { name: 'Repetir pieza' })
  await panel.getByRole('heading', { name: 'Revisión' }).focus()
  await page.keyboard.press('Shift+Space')
  await waitFor(async () => await loopButton.getAttribute('aria-pressed') === 'true', 'Mayús+Espacio loops the piece')
  await page.keyboard.press('Shift+Space')
  await waitFor(async () => await loopButton.getAttribute('aria-pressed') === 'false', 'Mayús+Espacio stops the loop')
  await page.keyboard.press('Enter')
  await waitFor(() => page.getByRole('complementary', { name: 'Propiedades' }).evaluate(element => element.contains(document.activeElement)), 'Intro focuses Properties')
  await panel.getByRole('heading', { name: 'Revisión' }).focus()
  const acceptedByKey = await read()
  await page.keyboard.press('Delete')
  edited = await read()
  // The current piece and its linked audio go, once.
  assert.ok(!clip(edited, video.id) && !clip(edited, audio.id))
  assert.deepEqual(clip(edited, title.id), clip(acceptedByKey, title.id))
  assert.equal(edited.tracks.flatMap(track => track.clips).length, acceptedByKey.tracks.flatMap(track => track.clips).length - 2)
  await undo(acceptedByKey)
  await undo(initial.doc)
  // Another batch; no review key acts while a field has the focus.
  await panel.getByRole('combobox').selectOption('reel-02')
  await card.getByText('«Segunda voz»').waitFor()
  await panel.getByRole('combobox').focus()
  await page.keyboard.press('a')
  assert.deepEqual(await read(), initial.doc)
  await panel.getByRole('combobox').selectOption('reel-01')
  // Revisión moved the playhead to each piece: back to where the next checks expect it.
  await api('/command', { commands: [{ op: 'select', clipId: userText.id }, { op: 'setPlayhead', t: initial.playhead }] })

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('editor:panel', { detail: 'textos' })))
  await page.getByRole('tablist', { name: 'Secciones de Textos' }).getByRole('tab', { name: 'Lista' }).click()
  const bulkButton = page.getByRole('button', { name: 'Edición en lote (3 textos)' })
  const dialog = page.getByRole('dialog', { name: 'Edición de textos en lote' })
  const openBulk = () => bulkButton.press('Enter')
  const closeBulk = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await openBulk()
  assert.equal(await dialog.getByRole('row').count(), 4)
  await dialog.getByLabel('Origen del texto').selectOption('manual')
  assert.equal(await dialog.getByRole('row').count(), 2)
  await dialog.getByLabel('Origen del texto').selectOption('')
  await dialog.getByLabel('Autor del clip').selectOption('agent')
  await dialog.getByLabel('Lote', { exact: true }).selectOption('value:reel-01')
  await dialog.getByLabel('Pista', { exact: true }).selectOption(textTrack.id)
  assert.equal(await dialog.getByRole('row').count(), 2)
  await dialog.getByRole('checkbox', { name: /^Seleccionar Hola cámara/ }).press('Space')
  await dialog.getByRole('button', { name: 'Aplicar preajuste' }).press('Enter')
  edited = await read()
  assert.equal(clip(edited, title.id).style.fontWeight, 900)
  assert.equal(clip(edited, title.id).style.x, clip(initial.doc, title.id).style.x)
  assert.deepEqual(clip(edited, userText.id), clip(initial.doc, userText.id))
  await closeBulk()
  assert.equal(await bulkButton.evaluate(el => document.activeElement === el), true)
  await undo(initial.doc)

  await openBulk()
  await dialog.getByLabel('Autor del clip').selectOption('')
  await dialog.getByLabel('Lote', { exact: true }).selectOption('')
  await dialog.getByLabel('Pista', { exact: true }).selectOption('')
  await dialog.getByLabel('Persona', { exact: true }).selectOption('value:Javier')
  await dialog.getByRole('button', { name: 'Seleccionar visibles' }).click()
  await dialog.getByText('Cambios parciales de estilo', { exact: true }).press('Enter')
  await dialog.getByLabel('Familia', { exact: true }).fill('Montserrat')
  await dialog.getByLabel('Peso', { exact: true }).fill('700')
  await dialog.getByLabel('Tamaño (px)', { exact: true }).fill('76')
  await dialog.getByLabel('Color del texto', { exact: true }).fill('#fcc21b')
  await dialog.getByLabel('Color de contorno', { exact: true }).fill('#102030')
  await dialog.getByLabel('Ancho de contorno (px)', { exact: true }).fill('8')
  await dialog.getByLabel('Posición X (%)', { exact: true }).fill('25')
  await dialog.getByLabel('Posición Y (%)', { exact: true }).fill('60')
  await dialog.getByRole('button', { name: 'Aplicar cambios', exact: true }).press('Enter')
  edited = await read()
  for (const item of [userText, title]) {
    const { fontFamily, fontWeight, fontSize, color, outlineColor, outlineWidth, x, y, shadowBlur } = clip(edited, item.id).style
    assert.deepEqual({ fontFamily, fontWeight, fontSize, color, outlineColor, outlineWidth, x, y, shadowBlur }, {
      fontFamily: 'Montserrat', fontWeight: 700, fontSize: 76, color: '#fcc21b',
      outlineColor: '#102030', outlineWidth: 8, x: 0.25, y: 0.6, shadowBlur: style.shadowBlur
    })
  }
  assert.deepEqual(clip(edited, transcription.id), clip(initial.doc, transcription.id))
  await scan('textosEnLote')
  await capture('textos-en-lote')
  await closeBulk()
  await undo(initial.doc)

  await openBulk()
  await dialog.getByLabel('Origen del texto').selectOption('manual')
  await fillColor(dialog.getByLabel('Color de Javier'), '#1048ff')
  await dialog.getByRole('button', { name: 'Colorear todos sus textos (2)' }).click()
  edited = await read()
  assert.equal(clip(edited, title.id).style.color, '#1048ff')
  assert.equal(clip(edited, userText.id).style.color, '#1048ff')
  assert.deepEqual(clip(edited, transcription.id), clip(initial.doc, transcription.id))
  await closeBulk()
  await undo(initial.doc)

  await select(video.id)
  const properties = page.getByRole('complementary', { name: 'Propiedades' })
  const propertiesTab = name => properties.getByRole('tab', { name, exact: true }).click()
  const movement = properties.getByLabel('Efecto de movimiento')
  await propertiesTab('Movimiento')
  assert.equal(await movement.inputValue(), 'shake')
  await movement.selectOption('pulse')
  edited = await read()
  assert.deepEqual(clip(edited, video.id).effect, { type: 'pulse', intensity: 0.65, freq: 8 })
  assert.equal(clip(edited, video.id).origin.touchedByUser, true)
  await properties.getByLabel('Intensidad (%)', { exact: true }).fill('35')
  assert.equal(clip(await read(), video.id).effect.intensity, 0.35)
  await undo(edited)
  await select(video.id)
  await properties.getByLabel('Frecuencia (Hz)', { exact: true }).fill('3.5')
  assert.equal(clip(await read(), video.id).effect.freq, 3.5)
  await undo(edited)
  await select(video.id)
  await properties.getByRole('heading', { name: 'Puntos de intensidad (0)' }).waitFor()
  await properties.getByRole('button', { name: 'Añadir en el cabezal' }).press('Enter')
  const keyframed = await read()
  assert.deepEqual(clip(keyframed, video.id).effect.intensityKeyframes, [{ t: 0.75, value: 0.65 }])
  await properties.getByLabel('Intensidad (%) a 0.75 s').fill('45')
  assert.equal(clip(await read(), video.id).effect.intensityKeyframes[0].value, 0.45)
  await undo(keyframed)
  await select(video.id)
  await properties.getByRole('heading', { name: 'Puntos de intensidad (1)' }).waitFor()
  await properties.getByRole('button', { name: 'Quitar punto a 0.75 s' }).press('Enter')
  assert.equal(clip(await read(), video.id).effect.intensityKeyframes, undefined)
  await undo(keyframed)
  await undo(edited)
  await select(video.id)
  await movement.selectOption('')
  assert.equal(clip(await read(), video.id).effect, undefined)
  await undo(edited)
  await undo(initial.doc)

  await select(video.id)
  await propertiesTab('Color')
  assert.match(await description(properties.getByRole('slider', { name: 'Brillo', exact: true })), /aproximados/)
  assert.equal(await description(properties.getByRole('slider', { name: 'Gamma', exact: true })), '')
  assert.match(await description(properties.getByRole('button', { name: 'Elegir LUT…', exact: true })), /LUT solo/)
  await scan('movimiento')
  await capture('movimiento-por-clip')
  await properties.getByRole('button', { name: 'Más acciones del clip' }).click()
  await page.getByRole('menuitem', { name: /^Procedencia/ }).click()
  const provenance = page.getByRole('dialog', { name: 'Procedencia' })
  await provenance.getByText('reel:video:1', { exact: true }).waitFor()
  await capture('procedencia')
  await page.keyboard.press('Escape')
  await provenance.waitFor({ state: 'detached' })
  await propertiesTab('Más')
  await properties.getByRole('heading', { name: 'Deslizar contenido' }).evaluate(el => el.scrollIntoView({ block: 'start' }))
  await capture('deslizar-contenido')
  await properties.getByLabel('Entrada de fuente (s)').fill('0.1')
  await properties.getByLabel('Salida de fuente (s)').fill('1.8')
  await properties.getByRole('button', { name: 'Aplicar tiempos de fuente' }).click()
  edited = await read()
  assert.equal(clip(edited, video.id).inPoint, 0.1)
  assert.equal(clip(edited, audio.id).outPoint, 1.8)
  await undo(initial.doc)
  await select(video.id)
  await propertiesTab('Básico')
  await properties.getByRole('button', { name: 'Congelar cuadro' }).click()
  const frozen = await read()
  const frozenId = frozen.tracks.find(track => track.id === videoTrack.id).clips.find(item => item.freezeFrame !== undefined).id
  await properties.getByLabel('Cuadro congelado (s de la fuente)', { exact: true }).fill('0.5')
  assert.equal(clip(await read(), frozenId).freezeFrame, 0.5)
  await undo(frozen)
  await undo(initial.doc)

  await select(title.id)
  await propertiesTab('Karaoke')
  assert.equal(await properties.getByRole('group', { name: '1. Hola' }).getByLabel('Fin (s)').inputValue(), '0.45')
  await properties.getByRole('group', { name: '1. Hola' }).getByLabel('Fin (s)').fill('0.4')
  await properties.getByRole('button', { name: 'Guardar tiempos' }).press('Enter')
  assert.equal(clip(await read(), title.id).words[0].end, 0.4)
  await undo(initial.doc)
  await select(title.id)
  await propertiesTab('Texto')
  await properties.getByRole('textbox', { name: 'Texto', exact: true }).fill('Hola otra cámara')
  const retitled = await read()
  await propertiesTab('Karaoke')
  await properties.getByRole('button', { name: 'Regenerar tiempos' }).press('Enter')
  assert.deepEqual(clip(await read(), title.id).words, [
    { text: 'Hola', start: 0, end: 1 / 3 }, { text: 'otra', start: 1 / 3, end: 2 / 3 },
    { text: 'cámara', start: 2 / 3, end: 1 }
  ])
  await scan('karaoke')
  await properties.getByText('Tiempos por palabra', { exact: true }).evaluate(el => el.scrollIntoView({ block: 'start' }))
  await capture('tiempos-de-karaoke')
  await undo(retitled)
  await undo(initial.doc)
  await select(title.id)
  await propertiesTab('Karaoke')
  await properties.getByRole('button', { name: 'Quitar tiempos' }).press('Enter')
  edited = await read()
  assert.equal(clip(edited, title.id).words, undefined)
  assert.equal(clip(edited, title.id).karaoke, false)
  await undo(initial.doc)

  await select(title.id)
  await propertiesTab('Texto')
  await properties.getByLabel('Origen del texto', { exact: true }).selectOption('manual')
  assert.equal(clip(await read(), title.id).source, 'manual')
  await undo(initial.doc)
  await select(title.id)
  await propertiesTab('Animación')
  await properties.getByRole('combobox', { name: 'Animación de entrada', exact: true }).selectOption('typewriter')
  assert.match(await description(properties.getByRole('combobox', { name: 'Animación de entrada', exact: true })), /fundido/)
  await undo(initial.doc)
  await select(title.id)
  await properties.getByRole('combobox', { name: 'Animación de salida', exact: true }).selectOption('pop')
  assert.match(await description(properties.getByRole('combobox', { name: 'Animación de salida', exact: true })), /escalado ASS/)
  await undo(initial.doc)
  await select(fx.id)
  assert.match(await description(properties.getByRole('combobox', { name: 'Tipo de efecto', exact: true })), /aproximada/)
  await properties.getByRole('combobox', { name: 'Tipo de efecto', exact: true }).selectOption('vignette')
  assert.equal(await description(properties.getByRole('combobox', { name: 'Tipo de efecto', exact: true })), '')
  await undo(initial.doc)
  await select(audio.id)
  await propertiesTab('Sonido')
  assert.match(await description(properties.getByRole('slider', { name: 'Reducir ruido', exact: true })), /aproximada/)
  assert.match(await description(properties.getByRole('slider', { name: /^Medios/ })), /aproximada/)
  assert.match(await description(properties.getByRole('checkbox', { name: 'Activar compresor' })), /aproximada/)
  assert.match(await description(properties.getByRole('checkbox', { name: /Normalizar volumen/ })), /solo se escucha/)
  await propertiesTab('Mezcla')
  assert.match(await description(properties.getByRole('slider', { name: 'Paneo del clip', exact: true })), /aproximado/)
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  const exportDialog = page.getByRole('dialog', { name: 'Exportar' })
  await exportDialog.getByRole('button', { name: 'Avanzado' }).click()
  assert.match(await description(exportDialog.getByRole('checkbox', { name: /Limitador maestro/ })), /solo se escucha/)
  await exportDialog.getByRole('button', { name: 'Cancelar', exact: true }).click()

  page.setDefaultTimeout(30000)
  await page.emulateMedia({ reducedMotion: null })
  return { screenshots, accessibility }
}

module.exports = { agentControls }
