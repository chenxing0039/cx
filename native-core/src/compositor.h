#pragma once

#include "gl_loader.h"
#include "layer_player.h"

#include <memory>
#include <vector>

namespace svp {

class StageCompositor {
public:
  StageCompositor() = default;
  ~StageCompositor();

  bool init(int stageW, int stageH);
  void destroy();
  void resize(int stageW, int stageH);

  // Composite all visible layers (bottom-to-top: index N-1 down to 0, so Layer 1 is on top)
  void renderStage(
    const std::vector<std::unique_ptr<LayerPlayer>>& layers,
    float masterBrightness
  );

  // Capture current live stageFbo into holdFbo in 1 GPU blit (zero decoder pause!)
  void captureHoldFrame();

  GLuint liveTexture() const { return stageTex_; }
  GLuint holdTexture() const { return holdTex_; }
  int width() const { return stageW_; }
  int height() const { return stageH_; }

private:
  bool createShaders();
  void createQuad();
  void ensureFbos(int w, int h);

  int stageW_ = 1920;
  int stageH_ = 1080;

  GLuint stageFbo_ = 0;
  GLuint stageTex_ = 0;
  GLuint holdFbo_ = 0;
  GLuint holdTex_ = 0;

  GLuint program_ = 0;
  GLuint vao_ = 0;
  GLuint vbo_ = 0;
};

} // namespace svp
