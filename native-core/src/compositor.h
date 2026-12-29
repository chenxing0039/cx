#pragma once

#include "gl_loader.h"
#include "layer_player.h"
#include "types.h"
#include "test_patterns.h"

#include <memory>
#include <vector>

namespace svp {

struct RenderLayerSlot {
  const LayerPlayer* player = nullptr;
  const CellConfig* cell = nullptr;
  const MediaItem* media = nullptr;
};

class StageCompositor {
public:
  StageCompositor() = default;
  ~StageCompositor();

  bool init(int stageW, int stageH);
  void destroy();
  void resize(int stageW, int stageH, int originX = 0, int originY = 0);

  // Composite all visible layers (bottom-to-top: index N-1 down to 0) + optional smooth crossfade
  void renderStage(
    const std::vector<RenderLayerSlot>& slots,
    PatternRenderer& patternRenderer,
    float masterBrightness,
    float timeSec,
    float nowSec = -1.0f
  );

  // Start a smooth GPU crossfade from current presented frame to incoming Cue over durationSec
  void beginCrossfade(float durationSec, float nowSec);
  bool isCrossfading() const { return fadeActive_; }

  // Capture current live presented frame into holdFbo in 1 GPU blit (zero decoder pause!)
  void captureHoldFrame();

  GLuint liveTexture() const { return fadeActive_ ? presentTex_ : stageTex_; }
  GLuint holdTexture() const { return holdTex_; }
  int width() const { return stageW_; }
  int height() const { return stageH_; }
  int logicalWidth() const { return logicalW_; }
  int logicalHeight() const { return logicalH_; }
  int logicalOriginX() const { return originX_; }
  int logicalOriginY() const { return originY_; }

private:
  bool createShaders();
  void createQuad();
  void ensureFbos(int w, int h);

  int stageW_ = 1920;
  int stageH_ = 1080;
  int logicalW_ = 3840;
  int logicalH_ = 2160;
  int originX_ = 0;
  int originY_ = 0;

  GLuint stageFbo_ = 0;
  GLuint stageTex_ = 0;
  GLuint holdFbo_ = 0;
  GLuint holdTex_ = 0;
  GLuint fadeFromFbo_ = 0;
  GLuint fadeFromTex_ = 0;
  GLuint presentFbo_ = 0;
  GLuint presentTex_ = 0;

  bool fadeActive_ = false;
  bool fadeArmed_ = false;
  float fadeArmSec_ = 0.0f;
  float fadeStartSec_ = 0.0f;
  float fadeDurationSec_ = 0.5f;

  GLuint program_ = 0;
  GLuint fadeProgram_ = 0;
  GLuint vao_ = 0;
  GLuint vbo_ = 0;
  GLuint fsVao_ = 0;
  GLuint fsVbo_ = 0;
};

} // namespace svp
