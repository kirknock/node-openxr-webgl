/**
 * The default framebuffer on a target (setDefaultFramebufferTarget), as WebGL
 * has its drawing buffer:
 *
 *   - depth starts at 1 and stencil at 0: a fullscreen draw at depth 0.5
 *     with depth testing on (LESS) and a stencil test for 0 lands without a
 *     clear first. Babylon's frame graphs draw their last post process into
 *     the canvas that way; on Mesa's undefined (zero) depth it drew nothing.
 *   - drawBuffers([BACK]) and readBuffer(BACK) work on it, as on a canvas
 *   - readPixels into a PIXEL_PACK_BUFFER at an offset (Babylon's async
 *     readback: Gaussian-splat streaming validates its GPU decode with it)
 *   - setting the target leaves the page's scissor test and depth and
 *     stencil write masks as they were
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context } from "../src/webgl2-shim.js";

function fail(msg: string): never {
  console.error(`DEFAULT FRAMEBUFFER SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

const env = xrEnv(process.env, xrEnvDebug(process.env));
createHeadlessGlesContext(resolveProfile(env), env);
const g = createWebGL2Context(env.debug) as unknown as Any;

const SIZE = 4;
const target = g.createTexture();
g.bindTexture(g.TEXTURE_2D, target);
g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, SIZE, SIZE, 0, g.RGBA, g.UNSIGNED_BYTE, null);
g.bindTexture(g.TEXTURE_2D, null);

// Page state the target switch must keep.
g.enable(g.SCISSOR_TEST);
g.scissor(0, 0, SIZE, SIZE);
g.depthMask(false);
g.stencilMask(0x0f);
g.setDefaultFramebufferTarget(target.name, SIZE, SIZE);
if (g.isEnabled(g.SCISSOR_TEST) !== true) fail("the scissor test was turned off");
if (g.getParameter(g.DEPTH_WRITEMASK) !== false) fail("the depth write mask was changed");
if (g.getParameter(g.STENCIL_WRITEMASK) !== 0x0f) fail("the stencil write mask was changed");
console.log("[default-framebuffer] scissor test and write masks kept");

const compile = (type: number, source: string): Any => {
  const shader = g.createShader(type);
  g.shaderSource(shader, source);
  g.compileShader(shader);
  if (g.getShaderParameter(shader, g.COMPILE_STATUS) !== true) fail(`compile: ${g.getShaderInfoLog(shader)}`);
  return shader;
};
const program = g.createProgram();
g.attachShader(program, compile(g.VERTEX_SHADER,
  "#version 300 es\nvoid main() { vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0); gl_Position = vec4(p, 0.0, 1.0); }"));
g.attachShader(program, compile(g.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main() { o = vec4(1.0, 0.0, 0.0, 1.0); }"));
g.linkProgram(program);
if (g.getProgramParameter(program, g.LINK_STATUS) !== true) fail(`link: ${g.getProgramInfoLog(program)}`);

g.bindFramebuffer(g.FRAMEBUFFER, null);
g.viewport(0, 0, SIZE, SIZE);
g.enable(g.DEPTH_TEST);
g.depthFunc(g.LESS);
g.enable(g.STENCIL_TEST);
g.stencilFunc(g.EQUAL, 0, 0xff);
g.useProgram(program);
g.bindVertexArray(g.createVertexArray());
g.drawArrays(g.TRIANGLES, 0, 3);
const px = new Uint8Array(4);
g.readPixels(1, 1, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
if (px[0] !== 255 || px[3] !== 255) fail(`a depth- and stencil-tested draw left ${[...px].join(",")}: depth is not 1 or stencil not 0`);
console.log("[default-framebuffer] fresh target: depth 1, stencil 0");

const pack = g.createBuffer();
g.bindBuffer(g.PIXEL_PACK_BUFFER, pack);
g.bufferData(g.PIXEL_PACK_BUFFER, 8, g.STREAM_READ);
g.readPixels(1, 1, 1, 1, g.RGBA, g.UNSIGNED_BYTE, 4);
const packed = new Uint8Array(8);
g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, packed);
g.bindBuffer(g.PIXEL_PACK_BUFFER, null);
if (packed[4] !== 255 || packed[7] !== 255 || packed[0] !== 0) fail(`readPixels into a pack buffer at offset 4 gave ${[...packed].join(",")}`);
console.log("[default-framebuffer] readPixels into a PIXEL_PACK_BUFFER at an offset");

if (g.getError() !== g.NO_ERROR) fail("GL error");

// WebGL's default framebuffer takes [BACK] and BACK; an FBO only COLOR_ATTACHMENTn.
g.drawBuffers([g.BACK]);
g.readBuffer(g.BACK);
const err = g.getError();
if (err !== g.NO_ERROR) fail(`drawBuffers([BACK]) / readBuffer(BACK) on the default framebuffer: GL error 0x${err.toString(16)}`);
console.log("[default-framebuffer] drawBuffers([BACK]) and readBuffer(BACK) accepted");

console.log("DEFAULT FRAMEBUFFER SMOKE: PASS");
process.exit(0);
