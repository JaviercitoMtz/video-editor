import { useEffect, useId, useRef, useState } from 'react'
import { useEditorStore } from '@renderer/store/editor-store'
import { Button, cx } from '@renderer/ui'
import type { HardwareProfile } from '@shared/types/resources'

/**
 * «Equipo y rendimiento»: hardware, light copies (proxies) and the analysis
 * cache. Shown in the «PC» tab and in Ajustes; `embedded` drops the panel
 * padding and heading when the dialog already provides them.
 */
export function PerformancePanel({ embedded = false }: { embedded?: boolean }) {
  const assets = useEditorStore(s => s.doc.assets)
  const headingId = useId()
  const [hardware, setHardware] = useState<HardwareProfile>()
  const [cache, setCache] = useState<Awaited<ReturnType<typeof window.api.cacheInfo>>>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [auto, setAuto] = useState(() => { try { return localStorage.getItem('editor.autoProxy') !== 'false' } catch { return true } })
  const [decoders, setDecoders] = useState('')
  const cancel = useRef(false)
  const candidates = assets.filter(a => a.type === 'video' && !a.proxyPath && ((a.width ?? 0) > 1920 || (a.height ?? 0) > 1080 || (a.fileSize ?? 0) > 500 * 1024 ** 2))
  useEffect(() => {
    void Promise.all([window.api.hardwareProfile(), window.api.cacheInfo()]).then(([h, c]) => { setHardware(h); setCache(c) }).catch(e => setStatus(String(e)))
    const timer = setInterval(() => { const c = document.querySelector('canvas[data-video-decoders]') as HTMLCanvasElement | null; setDecoders(c ? `${c.dataset.videoDecoders} de video y ${c.dataset.audioDecoders} de audio` : '') }, 1000)
    return () => { clearInterval(timer); cancel.current = true }
  }, [])
  const optimize = async (): Promise<void> => {
    if (busy) return
    const projectId = useEditorStore.getState().doc.id
    cancel.current = false; setBusy(true)
    try {
      for (const [index, asset] of candidates.entries()) {
        if (cancel.current) break
        if (asset.type !== 'video') continue
        setStatus(`Copia ligera ${index + 1} de ${candidates.length}: ${asset.name}`)
        const proxyPath = await window.api.createProxy(asset.path)
        const st = useEditorStore.getState()
        if (st.doc.id !== projectId) break
        if (st.doc.assets.find(a => a.id === asset.id)?.path === asset.path) st.updateAsset(asset.id, { proxyPath })
      }
      setCache(await window.api.cacheInfo())
      setStatus(cancel.current ? 'Cola en pausa. La copia en curso terminó bien.' : 'Medios optimizados. La exportación sigue leyendo los originales.')
    } catch (e) { setStatus(String(e)) } finally { setBusy(false) }
  }
  const row = (term: string, value: string) => (
    <div className="flex flex-col gap-0.5">
      <dt className="text-label text-tx3">{term}</dt>
      <dd className="text-body text-tx1">{value}</dd>
    </div>
  )
  return <section
    className={cx('flex flex-col gap-4 text-body text-tx1', !embedded && 'h-full overflow-y-auto p-3')}
    data-editor-shortcuts="off"
    aria-labelledby={embedded ? undefined : headingId}
  >
    {!embedded && <h2 id={headingId} className="text-title">Equipo y rendimiento</h2>}
    {hardware
      ? <dl className="grid gap-3 sm:grid-cols-2">{row('Procesador', `${hardware.cpu} · ${hardware.logicalCores} hilos`)}{row('Memoria utilizable', `${hardware.memoryGiB.toFixed(1)} GiB`)}{row('Tarjeta gráfica', hardware.gpu)}{row('Codificación automática', hardware.encoderDetail)}</dl>
      : <p className="text-tx3">Detectando el equipo…</p>}
    <p className="text-label text-tx2">El visor carga los clips activos y hasta 8 fragmentos cercanos. Las exportaciones y las copias ligeras tienen colas separadas, de un trabajo cada una.</p>
    <p aria-live="off" className="text-label text-tx2">Decodificadores en memoria: <span className="font-mono text-tx1">{decoders || '—'}</span></p>
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-body font-semibold">Copias ligeras (proxy)</h3>
      <label className="flex min-h-8 items-center gap-2 text-body"><input type="checkbox" className="size-4 accent-acc" checked={auto} onChange={e => { setAuto(e.target.checked); try { localStorage.setItem('editor.autoProxy', String(e.target.checked)) } catch { /* the default stays */ } }} />Crear copias ligeras al importar medios grandes</label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !candidates.length} disabledReason={busy ? undefined : 'No hay medios grandes sin copia ligera'} onClick={() => void optimize()}>Optimizar {candidates.length} {candidates.length === 1 ? 'medio grande' : 'medios grandes'}</Button>
        {busy && <Button variant="ghost" onClick={() => { cancel.current = true; setStatus('Se pausará después del archivo en curso…') }}>Pausar cola</Button>}
      </div>
    </div>
    {cache && <div className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-body font-semibold">Caché de análisis</h3>
      <p>Usado: <span className="font-mono">{cache.usedGiB.toFixed(2)} de {cache.budgetGiB.toFixed(1)} GiB</span> · libre en disco: <span className="font-mono">{cache.freeGiB.toFixed(1)} GiB</span></p>
      <p className="break-all font-mono text-label text-tx3">{cache.path}</p>
      <p className="text-label text-tx2">Se reservan 20 GiB de disco para Windows y los archivos de trabajo.</p>
      <div><Button tooltip="Se vuelven a generar cuando hacen falta" onClick={() => void window.api.clearAnalysisCache().then(setCache).catch(e => setStatus(String(e)))}>Limpiar miniaturas y ondas</Button></div>
    </div>}
    <p role="status" className="break-words text-label text-tx2">{status}</p>
  </section>
}
