#pragma once

#include "gl_loader.h"
#include "types.h"

namespace svp {

class PatternRenderer {
public:
  PatternRenderer() = default;
  ~PatternRenderer();

  bool init();
  void destroy();

  // Render a built-in GPU test pattern directly into an internal reusable RGBA8 texture and return its GLuint
  GLuint renderPattern(PatternKind kind, const PatternParams& p, int w, int h, float timeSec);

private:
  void ensureFbo(int w, int h);

  GLuint program_ = 0;
  GLuint vao_ = 0;
  GLuint vbo_ = 0;
  GLuint fbo_ = 0;
  GLuint tex_ = 0;
  int fboW_ = 0;
  int fboH_ = 0;
};

} // namespace svp
