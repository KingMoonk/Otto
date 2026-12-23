/** Draws creatures with WebGL. One canvas, one shader, a few dozen shapes. */
import { linear, MAX_COATS, MAX_PARTS, type Model } from "./model"
import { FRAG, VERT } from "./shader"

const SIZE = (MAX_PARTS * 6 + MAX_COATS * 6 + 10 + 2) * 4

export interface Camera {
  /** Where the world's origin sits on the canvas, in backing pixels from the bottom left. */
  x: number
  y: number
  /** Backing pixels per unit. */
  zoom: number
}

export interface Glow {
  /** Theme colour. */
  tint: string
  /** 0…1: how charged up it is, and how much the eyes shine. */
  body: number
  eyes: number
}

type Canvas = HTMLCanvasElement | OffscreenCanvas

export class Renderer {
  readonly gl: WebGL2RenderingContext
  private program: WebGLProgram | null = null
  private pending: WebGLProgram
  private buffer: WebGLBuffer
  private readonly data = new Float32Array(SIZE)
  private at: Record<"uView" | "uTint" | "uEyes", WebGLUniformLocation | null> | null = null
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null

  constructor(readonly canvas: Canvas) {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: "low-power" })
    if (!gl) throw new Error("no WebGL 2")
    this.gl = gl as WebGL2RenderingContext
    this.parallel = this.gl.getExtension("KHR_parallel_shader_compile")
    this.pending = this.compile()
    this.buffer = this.gl.createBuffer()!
  }

  private compile() {
    const { gl } = this
    const p = gl.createProgram()!
    for (const [type, text] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const s = gl.createShader(type)!
      gl.shaderSource(s, text)
      gl.compileShader(s)
      gl.attachShader(p, s)
    }
    gl.linkProgram(p)
    return p
  }

  /** Compiling happens in the background; until then there is nothing to draw with. */
  ready(wait = false): boolean {
    if (this.program) return true
    const { gl, pending } = this
    if (!wait && this.parallel && !gl.getProgramParameter(pending, this.parallel.COMPLETION_STATUS_KHR)) return false
    if (!gl.getProgramParameter(pending, gl.LINK_STATUS)) {
      const logs = gl.getAttachedShaders(pending)?.map((s) => gl.getShaderInfoLog(s))
      throw new Error(`creature shader: ${gl.getProgramInfoLog(pending)} ${logs?.join("\n")}`)
    }
    this.program = pending
    gl.uniformBlockBinding(pending, gl.getUniformBlockIndex(pending, "Scene"), 0)
    this.at = {
      uView: gl.getUniformLocation(pending, "uView"),
      uTint: gl.getUniformLocation(pending, "uTint"),
      uEyes: gl.getUniformLocation(pending, "uEyes"),
    }
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.buffer)
    gl.bufferData(gl.UNIFORM_BUFFER, SIZE * 4, gl.DYNAMIC_DRAW)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    return true
  }

  clear() {
    const { gl } = this
    gl.disable(gl.SCISSOR_TEST)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  creature(m: Model, cam: Camera, glow: Glow) {
    const { gl, data, at } = this
    if (!this.program || !at || !m.n) return
    data.set(m.parts, 0)
    data.set(m.coats, MAX_PARTS * 24)
    const eyes = MAX_PARTS * 24 + MAX_COATS * 24
    data.set(m.eyes, eyes)
    data.set([...m.whites[0], 1, ...m.whites[1], 1], eyes + 40)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.buffer)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data)

    const o = m.origin
    const [ox, oy] = [cam.x + o[0] * cam.zoom, cam.y + o[1] * cam.zoom]
    const pad = 2.5
    const [x0, y0] = [Math.floor(ox + (m.min[0] - pad) * cam.zoom), Math.floor(oy + (m.min[1] - pad) * cam.zoom)]
    const [x1, y1] = [Math.ceil(ox + (m.max[0] + pad) * cam.zoom), Math.ceil(oy + (m.max[1] + pad) * cam.zoom)]
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(Math.max(0, x0), Math.max(0, y0), Math.max(0, x1 - Math.max(0, x0)), Math.max(0, y1 - Math.max(0, y0)))
    gl.useProgram(this.program)
    gl.uniform4f(at.uView, -ox / cam.zoom, -oy / cam.zoom, 1 / cam.zoom, m.n)
    gl.uniform4f(at.uTint, ...linear(glow.tint), glow.body)
    gl.uniform2f(at.uEyes, m.eyeCount, glow.eyes)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.SCISSOR_TEST)
  }

  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext()
  }
}
