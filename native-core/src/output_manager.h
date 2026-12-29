#pragma once

#include "gl_loader.h"
#include "types.h"
#include <GLFW/glfw3.h>
#include <string>
#include <vector>

namespace svp {

struct DisplayInfo {
  int index = 0;
  std::string name;
  int x = 0;
  int y = 0;
  int width = 1920;
  int height = 1080;
  int refreshRate = 60;
  bool primary = false;
};

struct OutputSlot {
  int monitorIndex = -1;
  std::string screenId; // Optional ScreenConfig binding
  std::string label;
  GLFWwindow* window = nullptr;
  GLuint program = 0;
  GLuint vao = 0;
  GLuint vbo = 0;
};

class OutputManager {
public:
  OutputManager() = default;
  ~OutputManager();

  std::vector<DisplayInfo> enumerateDisplays() const;

  bool openOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex, const std::string& screenId = "");
  void closeOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex);
  void closeAll(GLFWwindow* mainWindow);

  // Sync open output windows to match all Screens that have monitorIndex >= 0
  void syncWithScreens(GLFWwindow* mainWindow, const std::vector<ScreenConfig>& screens, bool enabled);

  bool isMonitorActive(int monitorIndex) const;
  size_t activeCount() const { return slots_.size(); }

  // Present shared GPU texture (liveTex or holdTex, or pure black if blackout) to all open outputs
  // Automatically crops each Screen's (x,y,w,h) region and fills the physical LED monitor with screen color/feather/rotation!
  void presentAll(
    GLFWwindow* mainWindow,
    GLuint texId,
    int stageW,
    int stageH,
    const std::vector<ScreenConfig>& screens,
    bool blackout,
    int stageOriginX = 0,
    int stageOriginY = 0
  );

private:
  std::vector<OutputSlot> slots_;
};

} // namespace svp
