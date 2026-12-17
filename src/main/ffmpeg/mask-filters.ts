import type { CanvasSpec, CensorshipRegion, ClipEffect, RegionBounds } from '@shared/types/document'
import { censorshipPixels, censorshipStrength } from '@shared/document/censorship'
import { piecewiseExpr } from '@shared/document/keyframes'

// FFmpeg crop cannot resize on every frame. Generate an opaque matte, scale
// it to the current bounds and move it on a black canvas. Apply it to a
// filtered copy of the underlying program before text is burned in.
export function maskFilters(
  input: string, index: number, effect: ClipEffect, region: CensorshipRegion,
  start: number, canvas: CanvasSpec, timing: { enabled: string; first: number; end: number }
): string[] {
  const { width: w, height: h, fps } = canvas
  const tag = (name: string) => `[mask${index}${name}]`
  const { enabled, first, end } = timing
  const { block, sigma } = censorshipStrength(effect, h)
  const trim = `trim=start_frame=${first}:end_frame=${end},settb=1/${fps},setpts=N+${first}`
  const pixelate = (width: number, height: number) =>
    `scale=${Math.ceil(width / block)}:${Math.ceil(height / block)}:flags=neighbor,scale=${width}:${height}:flags=neighbor`
  const blur = `gblur=sigma=${sigma.toFixed(4)}`

  // The expensive branch sees only active frames. Feed overlay inexpensive
  // transparent frames before the cut so framesync never queues the whole
  // program waiting for the first real patch. EOF passes the base through.
  function overlay(x: number, y: number, width: number, height: number): string[] {
    const lead = first > 0 ? [
      `color=black@0:s=${width}x${height}:r=${fps},format=yuva420p,trim=end_frame=${first}${tag('lead')}`,
      `${tag('lead')}${tag('covered')}concat=n=2:v=1:a=0,settb=1/${fps},setpts=N${tag('padded')}`
    ] : []
    const patch = tag(first > 0 ? 'padded' : 'covered')
    return [...lead, `${tag('base')}${patch}overlay=x=${x}:y=${y}:eof_action=pass:enable='${enabled}'[vfx${index}]`]
  }

  if (!region.keyframes?.length && region.shape !== 'ellipse') {
    const r = censorshipPixels(region, w, h)
    const crop = `crop=${r.width}:${r.height}:${r.x}:${r.y}:exact=1`
    // Keep the legacy local pixel grid of a fixed rectangle. Blur first
    // to sample the same neighbours on either side of the boundary.
    const filter = region.mode === 'pixelate' ? `${crop},${pixelate(r.width, r.height)}` : `${blur},${crop}`
    return [
      `${input}split${tag('base')}${tag('src')}`,
      `${tag('src')}${trim},${filter},setsar=1,format=yuva420p,setpts=PTS-STARTPTS${tag('covered')}`,
      ...overlay(r.x, r.y, r.width, r.height)
    ]
  }

  const keys = region.keyframes?.length ? region.keyframes : [{ ...region, t: 0 }]
  function edge(select: (p: RegionBounds) => number, size: number, end = false) {
    const values = keys.map(k => ({ t: k.t + start, v: select(k) * size / 2 }))
    const value = values.every(p => p.v === values[0].v)
      ? String(values[0].v) : piecewiseExpr(values, `(round(t*${fps})/${fps})`)
    return end ? `min(${size},2*ceil(${value}))` : `min(${size - 2},2*floor(${value}))`
  }
  const x = edge(p => p.x, w)
  const y = edge(p => p.y, h)
  const width = `max(2,${edge(p => p.x + p.width, w, true)}-${x})`
  const height = `max(2,${edge(p => p.y + p.height, h, true)}-${y})`
  // Evaluate the ellipse once. Only the scale and placement change per frame.
  const matte = region.shape === 'ellipse'
    ? `nullsrc=s=512x512:r=${fps},format=yuv420p,trim=end_frame=1,` +
      "geq=lum='if(lte(pow((X+0.5)/256-1,2)+pow((Y+0.5)/256-1,2),1),235,16)':cb=128:cr=128," +
      `loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB)`
    : `color=white:s=16x16:r=${fps}`
  const active = `trim=end_frame=${end - first},settb=1/${fps},setpts=N+${first}`
  const treatment = region.mode === 'pixelate' ? pixelate(w, h) : blur
  return [
    `color=black:s=${w}x${h}:r=${fps},${active}${tag('blank')}`,
    `${matte},${active},scale=w='${width}':h='${height}':eval=frame:flags=neighbor,setsar=1${tag('shape')}`,
    `${tag('blank')}${tag('shape')}overlay=x='${x}':y='${y}',scale=in_range=tv:out_range=pc,format=gray${tag('alpha')}`,
    `${input}format=yuv420p,split${tag('base')}${tag('src')}`,
    `${tag('src')}${trim},${treatment},setsar=1${tag('filtered')}`,
    `${tag('filtered')}${tag('alpha')}alphamerge=shortest=1,setpts=PTS-STARTPTS${tag('covered')}`,
    ...overlay(0, 0, w, h)
  ]
}
