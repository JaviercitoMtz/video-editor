import { gammaExponent } from '@shared/document/color'

const svgNamespace = 'http://www.w3.org/2000/svg'
let nextFilter = 0

// Canvas brightness is linear. Use an SVG component transfer on
// luma, preserving chroma and alpha. The two matrices convert from decoded RGB
// to video-range BT.601 luma and back, matching FFmpeg's usual YUV conversion.
export class PreviewGamma {
  private svg?: SVGSVGElement
  private filters = new Map<number, SVGFilterElement>()

  filter(gamma: number): string {
    let filter = this.filters.get(gamma)
    if (!filter) {
      if (!this.svg) {
        this.svg = document.createElementNS(svgNamespace, 'svg')
        this.svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none'
        this.svg.setAttribute('aria-hidden', 'true')
        document.body.append(this.svg)
      }
      filter = document.createElementNS(svgNamespace, 'filter')
      filter.id = 'preview-gamma-' + nextFilter++
      filter.setAttribute('color-interpolation-filters', 'sRGB')
      const range = 219 / 255
      const offset = 16 / 255
      const y = [0.299, 0.587, 0.114]
      const yuv = [
        [...y.map(weight => weight * range), 0, offset],
        [...y.map((weight, i) => (Number(i === 2) - weight) / 1.772), 0, 0.5],
        [...y.map((weight, i) => (Number(i === 0) - weight) / 1.402), 0, 0.5],
        [0, 0, 0, 1, 0]
      ]
      const rgb = [[0, 1.402], [-0.344136, -0.714136], [1.772, 0]]
        .map(([cb, cr]) => [1 / range, cb, cr, 0, -offset / range - (cb + cr) / 2])
      rgb.push([0, 0, 0, 1, 0])
      const matrix = (values: number[][]): SVGFEColorMatrixElement => {
        const node = document.createElementNS(svgNamespace, 'feColorMatrix')
        node.setAttribute('values', values.flat().join(' '))
        return node
      }
      const transfer = document.createElementNS(svgNamespace, 'feComponentTransfer')
      const luma = document.createElementNS(svgNamespace, 'feFuncR')
      luma.setAttribute('type', 'gamma')
      luma.setAttribute('exponent', String(gammaExponent(gamma)))
      transfer.append(luma)
      filter.append(matrix(yuv), transfer, matrix(rgb))
      if (this.filters.size >= 32) {
        const oldest = this.filters.keys().next().value!
        this.filters.get(oldest)?.remove()
        this.filters.delete(oldest)
      }
      this.filters.set(gamma, filter)
      this.svg.append(filter)
    }
    return 'url(#' + filter.id + ')'
  }

  dispose(): void {
    this.svg?.remove()
    this.svg = undefined
    this.filters.clear()
  }
}
