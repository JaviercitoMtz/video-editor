// Action search (Ctrl+K): open from a text field, run an action with Enter,
// jump to a project text and pass axe with the palette open.
const assert = require('node:assert/strict')

const LABEL = 'Buscar acción, clip o texto'

async function actionSearch({ page, api }) {
  const start = await api('/doc')
  const video = start.doc.tracks.find(track => track.kind === 'video').clips[0]
  const title = start.doc.tracks.find(track => track.kind === 'text').clips.find(clip => clip.text === 'Smoke test')
  await api('/command', { commands: [{ op: 'select', clipId: video.id }, { op: 'setPlayhead', t: 0.5 }] })

  const dialog = page.getByRole('dialog', { name: LABEL })
  const box = dialog.getByRole('combobox', { name: LABEL })
  const focusedLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))

  // Ctrl+K works from a text field and leaves the field alone.
  const name = page.getByRole('textbox', { name: 'Nombre del proyecto' })
  await name.focus()
  await page.keyboard.press('Control+k')
  await box.waitFor()
  assert.equal(await focusedLabel(), LABEL)
  assert.equal(await name.inputValue(), start.doc.name)
  await box.fill('dividir')
  const split = dialog.getByRole('option', { name: /^Dividir/ })
  assert.equal(await split.getAttribute('aria-selected'), 'true')
  assert.equal(await box.getAttribute('aria-activedescendant'), await split.getAttribute('id'))
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  // The action runs right after the palette gives the focus back.
  let videoClips = 0
  for (let i = 0; i < 20 && videoClips !== 2; i++) {
    videoClips = (await api('/doc')).doc.tracks.find(track => track.kind === 'video').clips.length
    if (videoClips !== 2) await page.waitForTimeout(50)
  }
  assert.equal(videoClips, 2)
  assert.equal(await focusedLabel(), 'Nombre del proyecto')
  await api('/command', { op: 'undo' })

  // A project text: select it and move the playhead to its start.
  await api('/command', { op: 'setPlayhead', t: 1.5 })
  await page.keyboard.press('Control+k')
  await box.fill('SMOKE')
  const text = dialog.getByRole('group', { name: 'Textos del proyecto' }).getByRole('option', { name: /Smoke test/ })
  await text.waitFor()
  assert.equal(await text.getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  const jumped = await api('/doc')
  assert.equal(jumped.selectedClipId, title.id)
  assert.equal(jumped.playhead, title.start)

  // Without a selection Dividir stays listed with its reason; axe passes with the palette open.
  await api('/command', { op: 'select', clipId: null })
  await page.keyboard.press('Control+k')
  await box.fill('div')
  const disabled = dialog.getByRole('option', { name: /^Dividir/ })
  assert.equal(await disabled.getAttribute('aria-disabled'), 'true')
  assert.match(await disabled.innerText(), /Selecciona un clip/)
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations.map(v => ({ id: v.id, count: v.nodes.length })))
  assert.deepEqual(violations, [])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  return { split: 'Ctrl+K from a text field, Enter', text: jumped.selectedClipId, disabledReason: 'Selecciona un clip', axe: violations.length }
}

module.exports = { actionSearch }
