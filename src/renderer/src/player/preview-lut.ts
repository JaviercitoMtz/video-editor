interface Cube {
  size: number
  data: Uint8Array
}

// The fast viewer supports a bounded, regular RGB cube. Leave shapers,
// custom domains and extended ranges to the exporter's lut3d filter.
export function parseCube(text: string): Cube | null {
  let data: Uint8Array | undefined
  let size = 0
  let next = 0
  for (const raw of text.split('\n')) {
    const line = raw.split('#', 1)[0].trim()
    if (!line || /^TITLE\s/i.test(line)) continue
    const parts = line.split(/\s+/)
    const key = parts[0].toUpperCase()
    if (key === 'LUT_3D_SIZE') {
      size = Number(parts[1])
      if (data || parts.length !== 2 || !Number.isInteger(size) || size < 2 || size > 65) return null
      data = new Uint8Array(3 * size ** 3)
    } else if (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX') {
      if (parts.length !== 4 || !parts.slice(1).every(n => Number(n) === (key === 'DOMAIN_MIN' ? 0 : 1))) return null
    } else {
      if (!data || parts.length !== 3 || next >= data.length) return null
      for (const part of parts) {
        const value = Number(part)
        if (!(value >= 0 && value <= 1)) return null
        data[next++] = Math.round(value * 255)
      }
    }
  }
  return data && next === data.length ? { size, data } : null
}

// WebGL2 performs trilinear interpolation in the cube texture. Keep the
// source coordinates intact for the existing crop, transform and FX passes.
function createPass() {
  const input = document.createElement('canvas')
  const ctx = input.getContext('2d')!
  const output = document.createElement('canvas')
  const gl = output.getContext('webgl2', { antialias: false, premultipliedAlpha: false })
  if (!gl) return null
  const program = gl.createProgram()!
  function attach(type: number, source: string): void {
    const shader = gl!.createShader(type)!
    gl!.shaderSource(shader, '#version 300 es\n' + source)
    gl!.compileShader(shader)
    gl!.attachShader(program, shader)
    gl!.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, `
    out vec2 uv;
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      uv = vec2(p.x, 1.0 - p.y);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`)
  attach(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform sampler2D frame;
    uniform highp sampler3D cube;
    in vec2 uv;
    out vec4 color;
    void main() {
      vec4 pixel = texture(frame, uv);
      float n = float(textureSize(cube, 0).x);
      color = vec4(texture(cube, (pixel.rgb * (n - 1.0) + 0.5) / n).rgb, pixel.a);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)
  gl.uniform1i(gl.getUniformLocation(program, 'cube'), 1)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  for (const target of [gl.TEXTURE_2D, gl.TEXTURE_3D]) {
    gl.activeTexture(target === gl.TEXTURE_2D ? gl.TEXTURE0 : gl.TEXTURE1)
    gl.bindTexture(target, gl.createTexture())
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  }
  let previous: Cube | undefined
  return {
    dispose: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
    apply(cube: Cube, layer: Layer, filter: string) {
      if (gl.isContextLost() || layer.srcW * layer.srcH > 4096 * 2160) return null
      if (output.width !== layer.srcW || output.height !== layer.srcH) {
        output.width = input.width = layer.srcW
        output.height = input.height = layer.srcH
      }
      gl.viewport(0, 0, output.width, output.height)
      if (previous !== cube) {
        gl.activeTexture(gl.TEXTURE1)
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, cube.size, cube.size, cube.size, 0, gl.RGB, gl.UNSIGNED_BYTE, cube.data)
        previous = cube
      }
      ctx.clearRect(0, 0, input.width, input.height)
      ctx.filter = filter
      if (layer.source) ctx.drawImage(layer.source, 0, 0, input.width, input.height)
      else if (layer.color) { ctx.fillStyle = layer.color; ctx.fillRect(0, 0, input.width, input.height) }
      gl.activeTexture(gl.TEXTURE0)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return gl.getError() === gl.NO_ERROR ? output : null
    }
  }
}

type Layer = { source?: CanvasImageSource; color?: string; srcW: number; srcH: number }

export class PreviewLut {
  private pass?: ReturnType<typeof createPass>
  private cubes = new Map<string, Cube | null | 'loading'>()

  // Don't let nine simultaneous layers continuously evict and reload each
  // other's LUTs. Keep only lookups used by the current frame.
  retain(visible: ReadonlySet<string>): void {
    for (const path of this.cubes.keys()) if (!visible.has(path)) this.cubes.delete(path)
  }

  apply(path: string, layer: Layer, filter: string, repaint: () => void): HTMLCanvasElement | null {
    const cube = this.cubes.get(path)
    if (cube === undefined && this.cubes.size < 8 && window.api?.previewCube) {
      this.cubes.set(path, 'loading')
      void window.api.previewCube(path).then(text => text ? parseCube(text) : null).catch(() => null).then(result => {
        if (!this.cubes.has(path)) return
        this.cubes.set(path, result)
        repaint()
      })
    }
    if (!cube || cube === 'loading') return null
    try {
      if (this.pass === undefined) this.pass = createPass()
      return this.pass?.apply(cube, layer, filter) ?? null
    } catch { return null }
  }

  dispose(): void {
    this.cubes.clear()
    this.pass?.dispose()
  }
}
