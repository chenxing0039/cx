#include "gl_loader.h"
#include <GLFW/glfw3.h>

namespace svp::gl {

PFNGLGENFRAMEBUFFERSPROC glGenFramebuffers = nullptr;
PFNGLDELETEFRAMEBUFFERSPROC glDeleteFramebuffers = nullptr;
PFNGLBINDFRAMEBUFFERPROC glBindFramebuffer = nullptr;
PFNGLFRAMEBUFFERTEXTURE2DPROC glFramebufferTexture2D = nullptr;
PFNGLCHECKFRAMEBUFFERSTATUSPROC glCheckFramebufferStatus = nullptr;
PFNGLBLITFRAMEBUFFERPROC glBlitFramebuffer = nullptr;

PFNGLGENVERTEXARRAYSPROC glGenVertexArrays = nullptr;
PFNGLDELETEVERTEXARRAYSPROC glDeleteVertexArrays = nullptr;
PFNGLBINDVERTEXARRAYPROC glBindVertexArray = nullptr;
PFNGLGENBUFFERSPROC glGenBuffers = nullptr;
PFNGLDELETEBUFFERSPROC glDeleteBuffers = nullptr;
PFNGLBINDBUFFERPROC glBindBuffer = nullptr;
PFNGLBUFFERDATAPROC glBufferData = nullptr;
PFNGLBUFFERSUBDATAPROC glBufferSubData = nullptr;
PFNGLENABLEVERTEXATTRIBARRAYPROC glEnableVertexAttribArray = nullptr;
PFNGLVERTEXATTRIBPOINTERPROC glVertexAttribPointer = nullptr;

PFNGLCREATESHADERPROC glCreateShader = nullptr;
PFNGLDELETESHADERPROC glDeleteShader = nullptr;
PFNGLSHADERSOURCEPROC glShaderSource = nullptr;
PFNGLCOMPILESHADERPROC glCompileShader = nullptr;
PFNGLGETSHADERIVPROC glGetShaderiv = nullptr;
PFNGLGETSHADERINFOLOGPROC glGetShaderInfoLog = nullptr;
PFNGLCREATEPROGRAMPROC glCreateProgram = nullptr;
PFNGLDELETEPROGRAMPROC glDeleteProgram = nullptr;
PFNGLATTACHSHADERPROC glAttachShader = nullptr;
PFNGLDETACHSHADERPROC glDetachShader = nullptr;
PFNGLLINKPROGRAMPROC glLinkProgram = nullptr;
PFNGLGETPROGRAMIVPROC glGetProgramiv = nullptr;
PFNGLGETPROGRAMINFOLOGPROC glGetProgramInfoLog = nullptr;
PFNGLUSEPROGRAMPROC glUseProgram = nullptr;
PFNGLGETUNIFORMLOCATIONPROC glGetUniformLocation = nullptr;
PFNGLGETATTRIBLOCATIONPROC glGetAttribLocation = nullptr;
PFNGLUNIFORM1IPROC glUniform1i = nullptr;
PFNGLUNIFORM1FPROC glUniform1f = nullptr;
PFNGLUNIFORM2FPROC glUniform2f = nullptr;
PFNGLUNIFORM3FPROC glUniform3f = nullptr;
PFNGLUNIFORM4FPROC glUniform4f = nullptr;
PFNGLUNIFORMMATRIX4FVPROC glUniformMatrix4fv = nullptr;

PFNGLACTIVETEXTUREPROC glActiveTexture = nullptr;
PFNGLBLENDEQUATIONPROC glBlendEquation = nullptr;
PFNGLBLENDEQUATIONSEPARATEPROC glBlendEquationSeparate = nullptr;
PFNGLBLENDFUNCSEPARATEPROC glBlendFuncSeparate = nullptr;
PFNGLBINDSAMPLERPROC glBindSampler = nullptr;
PFNGLGETSTRINGIPROC glGetStringi = nullptr;
PFNGLMAPBUFFERPROC glMapBuffer = nullptr;
PFNGLUNMAPBUFFERPROC glUnmapBuffer = nullptr;

template <typename T>
static bool loadOne(T& fn, const char* name) {
  fn = reinterpret_cast<T>(glfwGetProcAddress(name));
  return fn != nullptr;
}

bool loadFunctions() {
  bool ok = true;
  ok &= loadOne(glGenFramebuffers, "glGenFramebuffers");
  ok &= loadOne(glDeleteFramebuffers, "glDeleteFramebuffers");
  ok &= loadOne(glBindFramebuffer, "glBindFramebuffer");
  ok &= loadOne(glFramebufferTexture2D, "glFramebufferTexture2D");
  ok &= loadOne(glCheckFramebufferStatus, "glCheckFramebufferStatus");
  ok &= loadOne(glBlitFramebuffer, "glBlitFramebuffer");

  ok &= loadOne(glGenVertexArrays, "glGenVertexArrays");
  ok &= loadOne(glDeleteVertexArrays, "glDeleteVertexArrays");
  ok &= loadOne(glBindVertexArray, "glBindVertexArray");
  ok &= loadOne(glGenBuffers, "glGenBuffers");
  ok &= loadOne(glDeleteBuffers, "glDeleteBuffers");
  ok &= loadOne(glBindBuffer, "glBindBuffer");
  ok &= loadOne(glBufferData, "glBufferData");
  ok &= loadOne(glBufferSubData, "glBufferSubData");
  ok &= loadOne(glEnableVertexAttribArray, "glEnableVertexAttribArray");
  ok &= loadOne(glVertexAttribPointer, "glVertexAttribPointer");

  ok &= loadOne(glCreateShader, "glCreateShader");
  ok &= loadOne(glDeleteShader, "glDeleteShader");
  ok &= loadOne(glShaderSource, "glShaderSource");
  ok &= loadOne(glCompileShader, "glCompileShader");
  ok &= loadOne(glGetShaderiv, "glGetShaderiv");
  ok &= loadOne(glGetShaderInfoLog, "glGetShaderInfoLog");
  ok &= loadOne(glCreateProgram, "glCreateProgram");
  ok &= loadOne(glDeleteProgram, "glDeleteProgram");
  ok &= loadOne(glAttachShader, "glAttachShader");
  ok &= loadOne(glDetachShader, "glDetachShader");
  ok &= loadOne(glLinkProgram, "glLinkProgram");
  ok &= loadOne(glGetProgramiv, "glGetProgramiv");
  ok &= loadOne(glGetProgramInfoLog, "glGetProgramInfoLog");
  ok &= loadOne(glUseProgram, "glUseProgram");
  ok &= loadOne(glGetUniformLocation, "glGetUniformLocation");
  ok &= loadOne(glGetAttribLocation, "glGetAttribLocation");
  ok &= loadOne(glUniform1i, "glUniform1i");
  ok &= loadOne(glUniform1f, "glUniform1f");
  ok &= loadOne(glUniform2f, "glUniform2f");
  ok &= loadOne(glUniform3f, "glUniform3f");
  ok &= loadOne(glUniform4f, "glUniform4f");
  ok &= loadOne(glUniformMatrix4fv, "glUniformMatrix4fv");

  ok &= loadOne(glActiveTexture, "glActiveTexture");
  ok &= loadOne(glBlendEquation, "glBlendEquation");
  ok &= loadOne(glBlendEquationSeparate, "glBlendEquationSeparate");
  ok &= loadOne(glBlendFuncSeparate, "glBlendFuncSeparate");
  loadOne(glBindSampler, "glBindSampler");
  loadOne(glGetStringi, "glGetStringi");
  loadOne(glMapBuffer, "glMapBuffer");
  loadOne(glUnmapBuffer, "glUnmapBuffer");
  return ok;
}

} // namespace svp::gl
