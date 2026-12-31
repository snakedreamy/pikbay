import { CHANNELS, type Convolve, type Kernel, type Model } from './cnn';
import { cnnSourceHalo, TILE } from './logic';
import { detectSoftwareRasterizer } from '../../../../lib/renderer';

export type Fallback = 'cpuMode' | 'noCanvas' | 'noWebgl' | 'software' | 'noFloat' | 'noMrt' | 'shader' | 'gpuInit' | 'gpuRun' | 'contextLost';
export type Backend = { renderer?: string; reason?: Fallback };

// 3× has the widest native pass. Varying alpha adds a second image below the RGB input.
export const SIDE = TILE + 2 * cnnSourceHalo(3);
const MRT = 4;
const LANES = MRT * 4;
const BLOCK_FLOATS = 9 * LANES * LANES;
const vertex = `#version 300 es
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function fragment(groups: number) {
  const inputs = Array.from({ length: groups }, (_, i) => i);
  // A full 32→16 projection exceeds the WebGL2 minimum uniform block size of 16 KiB.
  return `#version 300 es
precision highp float;
precision highp sampler2D;
layout(std140) uniform Low { vec4 bias[4]; mat4 lo[144]; };
${groups > MRT ? 'layout(std140) uniform High { mat4 hi[144]; };' : ''}
uniform bool linearOut;
${inputs.map(i => `uniform sampler2D s${i};`).join('\n')}
layout(location=0) out vec4 a;
layout(location=1) out vec4 b;
layout(location=2) out vec4 c;
layout(location=3) out vec4 d;
void main() {
  a=bias[0]; b=bias[1]; c=bias[2]; d=bias[3];
  for (int t=0; t<9; ++t) {
    ivec2 p = ivec2(gl_FragCoord.xy) + ivec2(t%3, t/3);
    ${inputs.map(i => {
      const k = i < MRT ? 'lo' : 'hi';
      return `{
        vec4 v=texelFetch(s${i},p,0);
        int j=t*16+${(i % MRT) * 4};
        a+=${k}[j]*v; b+=${k}[j+1]*v; c+=${k}[j+2]*v; d+=${k}[j+3]*v;
      }`;
    }).join('\n')}
  }
  if (!linearOut) {
    a=max(a,0.1*a); b=max(b,0.1*b); c=max(c,0.1*c); d=max(d,0.1*d);
  }
}`;
}

/** Pack up to 16 output lanes per draw, split into std140 blocks of 16 input lanes. */
function pack({ inputs, outputs, bias, weights }: Kernel, first: number) {
  const blocks = [new Float32Array(LANES + BLOCK_FLOATS)];
  if (inputs > LANES) blocks.push(new Float32Array(BLOCK_FLOATS));
  blocks[0].set(bias.subarray(first, first + LANES));
  for (let tap = 0; tap < 9; tap++) {
    for (let ic = 0; ic < inputs; ic++) {
      const block = blocks[ic >> 4];
      const row = (ic < LANES ? LANES : 0) + tap * LANES * LANES + ((ic >> 2) % MRT) * 64 + (ic & 3) * 4;
      for (let o = 0; o < LANES && first + o < outputs; o++) {
        block[row + (o >> 2) * 16 + (o & 3)] = weights[(tap * inputs + ic) * outputs + first + o];
      }
    }
  }
  return blocks;
}

export interface Accelerator {
  convolve: Convolve;
  dispose: () => void;
}

/** Reuse two banks of eight RGBA faces, plus four extra faces for the native 4× head. */
export function createAccelerator(model: Model, backend: Backend): Accelerator | undefined {
  backend.reason = 'noCanvas';
  if (typeof OffscreenCanvas === 'undefined') return;
  backend.reason = 'noWebgl';
  const options = { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' } as const;
  const preferred = new OffscreenCanvas(1, 1).getContext('webgl2', { ...options, failIfMajorPerformanceCaveat: true });
  // 部分双显卡驱动拒绝严格上下文。放宽后仍要排除软件渲染，不能把它标成 GPU。
  const gl = preferred ?? new OffscreenCanvas(1, 1).getContext('webgl2', options);
  if (!gl) return;
  const textures: WebGLTexture[] = [], buffers: WebGLBuffer[] = [];
  const framebuffers: WebGLFramebuffer[] = [], programs: WebGLProgram[] = [];
  const dispose = () => {
    for (const f of framebuffers) gl.deleteFramebuffer(f);
    for (const t of textures) gl.deleteTexture(t);
    for (const b of buffers) gl.deleteBuffer(b);
    for (const p of programs) gl.deleteProgram(p);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  const program = (groups: number) => {
    const p = gl.createProgram();
    if (!p) throw new Error('Program allocation failed');
    programs.push(p);
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment(groups)]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Shader allocation failed');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'Shader compile failed');
      }
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'Shader link failed');
    gl.useProgram(p);
    gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'Low'), 0);
    if (groups > MRT) gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'High'), 1);
    for (let i = 0; i < groups; i++) gl.uniform1i(gl.getUniformLocation(p, `s${i}`), i);
    return { p, linear: gl.getUniformLocation(p, 'linearOut') };
  };
  const texture = () => {
    const tex = gl.createTexture();
    if (!tex) throw new Error('Texture allocation failed');
    textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIDE, SIDE * 2);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  };
  const target = () => {
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Framebuffer allocation failed');
    framebuffers.push(fbo);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const faces = Array.from({ length: MRT }, texture);
    gl.drawBuffers(faces.map((tex, i) => {
      const slot = gl.COLOR_ATTACHMENT0 + i;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, gl.TEXTURE_2D, tex, 0);
      return slot;
    }));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete framebuffer');
    return { fbo, faces };
  };
  const upload = (layer: Kernel) => Array.from({ length: Math.ceil(layer.outputs / LANES) }, (_, batch) =>
    pack(layer, batch * LANES).map(block => {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Uniform allocation failed');
      buffers.push(buffer);
      gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
      gl.bufferData(gl.UNIFORM_BUFFER, block, gl.STATIC_DRAW);
      return buffer;
    })
  );
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    if (info) backend.renderer = gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || undefined;
    if (detectSoftwareRasterizer(backend.renderer ?? '')) backend.reason = 'software';
    else if (!preferred && !backend.renderer) backend.reason = 'noWebgl';
    else if (!gl.getExtension('EXT_color_buffer_float')) backend.reason = 'noFloat';
    else if (gl.getParameter(gl.MAX_DRAW_BUFFERS) < MRT || gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) < MRT) backend.reason = 'noMrt';
    else backend.reason = undefined;
    if (backend.reason) {
      dispose();
      return;
    }
    backend.reason = 'shader';
    const first = program(1), body = program(CHANNELS / 4);
    backend.reason = 'gpuInit';
    const input = texture();
    const banks = [[target(), target()], [target(), target()]];
    const extra = target();
    const networks = { 2: model[2].map(upload), 4: model[4].map(upload) };
    const convolve: Convolve = (rgba, width, height, scale) => {
      if (width > SIDE || height > SIDE * 2) throw new RangeError('CNN tile exceeds framebuffer');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
      const layers = networks[scale];
      for (let i = 0; i < layers.length; i++) {
        const { p, linear } = i === 0 ? first : body;
        gl.useProgram(p);
        gl.uniform1i(linear, Number(i === layers.length - 1));
        if (i > 0) {
          const source = banks[(i - 1) % 2];
          for (let j = 0; j < CHANNELS / 4; j++) {
            gl.activeTexture(gl.TEXTURE0 + j);
            gl.bindTexture(gl.TEXTURE_2D, source[j >> 2].faces[j % MRT]);
          }
        }
        width -= 2;
        height -= 2;
        gl.viewport(0, 0, width, height);
        layers[i].forEach((blocks, batch) => {
          blocks.forEach((buffer, slot) => gl.bindBufferBase(gl.UNIFORM_BUFFER, slot, buffer));
          gl.bindFramebuffer(gl.FRAMEBUFFER, (banks[i % 2][batch] ?? extra).fbo);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        });
      }
      const plane = 4 * width * height;
      const faces = 3 * scale * scale / 4;
      const result = new Float32Array(faces * plane);
      const output = banks[(layers.length - 1) % 2];
      for (let c = 0; c < faces; c++) {
        if (c % MRT === 0) gl.bindFramebuffer(gl.FRAMEBUFFER, (output[c >> 2] ?? extra).fbo);
        gl.readBuffer(gl.COLOR_ATTACHMENT0 + c % MRT);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, result, c * plane);
      }
      if (gl.isContextLost()) backend.reason = 'contextLost';
      if (backend.reason || gl.getError() !== gl.NO_ERROR) throw new Error('Float readback failed');
      return result;
    };
    backend.reason = undefined;
    return { convolve, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
