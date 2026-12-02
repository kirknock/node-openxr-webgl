/**
 * Raw GLES 3.x entry points via koffi (same FFI pattern as gles-ffi.ts).
 *
 * The prototypes cover the WebGL2-shaped surface Babylon.js touches
 * (enumerated from @babylonjs/core Engines/States/Materials) plus the
 * introspection calls the shim itself needs. Pointer parameters are declared
 * `void *` so JS typed arrays / Buffers pass through directly (borrowed
 * memory, in or out). GLsizeiptr/GLintptr are int64_t.
 */
import koffi from "koffi";
import { cachedProto } from "@kirknock/node-openxr-core/ffi.js";

export type RawFn = (...args: unknown[]) => unknown;

/** GLES C prototypes keyed by function name (WebGL-visible subset). */
const PROTOTYPES: Record<string, string> = {
  // --- state ------------------------------------------------------------
  glActiveTexture: "void glActiveTexture(uint32_t texture)",
  glBlendColor: "void glBlendColor(float red, float green, float blue, float alpha)",
  glBlendEquation: "void glBlendEquation(uint32_t mode)",
  glBlendEquationSeparate: "void glBlendEquationSeparate(uint32_t modeRGB, uint32_t modeAlpha)",
  glBlendFunc: "void glBlendFunc(uint32_t sfactor, uint32_t dfactor)",
  glBlendFuncSeparate:
    "void glBlendFuncSeparate(uint32_t srcRGB, uint32_t dstRGB, uint32_t srcAlpha, uint32_t dstAlpha)",
  glClear: "void glClear(uint32_t mask)",
  glClearColor: "void glClearColor(float red, float green, float blue, float alpha)",
  glClearDepthf: "void glClearDepthf(float d)",
  glClearStencil: "void glClearStencil(int32_t s)",
  glColorMask: "void glColorMask(uint8_t red, uint8_t green, uint8_t blue, uint8_t alpha)",
  glCullFace: "void glCullFace(uint32_t mode)",
  glDepthFunc: "void glDepthFunc(uint32_t func)",
  glDepthMask: "void glDepthMask(uint8_t flag)",
  glDepthRangef: "void glDepthRangef(float n, float f)",
  glDisable: "void glDisable(uint32_t cap)",
  glEnable: "void glEnable(uint32_t cap)",
  glFinish: "void glFinish()",
  glFlush: "void glFlush()",
  glFrontFace: "void glFrontFace(uint32_t mode)",
  glGetError: "uint32_t glGetError()",
  glIsEnabled: "uint8_t glIsEnabled(uint32_t cap)",
  glLineWidth: "void glLineWidth(float width)",
  glPixelStorei: "void glPixelStorei(uint32_t pname, int32_t param)",
  glPolygonOffset: "void glPolygonOffset(float factor, float units)",
  glSampleCoverage: "void glSampleCoverage(float value, uint8_t invert)",
  glHint: "void glHint(uint32_t target, uint32_t mode)",
  glScissor: "void glScissor(int32_t x, int32_t y, int32_t width, int32_t height)",
  glStencilFunc: "void glStencilFunc(uint32_t func, int32_t ref, uint32_t mask)",
  glStencilFuncSeparate:
    "void glStencilFuncSeparate(uint32_t face, uint32_t func, int32_t ref, uint32_t mask)",
  glStencilMask: "void glStencilMask(uint32_t mask)",
  glStencilMaskSeparate: "void glStencilMaskSeparate(uint32_t face, uint32_t mask)",
  glStencilOp: "void glStencilOp(uint32_t sfail, uint32_t dpfail, uint32_t dppass)",
  glStencilOpSeparate:
    "void glStencilOpSeparate(uint32_t face, uint32_t sfail, uint32_t dpfail, uint32_t dppass)",
  glViewport: "void glViewport(int32_t x, int32_t y, int32_t width, int32_t height)",

  // --- queries ------------------------------------------------------------
  glGetBooleanv: "void glGetBooleanv(uint32_t pname, void *data)",
  glGetFloatv: "void glGetFloatv(uint32_t pname, void *data)",
  glGetIntegerv: "void glGetIntegerv(uint32_t pname, void *data)",
  glGetIntegeri_v: "void glGetIntegeri_v(uint32_t target, uint32_t index, void *data)",
  glGetInternalformativ:
    "void glGetInternalformativ(uint32_t target, uint32_t internalformat, uint32_t pname, int32_t bufSize, void *params)",
  glGetString: "const char *glGetString(uint32_t name)",
  glGetStringi: "const char *glGetStringi(uint32_t name, uint32_t index)",

  // --- textures ------------------------------------------------------------
  glBindTexture: "void glBindTexture(uint32_t target, uint32_t texture)",
  glCompressedTexImage2D:
    "void glCompressedTexImage2D(uint32_t target, int32_t level, int32_t internalformat, int32_t width, int32_t height, int32_t border, int64_t imageSize, const void *data)",
  glCompressedTexImage3D:
    "void glCompressedTexImage3D(uint32_t target, int32_t level, int32_t internalformat, int32_t width, int32_t height, int32_t depth, int32_t border, int64_t imageSize, const void *data)",
  glCompressedTexSubImage2D:
    "void glCompressedTexSubImage2D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t width, int32_t height, uint32_t format, int64_t imageSize, const void *data)",
  glCompressedTexSubImage3D:
    "void glCompressedTexSubImage3D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t zoffset, int32_t width, int32_t height, int32_t depth, uint32_t format, int64_t imageSize, const void *data)",
  glCopyTexImage2D:
    "void glCopyTexImage2D(uint32_t target, int32_t level, int32_t internalformat, int32_t x, int32_t y, int32_t width, int32_t height, int32_t border)",
  glCopyTexSubImage2D:
    "void glCopyTexSubImage2D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t x, int32_t y, int32_t width, int32_t height)",
  glCopyTexSubImage3D:
    "void glCopyTexSubImage3D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t zoffset, int32_t x, int32_t y, int32_t width, int32_t height)",
  glDeleteTextures: "void glDeleteTextures(int32_t n, const void *textures)",
  glGenTextures: "void glGenTextures(int32_t n, void *textures)",
  glGenerateMipmap: "void glGenerateMipmap(uint32_t target)",
  glGetTexParameterfv: "void glGetTexParameterfv(uint32_t target, uint32_t pname, void *params)",
  glGetTexParameteriv: "void glGetTexParameteriv(uint32_t target, uint32_t pname, void *params)",
  glIsTexture: "uint8_t glIsTexture(uint32_t texture)",
  glTexImage2D:
    "void glTexImage2D(uint32_t target, int32_t level, int32_t internalformat, int32_t width, int32_t height, int32_t border, uint32_t format, uint32_t type, const void *pixels)",
  glTexImage3D:
    "void glTexImage3D(uint32_t target, int32_t level, int32_t internalformat, int32_t width, int32_t height, int32_t depth, int32_t border, uint32_t format, uint32_t type, const void *pixels)",
  glTexParameterf: "void glTexParameterf(uint32_t target, uint32_t pname, float param)",
  glTexParameterfv: "void glTexParameterfv(uint32_t target, uint32_t pname, const void *params)",
  glTexParameteri: "void glTexParameteri(uint32_t target, uint32_t pname, int32_t param)",
  glTexParameteriv: "void glTexParameteriv(uint32_t target, uint32_t pname, const void *params)",
  glTexStorage2D:
    "void glTexStorage2D(uint32_t target, int32_t levels, int32_t internalformat, int32_t width, int32_t height)",
  glTexStorage3D:
    "void glTexStorage3D(uint32_t target, int32_t levels, int32_t internalformat, int32_t width, int32_t height, int32_t depth)",
  glTexSubImage2D:
    "void glTexSubImage2D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t width, int32_t height, uint32_t format, uint32_t type, const void *pixels)",
  glTexSubImage3D:
    "void glTexSubImage3D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t zoffset, int32_t width, int32_t height, int32_t depth, uint32_t format, uint32_t type, const void *pixels)",

  // --- samplers ------------------------------------------------------------
  glBindSampler: "void glBindSampler(uint32_t unit, uint32_t sampler)",
  glDeleteSamplers: "void glDeleteSamplers(int32_t n, const void *samplers)",
  glGenSamplers: "void glGenSamplers(int32_t n, void *samplers)",
  glSamplerParameterf: "void glSamplerParameterf(uint32_t sampler, uint32_t pname, float param)",
  glSamplerParameterfv: "void glSamplerParameterfv(uint32_t sampler, uint32_t pname, const void *params)",
  glSamplerParameteri: "void glSamplerParameteri(uint32_t sampler, uint32_t pname, int32_t param)",
  glSamplerParameteriv: "void glSamplerParameteriv(uint32_t sampler, uint32_t pname, const void *params)",

  // --- buffers ------------------------------------------------------------
  glBindBuffer: "void glBindBuffer(uint32_t target, uint32_t buffer)",
  glBindBufferBase: "void glBindBufferBase(uint32_t target, uint32_t index, uint32_t buffer)",
  glBindBufferRange:
    "void glBindBufferRange(uint32_t target, uint32_t index, uint32_t buffer, int64_t offset, int64_t size)",
  glBufferData:
    "void glBufferData(uint32_t target, int64_t size, const void *data, uint32_t usage)",
  glBufferSubData: "void glBufferSubData(uint32_t target, int64_t offset, int64_t size, const void *data)",
  glCopyBufferSubData:
    "void glCopyBufferSubData(uint32_t readTarget, uint32_t writeTarget, int64_t readOffset, int64_t writeOffset, int64_t size)",
  glDeleteBuffers: "void glDeleteBuffers(int32_t n, const void *buffers)",
  glGenBuffers: "void glGenBuffers(int32_t n, void *buffers)",
  glGetBufferParameteriv: "void glGetBufferParameteriv(uint32_t target, uint32_t pname, void *params)",
  glGetBufferSubData: "void glGetBufferSubData(uint32_t target, int64_t offset, int64_t size, void *data)",
  glUnmapBuffer: "uint8_t glUnmapBuffer(uint32_t target)",
  glMapBufferRange: "void *glMapBufferRange(uint32_t target, int64_t offset, int64_t length, uint32_t access)",

  // --- vertex arrays ------------------------------------------------------------
  glBindVertexArray: "void glBindVertexArray(uint32_t array)",
  glDeleteVertexArrays: "void glDeleteVertexArrays(int32_t n, const void *arrays)",
  glGenVertexArrays: "void glGenVertexArrays(int32_t n, void *arrays)",
  glDisableVertexAttribArray: "void glDisableVertexAttribArray(uint32_t index)",
  glEnableVertexAttribArray: "void glEnableVertexAttribArray(uint32_t index)",
  glIsVertexArray: "uint8_t glIsVertexArray(uint32_t array)",
  glVertexAttribDivisor: "void glVertexAttribDivisor(uint32_t index, uint32_t divisor)",
  glVertexAttrib4f: "void glVertexAttrib4f(uint32_t index, float x, float y, float z, float w)",
  glVertexAttribI4i: "void glVertexAttribI4i(uint32_t index, int32_t x, int32_t y, int32_t z, int32_t w)",
  glVertexAttribI4ui: "void glVertexAttribI4ui(uint32_t index, uint32_t x, uint32_t y, uint32_t z, uint32_t w)",
  glVertexAttribIPointer:
    "void glVertexAttribIPointer(uint32_t index, int32_t size, uint32_t type, int32_t stride, int64_t offset)",
  glVertexAttribPointer:
    "void glVertexAttribPointer(uint32_t index, int32_t size, uint32_t type, uint8_t normalized, int32_t stride, int64_t offset)",

  // --- drawing ------------------------------------------------------------
  glClearBufferfi: "void glClearBufferfi(uint32_t buffer, int32_t drawbuffer, float depth, int32_t stencil)",
  glClearBufferfv: "void glClearBufferfv(uint32_t buffer, int32_t drawbuffer, const void *value)",
  glClearBufferiv: "void glClearBufferiv(uint32_t buffer, int32_t drawbuffer, const void *value)",
  glClearBufferuiv: "void glClearBufferuiv(uint32_t buffer, int32_t drawbuffer, const void *value)",
  glDrawArrays: "void glDrawArrays(uint32_t mode, int32_t first, int32_t count)",
  glDrawArraysInstanced: "void glDrawArraysInstanced(uint32_t mode, int32_t first, int32_t count, int32_t instancecount)",
  glDrawBuffers: "void glDrawBuffers(int32_t n, const void *bufs)",
  glDrawElements: "void glDrawElements(uint32_t mode, int32_t count, uint32_t type, int64_t indices)",
  glDrawElementsInstanced:
    "void glDrawElementsInstanced(uint32_t mode, int32_t count, uint32_t type, int64_t indices, int32_t instancecount)",
  glReadBuffer: "void glReadBuffer(uint32_t src)",

  // --- transform feedback ------------------------------------------------------------
  glBeginTransformFeedback: "void glBeginTransformFeedback(uint32_t primitiveMode)",
  glBindTransformFeedback: "void glBindTransformFeedback(uint32_t target, uint32_t id)",
  glDeleteTransformFeedbacks: "void glDeleteTransformFeedbacks(int32_t n, const void *ids)",
  glEndTransformFeedback: "void glEndTransformFeedback()",
  glGenTransformFeedbacks: "void glGenTransformFeedbacks(int32_t n, void *ids)",
  glPauseTransformFeedback: "void glPauseTransformFeedback()",
  glResumeTransformFeedback: "void glResumeTransformFeedback()",
  glTransformFeedbackVaryings:
    "void glTransformFeedbackVaryings(uint32_t program, int32_t count, const char **varyings, uint32_t bufferMode)",

  // --- framebuffers / renderbuffers ----------------------------------------
  glBindFramebuffer: "void glBindFramebuffer(uint32_t target, uint32_t framebuffer)",
  glBindRenderbuffer: "void glBindRenderbuffer(uint32_t target, uint32_t renderbuffer)",
  glBlitFramebuffer:
    "void glBlitFramebuffer(int32_t srcX0, int32_t srcY0, int32_t srcX1, int32_t srcY1, int32_t dstX0, int32_t dstY0, int32_t dstX1, int32_t dstY1, uint32_t mask, uint32_t filter)",
  glCheckFramebufferStatus: "uint32_t glCheckFramebufferStatus(uint32_t target)",
  glDeleteFramebuffers: "void glDeleteFramebuffers(int32_t n, const void *framebuffers)",
  glDeleteRenderbuffers: "void glDeleteRenderbuffers(int32_t n, const void *renderbuffers)",
  glFramebufferRenderbuffer:
    "void glFramebufferRenderbuffer(uint32_t target, uint32_t attachment, uint32_t renderbuffertarget, uint32_t renderbuffer)",
  glFramebufferTexture2D:
    "void glFramebufferTexture2D(uint32_t target, uint32_t attachment, uint32_t textarget, uint32_t texture, int32_t level)",
  glFramebufferTextureLayer:
    "void glFramebufferTextureLayer(uint32_t target, uint32_t attachment, uint32_t texture, int32_t level, int32_t layer)",
  glGenFramebuffers: "void glGenFramebuffers(int32_t n, void *framebuffers)",
  glGenRenderbuffers: "void glGenRenderbuffers(int32_t n, void *renderbuffers)",
  glGetFramebufferAttachmentParameteriv:
    "void glGetFramebufferAttachmentParameteriv(uint32_t target, uint32_t attachment, uint32_t pname, void *params)",
  glGetRenderbufferParameteriv:
    "void glGetRenderbufferParameteriv(uint32_t target, uint32_t pname, void *params)",
  glInvalidateFramebuffer: "void glInvalidateFramebuffer(uint32_t target, int32_t numAttachments, const void *attachments)",
  glInvalidateSubFramebuffer:
    "void glInvalidateSubFramebuffer(uint32_t target, int32_t numAttachments, const void *attachments, int32_t x, int32_t y, int32_t width, int32_t height)",
  glReadPixels:
    "void glReadPixels(int32_t x, int32_t y, int32_t width, int32_t height, uint32_t format, uint32_t type, void *pixels)",
  // The same symbol, writing into the bound PIXEL_PACK_BUFFER at a byte offset (WebGL2's readPixels(..., offset)).
  glReadPixelsOffset:
    "void glReadPixels(int32_t x, int32_t y, int32_t width, int32_t height, uint32_t format, uint32_t type, int64_t offset)",
  glRenderbufferStorage: "void glRenderbufferStorage(uint32_t target, uint32_t internalformat, int32_t width, int32_t height)",
  glRenderbufferStorageMultisample:
    "void glRenderbufferStorageMultisample(uint32_t target, int32_t samples, uint32_t internalformat, int32_t width, int32_t height)",

  // --- shaders / programs ------------------------------------------------------------
  glAttachShader: "void glAttachShader(uint32_t program, uint32_t shader)",
  glBindAttribLocation: "void glBindAttribLocation(uint32_t program, uint32_t index, const char *name)",
  glCompileShader: "void glCompileShader(uint32_t shader)",
  glCreateProgram: "uint32_t glCreateProgram()",
  glCreateShader: "uint32_t glCreateShader(uint32_t type)",
  glDeleteProgram: "void glDeleteProgram(uint32_t program)",
  glDeleteShader: "void glDeleteShader(uint32_t shader)",
  glDetachShader: "void glDetachShader(uint32_t program, uint32_t shader)",
  glGetActiveAttrib:
    "void glGetActiveAttrib(uint32_t program, uint32_t index, int32_t bufSize, void *length, void *size, void *type, char *name)",
  glGetActiveUniform:
    "void glGetActiveUniform(uint32_t program, uint32_t index, int32_t bufSize, void *length, void *size, void *type, char *name)",
  glGetAttachedShaders: "void glGetAttachedShaders(uint32_t program, int32_t maxCount, void *count, void *shaders)",
  glGetAttribLocation: "int32_t glGetAttribLocation(uint32_t program, const char *name)",
  glGetProgramInfoLog:
    "void glGetProgramInfoLog(uint32_t program, int32_t bufSize, void *length, char *infoLog)",
  glGetProgramiv: "void glGetProgramiv(uint32_t program, uint32_t pname, void *params)",
  glGetShaderInfoLog:
    "void glGetShaderInfoLog(uint32_t shader, int32_t bufSize, void *length, char *infoLog)",
  glGetShaderPrecisionFormat:
    "void glGetShaderPrecisionFormat(uint32_t shaderType, uint32_t precisionType, void *range, void *precision)",
  glGetShaderSource: "void glGetShaderSource(uint32_t shader, int32_t bufSize, void *length, char *source)",
  glGetShaderiv: "void glGetShaderiv(uint32_t shader, uint32_t pname, void *params)",
  glGetUniformLocation: "int32_t glGetUniformLocation(uint32_t program, const char *name)",
  glIsProgram: "uint8_t glIsProgram(uint32_t program)",
  glIsShader: "uint8_t glIsShader(uint32_t shader)",
  glLinkProgram: "void glLinkProgram(uint32_t program)",
  glReleaseShaderCompiler: "void glReleaseShaderCompiler()",
  glShaderBinary: "void glShaderBinary(int32_t count, const void *shaders, uint32_t binaryformat, const void *binary, int64_t length)",
  glShaderSource: "void glShaderSource(uint32_t shader, int32_t count, const char **string, const int32_t *length)",
  glUniform1f: "void glUniform1f(int32_t location, float v0)",
  glUniform1fv: "void glUniform1fv(int32_t location, int32_t count, const void *value)",
  glUniform1i: "void glUniform1i(int32_t location, int32_t v0)",
  glUniform1iv: "void glUniform1iv(int32_t location, int32_t count, const void *value)",
  glUniform1ui: "void glUniform1ui(int32_t location, uint32_t v0)",
  glUniform1uiv: "void glUniform1uiv(int32_t location, int32_t count, const void *value)",
  glUniform2f: "void glUniform2f(int32_t location, float v0, float v1)",
  glUniform2fv: "void glUniform2fv(int32_t location, int32_t count, const void *value)",
  glUniform2i: "void glUniform2i(int32_t location, int32_t v0, int32_t v1)",
  glUniform2iv: "void glUniform2iv(int32_t location, int32_t count, const void *value)",
  glUniform2ui: "void glUniform2ui(int32_t location, uint32_t v0, uint32_t v1)",
  glUniform2uiv: "void glUniform2uiv(int32_t location, int32_t count, const void *value)",
  glUniform3f: "void glUniform3f(int32_t location, float v0, float v1, float v2)",
  glUniform3fv: "void glUniform3fv(int32_t location, int32_t count, const void *value)",
  glUniform3i: "void glUniform3i(int32_t location, int32_t v0, int32_t v1, int32_t v2)",
  glUniform3iv: "void glUniform3iv(int32_t location, int32_t count, const void *value)",
  glUniform3ui: "void glUniform3ui(int32_t location, uint32_t v0, uint32_t v1, uint32_t v2)",
  glUniform3uiv: "void glUniform3uiv(int32_t location, int32_t count, const void *value)",
  glUniform4f: "void glUniform4f(int32_t location, float v0, float v1, float v2, float v3)",
  glUniform4fv: "void glUniform4fv(int32_t location, int32_t count, const void *value)",
  glUniform4i: "void glUniform4i(int32_t location, int32_t v0, int32_t v1, int32_t v2, int32_t v3)",
  glUniform4iv: "void glUniform4iv(int32_t location, int32_t count, const void *value)",
  glUniform4ui: "void glUniform4ui(int32_t location, uint32_t v0, uint32_t v1, uint32_t v2, uint32_t v3)",
  glUniform4uiv: "void glUniform4uiv(int32_t location, int32_t count, const void *value)",
  glUniformMatrix2fv: "void glUniformMatrix2fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix2x3fv: "void glUniformMatrix2x3fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix2x4fv: "void glUniformMatrix2x4fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix3fv: "void glUniformMatrix3fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix3x2fv: "void glUniformMatrix3x2fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix3x4fv: "void glUniformMatrix3x4fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix4fv: "void glUniformMatrix4fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix4x2fv: "void glUniformMatrix4x2fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUniformMatrix4x3fv: "void glUniformMatrix4x3fv(int32_t location, int32_t count, uint8_t transpose, const void *value)",
  glUseProgram: "void glUseProgram(uint32_t program)",
  glValidateProgram: "void glValidateProgram(uint32_t program)",

  // --- uniform blocks ------------------------------------------------------------
  glGetActiveUniformBlockName:
    "void glGetActiveUniformBlockName(uint32_t program, uint32_t uniformBlockIndex, int32_t bufSize, void *length, char *uniformBlockName)",
  glGetActiveUniformBlockiv:
    "void glGetActiveUniformBlockiv(uint32_t program, uint32_t uniformBlockIndex, uint32_t pname, void *params)",
  glGetUniformBlockIndex: "uint32_t glGetUniformBlockIndex(uint32_t program, const char *uniformBlockName)",
  glGetUniformIndices: "void glGetUniformIndices(uint32_t program, int32_t uniformCount, const char **uniformNames, void *uniformIndices)",
  glGetUniformfv: "void glGetUniformfv(uint32_t program, int32_t location, void *params)",
  glGetUniformiv: "void glGetUniformiv(uint32_t program, int32_t location, void *params)",
  glGetUniformuiv: "void glGetUniformuiv(uint32_t program, int32_t location, void *params)",
  glGetVertexAttribfv: "void glGetVertexAttribfv(uint32_t index, uint32_t pname, void *params)",
  glGetVertexAttribiv: "void glGetVertexAttribiv(uint32_t index, uint32_t pname, void *params)",
  glGetVertexAttribPointerv: "void glGetVertexAttribPointerv(uint32_t index, uint32_t pname, void *pointer)",
  glUniformBlockBinding: "void glUniformBlockBinding(uint32_t program, uint32_t uniformBlockIndex, uint32_t uniformBlockBinding)",

  // --- sync objects ------------------------------------------------------------
  glClientWaitSync: "uint32_t glClientWaitSync(void *sync, uint32_t flags, uint64_t timeout)",
  glDeleteSync: "void glDeleteSync(void *sync)",
  glFenceSync: "void *glFenceSync(uint32_t condition, uint32_t flags)",
  glGetSynciv: "void glGetSynciv(void *sync, uint32_t pname, int32_t bufSize, void *length, void *values)",
  glWaitSync: "void glWaitSync(void *sync, uint32_t flags, uint64_t timeout)",

  // --- queries ------------------------------------------------------------
  glBeginQuery: "void glBeginQuery(uint32_t target, uint32_t id)",
  glDeleteQueries: "void glDeleteQueries(int32_t n, const void *ids)",
  glEndQuery: "void glEndQuery(uint32_t target)",
  glGenQueries: "void glGenQueries(int32_t n, void *ids)",
  glGetQueryObjectuiv: "void glGetQueryObjectuiv(uint32_t id, uint32_t pname, void *params)",
  glGetQueryiv: "void glGetQueryiv(uint32_t target, uint32_t pname, void *params)",
  glQueryCounter: "void glQueryCounter(uint32_t id, uint32_t target)",
};

/** Optional entry points (ES 3.2 indexed state); resolved via eglGetProcAddress. */
const OPTIONAL_PROTOTYPES: Record<string, string> = {
  glBlendEquationSeparatei: "void glBlendEquationSeparatei(uint32_t buf, uint32_t modeRGB, uint32_t modeAlpha)",
  glBlendFuncSeparatei:
    "void glBlendFuncSeparatei(uint32_t buf, uint32_t srcRGB, uint32_t dstRGB, uint32_t srcAlpha, uint32_t dstAlpha)",
  glColorMaski: "void glColorMaski(uint32_t buf, uint8_t r, uint8_t g, uint8_t b, uint8_t a)",
  glDisablei: "void glDisablei(uint32_t target, uint32_t index)",
  glEnablei: "void glEnablei(uint32_t target, uint32_t index)",
};

export type RawGl = Record<string, RawFn> & { missing: string[] };

/**
 * Binds the GLES3 surface from libGLESv2.so.2. Functions that fail to
 * resolve are recorded in `missing` (their shim methods throw if called) —
 * the context stays usable on drivers lacking ES 3.2 extras.
 */
export function loadGles3(): RawGl {
  const lib = koffi.load("libGLESv2.so.2");
  const raw: Record<string, RawFn> = {};
  const missing: string[] = [];

  // Some drivers export ES3 entry points only through eglGetProcAddress
  // (Mesa: glGetBufferSubData, ...), so unresolved names get a second
  // chance through the EGL resolver (pointer-decode pattern from
  // gles-ffi.ts).
  let getProc: RawFn | null = null;
  try {
    const eglLib = koffi.load("libEGL.so.1");
    getProc = eglLib.func("void *eglGetProcAddress(const char *name)") as RawFn;
  } catch {
    getProc = null;
  }
  const resolveViaEgl = (name: string, proto: string): RawFn | undefined => {
    if (getProc === null) return undefined;
    try {
      const ptr = getProc(name);
      if (ptr !== null && ptr !== undefined) {
        return koffi.decode(ptr, cachedProto(proto)) as RawFn;
      }
    } catch {
      // fall through to missing
    }
    return undefined;
  };

  for (const [name, proto] of Object.entries(PROTOTYPES)) {
    try {
      raw[name] = lib.func(proto) as RawFn;
    } catch {
      const viaEgl = resolveViaEgl(name, proto);
      if (viaEgl !== undefined) {
        raw[name] = viaEgl;
      } else {
        missing.push(name);
      }
    }
  }

  // Optional ES 3.2 indexed-state symbols (WebGL2 blendIndexed family).
  for (const [name, proto] of Object.entries(OPTIONAL_PROTOTYPES)) {
    if (raw[name] !== undefined) continue;
    const viaEgl = resolveViaEgl(name, proto);
    if (viaEgl !== undefined) raw[name] = viaEgl;
  }

  return Object.assign(raw, { missing });
}
