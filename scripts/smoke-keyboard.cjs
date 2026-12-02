// Timeline keyboard and regions: one Tab stop for the clips (roving tabindex),
// arrows between clips and lanes, Intro to Propiedades, F6 between the five
// regions, bare arrows outside a clip still move the playhead, and the global
// live region speaks edits.
const assert = require('node:assert/strict')

const REGIONS = ['Barra superior', 'Paneles', 'Visor', 'Propiedades', 'Línea de tiempo']

async function keyboard({ page, api }) {
  const base = await api('/doc')
  const textTrack = base.doc.tracks.find(track => track.kind === 'text')
  // Three captions after the 2 s video, in one undo step.
  await api('/command', { commands: [
    { op: 'addText', text: 'uno', at: 2.2, duration: 0.6, source: 'transcription', trackId: textTrack.id },
    { op: 'addText', text: 'dos', at: 3, duration: 0.6, source: 'transcription', trackId: textTrack.id },
    { op: 'addText', text: 'tres', at: 3.8, duration: 0.6, source: 'transcription', trackId: textTrack.id },
    { op: 'select', clipId: null },
    { op: 'setPlayhead', t: 0.5 }
  ] })
  const doc = (await api('/doc')).doc
  const texts = doc.tracks.find(track => track.id === textTrack.id).clips
  const byText = text => texts.find(clip => clip.text === text)
  const video = doc.tracks.find(track => track.kind === 'video').clips[0]
  await page.getByRole('button', { name: 'Ajustar', exact: true }).click()
  await page.waitForTimeout(200)

  const active = () => page.evaluate(() => {
    const element = document.activeElement
    const region = ['Barra superior', 'Paneles', 'Visor', 'Propiedades', 'Línea de tiempo']
      .find(name => element?.closest(`header[aria-label="${name}"], aside[aria-label="${name}"], main[aria-label="${name}"], section[aria-label="${name}"]`))
    return { clip: element?.dataset?.clipId ?? null, region: region ?? null, label: element?.getAttribute('aria-label') ?? '' }
  })
  const selected = async () => (await api('/doc')).selectedClipId
  const press = async key => { await page.keyboard.press(key); await page.waitForTimeout(80) }

  // One Tab stop for all clips: Tab from the control before it lands on a clip, the next Tab leaves.
  const tabStops = await page.evaluate(() => document.querySelectorAll('#timeline [data-clip-id][tabindex="0"]').length)
  assert.equal(tabStops, 1)
  await page.evaluate(() => {
    const all = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
      .filter(element => element.tabIndex >= 0 && !element.disabled && element.getClientRects().length > 0)
    const index = all.findIndex(element => element.matches('#timeline [data-clip-id]'))
    all[index - 1].focus()
  })
  await press('Tab')
  const entered = await active()
  assert.ok(entered.clip, JSON.stringify(entered))
  // With nothing selected the first visible clip takes the stop, and focusing it selects it.
  assert.equal(await selected(), entered.clip)
  assert.match(entered.label, /segundos, pista /)
  await press('Tab')
  assert.equal((await active()).clip, null)
  await press('Shift+Tab')
  assert.equal((await active()).clip, entered.clip)

  // Arrows: next/previous clip of the lane, Inicio/Fin, ↑/↓ between lanes.
  await api('/command', { op: 'select', clipId: byText('uno').id })
  await page.locator(`[data-clip-id="${byText('uno').id}"]`).focus()
  await press('ArrowRight')
  assert.equal((await active()).clip, byText('dos').id)
  assert.equal(await selected(), byText('dos').id)
  assert.match((await active()).label, /^Subtítulo, dos, 3,00 a 3,60 segundos, pista \S+, del agente, pendiente/)
  await press('End')
  assert.equal((await active()).clip, byText('tres').id)
  await press('Home')
  assert.equal((await active()).clip, texts.find(clip => clip.start === 0)?.id ?? byText('uno').id)
  await press('ArrowDown')
  assert.equal((await active()).clip, video.id)
  await press('ArrowUp')
  const up = (await active()).clip
  assert.ok(texts.some(clip => clip.id === up), up)

  // Ctrl+→ moves the playhead from a clip; the focus stays.
  const before = (await api('/doc')).playhead
  await press('Control+ArrowRight')
  assert.ok((await api('/doc')).playhead > before)
  assert.equal((await active()).clip, up)

  // Intro: Propiedades.
  await press('Enter')
  assert.equal((await active()).region, 'Propiedades')

  // The live region speaks a split and an undo.
  await api('/command', { commands: [{ op: 'select', clipId: byText('dos').id }, { op: 'setPlayhead', t: 3.3 }] })
  await page.locator(`[data-clip-id="${byText('dos').id}"]`).focus()
  await press('s')
  await page.waitForFunction(() => [...document.querySelectorAll('[role="status"][aria-live="polite"]')].some(el => el.textContent === 'Clip dividido en el cabezal'))
  await press('Control+z')
  await page.waitForFunction(() => [...document.querySelectorAll('[role="status"][aria-live="polite"]')].some(el => el.textContent === 'Deshecho'))

  // F6 / Mayús+F6 walk the five regions.
  await page.getByRole('textbox', { name: 'Nombre del proyecto' }).focus()
  const walk = []
  for (let i = 0; i < 5; i++) {
    await press('F6')
    walk.push((await active()).region)
  }
  assert.deepEqual(walk, [...REGIONS.slice(1), REGIONS[0]])
  await press('Shift+F6')
  assert.equal((await active()).region, 'Línea de tiempo')

  // Outside a clip the bare arrows still move the playhead one frame.
  await page.locator('#timeline').focus()
  const t0 = (await api('/doc')).playhead
  await press('ArrowRight')
  const t1 = (await api('/doc')).playhead
  assert.ok(Math.abs(t1 - t0 - 1 / 30) < 1e-6, `${t0} → ${t1}`)

  await api('/command', { op: 'undo' })
  await api('/command', { commands: [{ op: 'select', clipId: null }, { op: 'setPlayhead', t: 0.5 }] })
  return { tabStops, entered: entered.label, f6: walk, playheadStep: t1 - t0 }
}

module.exports = { keyboard }
