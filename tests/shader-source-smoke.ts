/**
 * WebGL shading-language semantics on GLES (src/shader-source.ts), on real GL:
 *
 *   - a uniform block declared without a layout is std140, the only WebGL 2
 *     layout: its vec2 array, filled with std140 data, reads back right
 *   - full precision whatever the shader says: an R32F texel of 2^20 + 1,
 *     fetched through a default-precision (lowp) sampler, stays exact, as on
 *     a desktop browser
 *   - locals declared without a value start at zero, as in a browser: a
 *     struct accumulated into (Babylon's area lights) and a builtin
 *   - getShaderSource returns the page's own source
 *   - a uniform value given as a string converts to a number, as in a browser
 *   - vertexAttrib4f sets a disabled attribute's constant value; sampleCoverage
 *     and hint exist (WebGL methods Babylon doesn't call, but pages may)
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context } from "../src/webgl2-shim.js";

function fail(msg: string): never {
  console.error(`SHADER-SOURCE SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

const env = xrEnv(process.env, xrEnvDebug(process.env));
createHeadlessGlesContext(resolveProfile(env), env);
const g = createWebGL2Context(env.debug) as unknown as Any;

const VERTEX = "#version 300 es\nvoid main() { vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0); gl_Position = vec4(p, 0.0, 1.0); }";

function program(fragment: string, vertex = VERTEX): Any {
  const compile = (type: number, source: string): Any => {
    const shader = g.createShader(type);
    g.shaderSource(shader, source);
    g.compileShader(shader);
    if (g.getShaderParameter(shader, g.COMPILE_STATUS) !== true) fail(`compile: ${g.getShaderInfoLog(shader)}`);
    return shader;
  };
  const p = g.createProgram();
  g.attachShader(p, compile(g.VERTEX_SHADER, vertex));
  const fs = compile(g.FRAGMENT_SHADER, fragment);
  g.attachShader(p, fs);
  g.linkProgram(p);
  if (g.getProgramParameter(p, g.LINK_STATUS) !== true) fail(`link: ${g.getProgramInfoLog(p)}`);
  if (g.getShaderSource(fs) !== fragment) fail("getShaderSource does not return the page's source");
  return p;
}

/** Draws one pixel with `p` and returns its red byte. */
function draw(p: Any): number {
  const target = g.createTexture();
  g.bindTexture(g.TEXTURE_2D, target);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, 1, 1, 0, g.RGBA, g.UNSIGNED_BYTE, null);
  const fbo = g.createFramebuffer();
  g.bindFramebuffer(g.FRAMEBUFFER, fbo);
  g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, target, 0);
  g.viewport(0, 0, 1, 1);
  g.useProgram(p);
  g.bindVertexArray(g.createVertexArray());
  g.drawArrays(g.TRIANGLES, 0, 3);
  const px = new Uint8Array(4);
  g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  return px[0];
}

// 1. A uniform block with no layout qualifier, filled as std140 (each vec2 array element 16 bytes).
const ubo = program(
  "#version 300 es\nprecision highp float;\nuniform Block { vec4 head; vec2 ranges[4]; } block;\nout vec4 o;\nvoid main() { o = vec4(block.ranges[2].y == 999.0 && block.head.x == 1.0 ? 1.0 : 0.0, 0.0, 0.0, 1.0); }",
);
const data = new Float32Array(4 + 4 * 4); // head, then 4 elements of a 16-byte stride
data[0] = 1;
data[4 + 2 * 4 + 1] = 999; // ranges[2].y
const buffer = g.createBuffer();
g.bindBuffer(g.UNIFORM_BUFFER, buffer);
g.bufferData(g.UNIFORM_BUFFER, data, g.STATIC_DRAW);
g.uniformBlockBinding(ubo, g.getUniformBlockIndex(ubo, "Block"), 0);
g.bindBufferBase(g.UNIFORM_BUFFER, 0, buffer);
if (draw(ubo) !== 255) fail("a uniform block without a layout is not std140");
console.log("[shader-source] uniform block without a layout: std140");

// 2. A default-precision sampler (lowp in a fragment shader) over an R32F texel of 2^20 + 1.
const precise = program(
  "#version 300 es\nprecision mediump float;\nuniform sampler2D mask;\nout vec4 o;\nvoid main() { float v = texelFetch(mask, ivec2(0, 0), 0).r; o = vec4(v - 1048576.0 == 1.0 ? 1.0 : 0.0, 0.0, 0.0, 1.0); }",
);
const mask = g.createTexture();
g.activeTexture(g.TEXTURE1); // unit 0 is where draw() makes its render target
g.bindTexture(g.TEXTURE_2D, mask);
g.texImage2D(g.TEXTURE_2D, 0, g.R32F, 1, 1, 0, g.RED, g.FLOAT, new Float32Array([2 ** 20 + 1]));
g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
g.useProgram(precise);
g.uniform1i(g.getUniformLocation(precise, "mask"), 1);
g.activeTexture(g.TEXTURE0);
if (draw(precise) !== 255) fail("2^20 + 1 through a default-precision sampler is not exact");
console.log("[shader-source] default precision: full (2^20 + 1 exact)");

// 3. Locals declared without a value are zero: a struct and a vec3 that the shader only adds to.
const zeroed = program(
  "#version 300 es\nprecision highp float;\nstruct info { vec3 diffuse; vec3 specular; float weights[2]; };\n" +
    "info accumulate(vec3 x) { info result; result.diffuse += x; result.specular += x; result.weights[1] += 1.0; return result; }\n" +
    "out vec4 o;\nvoid main() { info r = accumulate(vec3(0.25)); vec3 sum; sum += r.diffuse + r.specular; " +
    "o = vec4(all(equal(sum, vec3(0.5))) && r.weights[0] == 0.0 && r.weights[1] == 1.0 ? 1.0 : 0.0, 0.0, 0.0, 1.0); }",
);
if (draw(zeroed) !== 255) fail("locals declared without a value do not start at zero");
console.log("[shader-source] uninitialized locals: zero");

// 4. uniform1f(location, "0.5"): WebIDL converts the string (Babylon's custom procedural textures).
const halfRed = program("#version 300 es\nprecision highp float;\nuniform float v;\nout vec4 o;\nvoid main() { o = vec4(v, 0.0, 0.0, 1.0); }");
g.useProgram(halfRed);
g.uniform1f(g.getUniformLocation(halfRed, "v"), "0.5");
const red = draw(halfRed);
if (red < 126 || red > 129) fail(`uniform1f with "0.5" drew red ${red}, not ~128`);
console.log("[shader-source] uniform value as a string: converted");

// 5. A disabled attribute reads its constant value (vertexAttrib4f), as the default (0,0,0,1) otherwise.
const constant = program(
  "#version 300 es\nprecision highp float;\nin vec4 tint;\nout vec4 o;\nvoid main() { o = tint; }",
  "#version 300 es\nlayout(location = 3) in vec4 color;\nout vec4 tint;\nvoid main() { vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0); tint = color; gl_Position = vec4(p, 0.0, 1.0); }",
);
g.disableVertexAttribArray(3);
g.vertexAttrib4f(3, 1, 0, 0, 1);
if (draw(constant) !== 255) fail("vertexAttrib4f did not set the constant attribute value");
g.vertexAttrib4f(3, 0, 0, 0, 1);
g.sampleCoverage(1, false);
g.hint(g.GENERATE_MIPMAP_HINT, g.DONT_CARE);
console.log("[shader-source] vertexAttrib4f, sampleCoverage, hint");

if (g.getError() !== g.NO_ERROR) fail("GL error");
console.log("SHADER-SOURCE SMOKE: PASS");
process.exit(0);
