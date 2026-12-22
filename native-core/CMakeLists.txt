cmake_minimum_required(VERSION 3.20)
project(StageVisualPlayer VERSION 3.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

# 1. GLFW 3.4 (static)
set(GLFW_BUILD_DOCS OFF CACHE BOOL "" FORCE)
set(GLFW_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GLFW_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(GLFW_INSTALL OFF CACHE BOOL "" FORCE)
FetchContent_Declare(
  glfw
  GIT_REPOSITORY https://github.com/glfw/glfw.git
  GIT_TAG 3.4
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(glfw)

# 2. Dear ImGui v1.91.8
FetchContent_Declare(
  imgui
  GIT_REPOSITORY https://github.com/ocornut/imgui.git
  GIT_TAG v1.91.8
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(imgui)

# 3. nlohmann/json v3.11.3 (header-only for .svp project persistence & mpv audio device list)
set(JSON_BuildTests OFF CACHE INTERNAL "")
FetchContent_Declare(
  nlohmann_json
  GIT_REPOSITORY https://github.com/nlohmann/json.git
  GIT_TAG v3.11.3
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(nlohmann_json)

add_library(imgui_lib STATIC
  ${imgui_SOURCE_DIR}/imgui.cpp
  ${imgui_SOURCE_DIR}/imgui_draw.cpp
  ${imgui_SOURCE_DIR}/imgui_tables.cpp
  ${imgui_SOURCE_DIR}/imgui_widgets.cpp
  ${imgui_SOURCE_DIR}/backends/imgui_impl_glfw.cpp
  ${imgui_SOURCE_DIR}/backends/imgui_impl_opengl3.cpp
)
target_include_directories(imgui_lib PUBLIC
  ${imgui_SOURCE_DIR}
  ${imgui_SOURCE_DIR}/backends
)
target_link_libraries(imgui_lib PUBLIC glfw)

# 4. Stage Visual Player 3.0 Pure Native C++ Executable
set(SVP_SOURCES
  src/main.cpp
  src/gl_loader.cpp
  src/mpv_bridge.cpp
  src/layer_player.cpp
  src/test_patterns.cpp
  src/compositor.cpp
  src/output_manager.cpp
  src/hardware_io.cpp
  src/project_io.cpp
  src/show_controller.cpp
  src/ui_panels.cpp
  src/win_dialogs.cpp
)

if(WIN32)
  list(APPEND SVP_SOURCES app.rc)
  add_executable(StageVisualPlayer WIN32 ${SVP_SOURCES})
else()
  add_executable(StageVisualPlayer ${SVP_SOURCES})
endif()

target_include_directories(StageVisualPlayer PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/src
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party
)

find_package(OpenGL REQUIRED)

target_link_libraries(StageVisualPlayer PRIVATE
  glfw
  imgui_lib
  nlohmann_json::nlohmann_json
  OpenGL::GL
)

if(WIN32)
  target_link_libraries(StageVisualPlayer PRIVATE comdlg32 ole32 shell32 dwmapi winmm ws2_32)
  target_compile_definitions(StageVisualPlayer PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS UNICODE _UNICODE)
  if(MSVC)
    target_compile_options(StageVisualPlayer PRIVATE /utf-8 /W3)
    set_target_properties(StageVisualPlayer PROPERTIES LINK_FLAGS "/ENTRY:mainCRTStartup")
  endif()
endif()

# 3b. stb (for stb_image_write.h JPEG preview encoding)
FetchContent_Declare(
  stb
  GIT_REPOSITORY https://github.com/nothings/stb.git
  GIT_TAG master
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(stb)

# 5. Headless Native Background Engine (svp-engine.exe) for Hybrid Pro Console
add_executable(svp-engine
  src/engine_main.cpp
  src/gl_loader.cpp
  src/mpv_bridge.cpp
  src/layer_player.cpp
  src/test_patterns.cpp
  src/compositor.cpp
  src/output_manager.cpp
  src/hardware_io.cpp
  src/preview_server.cpp
)
target_include_directories(svp-engine PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/src
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party
  ${stb_SOURCE_DIR}
)
target_link_libraries(svp-engine PRIVATE
  glfw
  nlohmann_json::nlohmann_json
  OpenGL::GL
)
if(WIN32)
  target_link_libraries(svp-engine PRIVATE winmm ws2_32 dwmapi ole32)
  target_compile_definitions(svp-engine PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS UNICODE _UNICODE)
  if(MSVC)
    target_compile_options(svp-engine PRIVATE /utf-8 /W3)
  endif()
elseif(APPLE)
  target_compile_definitions(svp-engine PRIVATE GL_SILENCE_DEPRECATION)
  set_target_properties(svp-engine PROPERTIES
    BUILD_RPATH "@executable_path"
    INSTALL_RPATH "@executable_path"
  )
endif()

