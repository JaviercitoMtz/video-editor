// Text edited in place on the viewer: double click opens the field, Intro
// confirms as one undo step, Esc cancels, Intro on the viewer reopens it.
const assert = require('node:assert/strict')

async function viewerText({ page, api }) {
  const textOf = async id => (await api('/doc')).doc.tracks.flatMap(t => t.clips).find(c => c.id === id)
  const start = await api('/doc')
  const title = start.doc.tracks.find(track => track.kind === 'text').clips.find(clip => clip.text === 'Smoke test')
  await api('/command', { commands: [{ op: 'select', clipId: title.id }, { op: 'setPlayhead', t: 0.5 }] })
  const canvas = await page.getByLabel('Imagen del programa', { exact: true }).boundingBox()
  const field = page.getByRole('textbox', { name: 'Texto del subtítulo' })

  // Double click on the text in the viewer, type, Intro.
  await page.mouse.dblclick(canvas.x + canvas.width * title.style.x, canvas.y + canvas.height * title.style.y)
  await field.waitFor()
  assert.equal(await field.inputValue(), 'Smoke test')
  assert.equal(await field.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length), true)
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(await require('node:fs/promises').readFile(require.resolve('axe-core/axe.min.js'), 'utf8'))
  const axe = await page.evaluate(async () => (await axe.run(document.querySelector('#preview'))).violations.map(v => ({ id: v.id, count: v.nodes.length })))
  assert.deepEqual(axe, [])
  await page.keyboard.type('Texto corregido')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('en dos líneas')
  assert.equal(await page.getByRole('button', { name: 'Pausar', exact: true }).count(), 0, 'Space while typing does not play')
  await page.keyboard.press('Enter')
  await field.waitFor({ state: 'detached' })
  const edited = await textOf(title.id)
  assert.equal(edited.text, 'Texto corregido\nen dos líneas')
  assert.equal(edited.origin?.touchedByUser, true, 'An agent text edited in place is marked as touched')
  assert.equal(await page.getByRole('textbox', { name: 'Texto', exact: true }).inputValue(), 'Texto corregido\nen dos líneas')

  // One Ctrl+Z restores the previous text.
  await page.keyboard.press('Control+z')
  assert.equal((await textOf(title.id)).text, 'Smoke test')

  // Intro with the viewer focused reopens it; Esc cancels without an edit.
  // Undo clears the selection (store rule); select the text again.
  await api('/command', { commands: [{ op: 'select', clipId: title.id }] })
  const revision = (await api('/doc')).revision
  await page.getByRole('group', { name: 'Edición en el visor' }).focus()
  await page.keyboard.press('Enter')
  await field.waitFor()
  await page.keyboard.type('descartado')
  await page.keyboard.press('Escape')
  await field.waitFor({ state: 'detached' })
  assert.equal((await textOf(title.id)).text, 'Smoke test')
  assert.equal((await api('/doc')).revision, revision)

  // Properties ▸ Texto ▸ «Mover entero a»: the keyboard way to move a whole
  // text. Both edges shift, the duration stays, and it is one undo step.
  const before = await textOf(title.id)
  const moveField = page.getByRole('complementary', { name: 'Propiedades' }).getByLabel('Mover entero a', { exact: false })
  await moveField.fill(String(before.start + 1))
  await page.getByRole('group', { name: 'Edición en el visor' }).focus()
  const moved = await textOf(title.id)
  assert.ok(Math.abs(moved.start - (before.start + 1)) < 1e-6, 'The whole text moved')
  assert.ok(Math.abs((moved.end - moved.start) - (before.end - before.start)) < 1e-6, 'Its duration did not change')
  await page.keyboard.press('Control+z')
  assert.equal((await textOf(title.id)).start, before.start)
  return { doubleClick: true, enter: true, escape: true, undoSteps: 1, moveWhole: true, axe }
}

module.exports = { viewerText }
