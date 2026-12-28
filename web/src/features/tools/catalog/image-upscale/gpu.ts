import { RADIUS, type Convolve, type Kernel } from './cnn';
import { TILE } from './logic';

// Largest tile pass is 3× pass-2: 1 input texture + 2×4 ping-pong RGBA32F MRT surfaces (9 × 404² × 16 B).
const SIDE = 2 * (TILE + RADIUS + 2);
const vertex = `#version 300 es
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

function fragment(groups: number) {
  const inputs = Array.from({ length: groups }, (_, i) => i);
  return `#version 300 es
precision highp float;
precision highp sampler2D;
layout(std140) uniform Layer { vec4 bias[4]; mat4 k[144]; };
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
    ${inputs.map(i => `{
      vec4 v=texelFetch(s${i},p,0);
      int j=(t*${groups}+${i})*4;
      a+=k[j]*v; b+=k[j+1]*v; c+=k[j+2]*v; d+=k[j+3]*v;
    }`).join('\n')}
  }
  if (!linearOut) {
    a=max(a,0.1*a); b=max(b,0.1*b); c=max(c,0.1*c); d=max(d,0.1*d);
  }
}`;
}

/** Packs weights into std140 mat4 blocks projecting each RGBA input group onto 4 output channels. */
function pack({ inputs, outputs, bias, weights }: Kernel) {
  const block = new Float32Array(16 + 144 * 16);
  block.set(bias);
  for (let row = 0; row < inputs * 9; row++) {
    for (let out = 0; out < outputs; out++) {
      const index = (row >> 2) * 64 + (out >> 2) * 16 + (row & 3) * 4 + (out & 3);
      block[16 + index] = weights[row * outputs + out];
    }
  }
  return block;
}

export interface Accelerator {
  convolve: Convolve;
  dispose: () => void;
}

/** Allocates fixed-size ping-pong MRT textures and UBO weights per job; caller falls back to CPU on context failure. */
export function createAccelerator(layers: Kernel[]): Accelerator | undefined {
  if (typeof OffscreenCanvas === 'undefined') return;
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', {
    antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return;
  const textures: WebGLTexture[] = [], buffers: WebGLBuffer[] = [];
  const framebuffers: WebGLFramebuffer[] = [], programs: WebGLProgram[] = [];
  function dispose() {
    for (const f of framebuffers) gl!.deleteFramebuffer(f);
    for (const t of textures) gl!.deleteTexture(t);
    for (const b of buffers) gl!.deleteBuffer(b);
    for (const p of programs) gl!.deleteProgram(p);
    gl!.getExtension('WEBGL_lose_context')?.loseContext();
  }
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
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'Shader link failed');
    gl.useProgram(p);
    gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'Layer'), 0);
    for (let i = 0; i < groups; i++) gl.uniform1i(gl.getUniformLocation(p, `s${i}`), i);
    return { p, linear: gl.getUniformLocation(p, 'linearOut') };
  };
  const texture = () => {
    const tex = gl.createTexture();
    if (!tex) throw new Error('Texture allocation failed');
    textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIDE, SIDE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  };
  try {
    // Reject software WebGL2 rasterizers (SwiftShader/llvmpipe) that bypass failIfMajorPerformanceCaveat on headless GPUs.
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const software = info && /swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|basic render driver/i
      .test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    if (software || !gl.getExtension('EXT_color_buffer_float') || gl.getParameter(gl.MAX_DRAW_BUFFERS) < 4) {
      dispose();
      return;
    }
    const first = program(1), body = program(4);
    const input = texture();
    const targets = [0, 1].map(() => {
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('Framebuffer allocation failed');
      framebuffers.push(fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      const faces = Array.from({ length: 4 }, texture);
      gl.drawBuffers(faces.map((tex, i) => {
        const slot = gl.COLOR_ATTACHMENT0 + i;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, slot, gl.TEXTURE_2D, tex, 0);
        return slot;
      }));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete framebuffer');
      return faces;
    });
    for (const layer of layers) {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Uniform allocation failed');
      buffers.push(buffer);
      gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
      gl.bufferData(gl.UNIFORM_BUFFER, pack(layer), gl.STATIC_DRAW);
    }
    const convolve: Convolve = (rgba, width, height) => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
      for (let i = 0; i < layers.length; i++) {
        const { p, linear } = i === 0 ? first : body;
        gl.useProgram(p);
        gl.uniform1i(linear, Number(i === layers.length - 1));
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, buffers[i]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffers[i % 2]);
        if (i > 0) {
          for (let j = 0; j < 4; j++) {
            gl.activeTexture(gl.TEXTURE0 + j);
            gl.bindTexture(gl.TEXTURE_2D, targets[(i - 1) % 2][j]);
          }
        }
        width -= 2;
        height -= 2;
        gl.viewport(0, 0, width, height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      const plane = 4 * width * height;
      const result = new Float32Array(3 * plane);
      for (let c = 0; c < 3; c++) {
        gl.readBuffer(gl.COLOR_ATTACHMENT0 + c);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, result, c * plane);
      }
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('Float readback failed');
      return result;
    };
    return { convolve, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
