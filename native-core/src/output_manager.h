#pragma once

#include "gl_loader.h"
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

  // Open a borderless fullscreen output window on monitorIndex sharing mainWindow's GL textures
  bool openOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex);
  void closeOutputOnMonitor(GLFWwindow* mainWindow, int monitorIndex);
  void closeAll(GLFWwindow* mainWindow);

  bool isMonitorActive(int monitorIndex) const;
  size_t activeCount() const { return slots_.size(); }

  // Render shared GPU texture (liveTex or holdTex, or pure black if blackout) to all open outputs
  void presentAll(GLFWwindow* mainWindow, GLuint texId, bool blackout);

private:
  std::vector<OutputSlot> slots_;
};

} // namespace svp
