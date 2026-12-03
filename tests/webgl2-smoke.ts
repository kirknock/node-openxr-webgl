/**
 * WebGL2 shim smoke test — proves the koffi/EGL WebGL2 path end to end on
 * this machine, in three levels:
 *
 *   a) shim context + clear + readPixels (FFI plumbing, typed returns)
 *   b) shader triangle through the full shim API surface (wrappers,
 *      uniforms, FBO) — mirrors the raw koffi probe but via WebGL calls;
 *      b2) WebGL2 argument semantics the shim maps onto GLES (element
 *      offsets, matrix uniforms, FLIP_Y on sub-image and non-RGBA8 uploads
 *      but not on ImageBitmaps, OES_draw_buffers_indexed)
 *   c) Babylon.js Engine (WebGL2) on the shim: demo scene rendered into a
 *      RenderTargetTexture with pixel-verified output
 *
 * No OpenXR session is involved; the EGL context is standalone.
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context, installWebGL2GlobalClasses } from "../src/webgl2-shim.js";
import { preloadMaterialShaders, SHADER_LANGUAGE } from "@kirknock/node-openxr-core/platform/babylon-headless.js";

const WIDTH = 256;
const HEIGHT = 256;

function fail(msg: string): never {
  console.error(`WEBGL2 SMOKE TEST: FAIL (${msg})`);
  process.exit(1);
}

async function main(): Promise<void> {
  // --- EGL/GLES3 context (the same one the XR session would own) ----------
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  const profile = resolveProfile(env);
  const gles = createHeadlessGlesContext(profile, env);
  console.log(`[smoke] EGL platform=${gles.platform} renderer=${gles.glRenderer}`);

  const gl = createWebGL2Context(env.debug);
  const g = gl as unknown as Record<string, any>;

  // --- level a: clear + readPixels (into an FBO — surfaceless EGL has no
  //     default framebuffer) ------------------------------------------------
  {
    const fbo = g.createFramebuffer();
    const tex = g.createTexture();
    g.bindFramebuffer(g.FRAMEBUFFER, fbo);
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, WIDTH, HEIGHT, 0, g.RGBA, g.UNSIGNED_BYTE, null);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
    if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) {
      fail("level a: framebuffer incomplete");
    }
    g.viewport(0, 0, WIDTH, HEIGHT);
    g.clearColor(0.08, 0.85, 0.24, 1.0);
    g.clear(g.COLOR_BUFFER_BIT);
    const px = g.readPixels(0, 0, WIDTH, HEIGHT, g.RGBA, g.UNSIGNED_BYTE) as Uint8Array;
    const i = (Math.floor(HEIGHT / 2) * WIDTH + Math.floor(WIDTH / 2)) * 4;
    console.log(`[smoke a] clear center pixel = ${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]}`);
    if (!(px[i + 1] > 180 && px[i] < 80 && px[i + 2] < 100 && px[i + 3] === 255)) {
      fail("level a: cleared green did not read back green");
    }
    const err = g.getError();
    if (err !== g.NO_ERROR) fail(`level a: unexpected GL error 0x${err.toString(16)}`);
    const version = g.getParameter(g.VERSION) as string;
    console.log(`[smoke a] VERSION="${version}" MAX_TEXTURE_SIZE=${g.getParameter(g.MAX_TEXTURE_SIZE)}`);
    if (!version.startsWith("WebGL 2.0")) fail("level a: browser-style VERSION string missing");
  }

  // --- level b: shader triangle through the shim ---------------------------
  {
    const vsh = g.createShader(g.VERTEX_SHADER);
    g.shaderSource(
      vsh,
      `#version 300 es
in vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }`,
    );
    g.compileShader(vsh);
    if (g.getShaderParameter(vsh, g.COMPILE_STATUS) !== true) {
      fail(`level b: vertex shader compile: ${g.getShaderInfoLog(vsh)}`);
    }
    const fsh = g.createShader(g.FRAGMENT_SHADER);
    g.shaderSource(
      fsh,
      `#version 300 es
precision highp float;
uniform vec4 tint;
out vec4 fragColor;
void main() { fragColor = tint; }`,
    );
    g.compileShader(fsh);
    if (g.getShaderParameter(fsh, g.COMPILE_STATUS) !== true) {
      fail(`level b: fragment shader compile: ${g.getShaderInfoLog(fsh)}`);
    }
    const prog = g.createProgram();
    g.attachShader(prog, vsh);
    g.attachShader(prog, fsh);
    g.linkProgram(prog);
    if (g.getProgramParameter(prog, g.LINK_STATUS) !== true) {
      fail(`level b: link: ${g.getProgramInfoLog(prog)}`);
    }
    g.useProgram(prog);
    const loc = g.getUniformLocation(prog, "tint");
    if (loc === null) fail("level b: getUniformLocation returned null");
    g.uniform4f(loc, 0.1, 0.9, 0.3, 1.0);

    const vbo = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, vbo);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);

    const fbo = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, fbo);
    const tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, WIDTH, HEIGHT, 0, g.RGBA, g.UNSIGNED_BYTE, null);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
    if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) {
      fail("level b: framebuffer incomplete");
    }
    g.viewport(0, 0, WIDTH, HEIGHT);
    g.clearColor(0, 0, 0, 1);
    g.clear(g.COLOR_BUFFER_BIT);
    g.drawArrays(g.TRIANGLES, 0, 3);
    const px = g.readPixels(0, 0, WIDTH, HEIGHT, g.RGBA, g.UNSIGNED_BYTE) as Uint8Array;
    const i = (Math.floor(HEIGHT / 2) * WIDTH + Math.floor(WIDTH / 2)) * 4;
    console.log(`[smoke b] triangle center pixel = ${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]}`);
    if (!(px[i + 1] > 200 && px[i] < 80 && px[i + 2] < 120)) {
      fail("level b: tinted triangle not visible at center");
    }
    if (g.getError() !== g.NO_ERROR) fail("level b: GL error after draw");
    g.bindFramebuffer(g.FRAMEBUFFER, null);
  }
  // --- level b2: WebGL2 argument semantics the shim maps onto GLES ---------
  {
    // Buffer srcOffset/length and dstOffset/length count elements, not bytes.
    const buffer = g.createBuffer();
    g.bindBuffer(g.COPY_READ_BUFFER, buffer);
    g.bufferData(g.COPY_READ_BUFFER, new Float32Array([9, 1, 2, 3, 9]), g.STATIC_DRAW, 1, 3);
    const size = g.getBufferParameter(g.COPY_READ_BUFFER, g.BUFFER_SIZE) as number;
    if (size !== 12) fail(`level b2: bufferData(srcOffset 1, length 3) stored ${size} bytes, not 12`);
    g.bufferSubData(g.COPY_READ_BUFFER, 4, new Float32Array([7, 8, 5]), 2, 1);
    const back = new Float32Array(4);
    g.getBufferSubData(g.COPY_READ_BUFFER, 0, back, 1, 3);
    if (back.join(",") !== "0,1,5,3") fail(`level b2: buffer element offsets read back ${back.join(",")}, not 0,1,5,3`);

    // Matrix uniforms take srcOffset/srcLength too; getUniform returns every value of a matrix.
    const vsh = g.createShader(g.VERTEX_SHADER);
    g.shaderSource(vsh, "#version 300 es\nvoid main() { gl_Position = vec4(0.0); }");
    g.compileShader(vsh);
    const fsh = g.createShader(g.FRAGMENT_SHADER);
    g.shaderSource(fsh, "#version 300 es\nprecision highp float;\nuniform mat3x2 m;\nuniform mat4 n;\nout vec4 c;\nvoid main() { c = vec4(m[0], m[2]) + n[3]; }");
    g.compileShader(fsh);
    const prog = g.createProgram();
    g.attachShader(prog, vsh);
    g.attachShader(prog, fsh);
    g.linkProgram(prog);
    if (g.getProgramParameter(prog, g.LINK_STATUS) !== true) fail(`level b2: link: ${g.getProgramInfoLog(prog)}`);
    g.useProgram(prog);
    const m = g.getUniformLocation(prog, "m");
    g.uniformMatrix3x2fv(m, false, new Float32Array([99, 1, 2, 3, 4, 5, 6, 99]), 1, 6);
    const mBack = Array.from(g.getUniform(prog, m) as Float32Array).join(",");
    if (mBack !== "1,2,3,4,5,6") fail(`level b2: uniformMatrix3x2fv(srcOffset 1) read back ${mBack}`);
    const n = g.getUniformLocation(prog, "n");
    g.uniformMatrix4fv(n, false, Array.from({ length: 16 }, (_, i) => i));
    const nBack = (g.getUniform(prog, n) as Float32Array).length;
    if (nBack !== 16) fail(`level b2: getUniform(mat4) returned ${nBack} values, not 16`);

    // UNPACK_FLIP_Y applies to sized texSubImage2D data as well: the first row lands on top.
    const tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, 1, 2, 0, g.RGBA, g.UNSIGNED_BYTE, null);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 1);
    g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, 1, 2, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]));
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 0);
    const fbo = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, fbo);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
    const rows = g.readPixels(0, 0, 1, 2, g.RGBA, g.UNSIGNED_BYTE) as Uint8Array;
    if (!(rows[1] === 255 && rows[4] === 255)) fail(`level b2: flipped texSubImage2D rows are ${Array.from(rows).join(",")} (want green below red)`);

    // ...and to data of other formats (one-channel rows, padded to UNPACK_ALIGNMENT 4).
    const red = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, red);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 1);
    g.texImage2D(g.TEXTURE_2D, 0, g.R8, 1, 2, 0, g.RED, g.UNSIGNED_BYTE, new Uint8Array([200, 0, 0, 0, 50, 0, 0, 0]));
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 0);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, red, 0);
    const redRows = g.readPixels(0, 0, 1, 2, g.RGBA, g.UNSIGNED_BYTE) as Uint8Array;
    if (!(redRows[0] === 50 && redRows[4] === 200)) fail(`level b2: flipped R8 rows are ${redRows[0]},${redRows[4]} (want 50 below 200)`);

    // ...but not to an ImageBitmap (a decoded image with close()): its own imageOrientation decides.
    const bitmap = Object.assign(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), { width: 1, height: 2, close() {} });
    g.bindTexture(g.TEXTURE_2D, tex);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 1);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, bitmap);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, 0);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
    const bitmapRows = g.readPixels(0, 0, 1, 2, g.RGBA, g.UNSIGNED_BYTE) as Uint8Array;
    if (!(bitmapRows[0] === 255 && bitmapRows[5] === 255)) fail(`level b2: ImageBitmap rows are ${Array.from(bitmapRows).join(",")} (want red first: FLIP_Y ignored)`);

    // OES_draw_buffers_indexed, over the ES 3.2 indexed state (Babylon's blendParametersPerTarget).
    const indexed = g.getExtension("OES_draw_buffers_indexed");
    if (gles.glVersion.includes("OpenGL ES 3.2")) {
      if (indexed === null) fail("level b2: OES_draw_buffers_indexed missing on GLES 3.2");
      indexed.enableiOES(g.BLEND, 0);
      indexed.blendFuncSeparateiOES(0, g.ONE, g.ZERO, g.ONE, g.ZERO);
      indexed.colorMaskiOES(0, true, true, true, true);
      indexed.disableiOES(g.BLEND, 0);
    }
    if (g.getError() !== g.NO_ERROR) fail("level b2: GL error");
    g.bindFramebuffer(g.FRAMEBUFFER, null);
  }
  console.log("[smoke] levels a+b+b2: PASS");

  // --- level c: Babylon.js WebGL2 Engine on the shim -----------------------
  {
    // Minimal browser globals Babylon touches at import/construction.
    const G = globalThis as Record<string, unknown>;
    G.self ??= globalThis;
    G.navigator ??= { userAgent: "node-openxr", maxTouchPoints: 0, hardwareConcurrency: 1 };
    G.window ??= {
      addEventListener(): void {
        /* no-op */
      },
      removeEventListener(): void {
        /* no-op */
      },
      matchMedia: () => ({ matches: false, addEventListener(): void {} }),
      devicePixelRatio: 1,
    };

    installWebGL2GlobalClasses();
    const { documentShim } = await import("@kirknock/node-openxr-core/platform/headless-canvas.js");
    const { createHeadlessWebglCanvas } = await import("../src/webgl2-engine.js");
    documentShim();
    const canvas = createHeadlessWebglCanvas(gl, WIDTH, HEIGHT);

    const BABYLON = await import("@babylonjs/core");
    // The lazy GLSL import can never settle under tsx: run the loader up front.
    await preloadMaterialShaders(BABYLON.StandardMaterial, SHADER_LANGUAGE.GLSL);
    {
      const store = (BABYLON as unknown as { ShaderStore: { ShadersStore: Record<string, unknown> } })
        .ShaderStore.ShadersStore;
      if (store.defaultVertexShader === undefined) fail("level c: shader store preload failed");
    }

    const engine = new BABYLON.Engine(
      canvas as unknown as ConstructorParameters<typeof BABYLON.Engine>[0],
      false,
      { stencil: true, adaptToDeviceRatio: false },
      false,
    );
    console.log(
      `[smoke c] Babylon Engine ready (WebGL2, ${engine.getGlInfo().vendor ?? ""} ${engine.getGlInfo().renderer ?? ""})`,
    );

    const scene = new BABYLON.Scene(engine);
    scene.clearColor = new BABYLON.Color4(0.06, 0.07, 0.11, 1);
    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0.2, 1, 0.1), scene).intensity = 1.0;

    const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 0.6, segments: 32 }, scene);
    sphere.position.set(0, 1.4, 2);
    const mat = new BABYLON.StandardMaterial("mat", scene);
    mat.diffuseColor = new BABYLON.Color3(0.08, 0.85, 0.24);
    mat.specularColor = new BABYLON.Color3(0.35, 0.35, 0.35);
    sphere.material = mat;

    const ground = BABYLON.MeshBuilder.CreateGround("ground", { width: 24, height: 24 }, scene);
    const gmat = new BABYLON.StandardMaterial("gmat", scene);
    gmat.diffuseColor = new BABYLON.Color3(0.25, 0.27, 0.31);
    gmat.specularColor = BABYLON.Color3.Black();
    ground.material = gmat;


    const camera = new BABYLON.FreeCamera("cam", new BABYLON.Vector3(0, 1.4, -1), scene);
    camera.minZ = 0.05;
    camera.maxZ = 100;
    camera.setTarget(new BABYLON.Vector3(0, 1.4, 2));
    scene.activeCamera = camera;

    const target = new BABYLON.RenderTargetTexture("rtt", { width: WIDTH, height: HEIGHT }, scene, false);
    target.renderList = [sphere, ground];
    target.activeCamera = camera;
    scene.customRenderTargets.push(target);

    gl.setDrawingBufferSize(WIDTH, HEIGHT);
    // Multiple renders: first may compile/finalize effects, later ones draw.
    for (let i = 0; i < 3; i++) {
      engine.beginFrame();
      scene.render();
      engine.endFrame();
      if (i === 0) {
        console.log(`[smoke c] effect ready after first render: ${mat.getEffect()?.isReady() === true}`);
      }
    }

    const buffer = await target.readPixels();
    if (buffer === null || buffer === undefined) fail("level c: readPixels returned nothing");
    const raw =
      buffer instanceof Uint8Array
        ? buffer
        : new Uint8Array((buffer).buffer, (buffer).byteOffset, (buffer).byteLength);
    const at = (xf: number, yf: number): [number, number, number] => {
      const i = (Math.floor(yf * HEIGHT) * WIDTH + Math.floor(xf * WIDTH)) * 4;
      return [raw[i], raw[i + 1], raw[i + 2]];
    };
    const center = at(0.5, 0.5);
    const sky = at(0.5, 0.95); // bottom-first readback: top of view
    console.log(`[smoke c] sphere@center=(${center.join(",")}) sky=(${sky.join(",")})`);
    if (!(center[1] > 70 && center[1] > center[0] * 2 && center[1] > center[2] * 2)) {
      fail(`level c: sphere not green at center (got ${center.join(",")})`);
    }
    if (!(sky[2] > sky[1])) {
      fail(`level c: sky not blue-dominant (got ${sky.join(",")})`);
    }

    engine.dispose();
  }

  console.log("WEBGL2 SMOKE TEST: PASS");
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("WEBGL2 SMOKE TEST: ERROR", err);
  process.exit(1);
});
