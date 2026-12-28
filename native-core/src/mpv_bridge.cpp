#include "mpv_bridge.h"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace svp::mpv {

static Api g_api{};
static bool g_loaded = false;
#ifdef _WIN32
static HMODULE g_lib = nullptr;
#else
static void* g_lib = nullptr;
#endif

template <typename T>
static bool loadSym(T& fn, const char* name) {
#ifdef _WIN32
  fn = reinterpret_cast<T>(GetProcAddress(g_lib, name));
#else
  fn = reinterpret_cast<T>(dlsym(g_lib, name));
#endif
  return fn != nullptr;
}

bool loadLibrary(std::string& outError) {
  if (g_loaded) return true;
#ifdef _WIN32
  const wchar_t* candidates[] = { L"libmpv-2.dll", L"mpv-2.dll", L"mpv-1.dll" };
  for (const wchar_t* name : candidates) {
    g_lib = LoadLibraryW(name);
    if (g_lib) break;
  }
  if (!g_lib) {
    outError = "未找到 libmpv-2.dll，请确保 libmpv-2.dll 与 SVP_Native_Core.exe 在同一目录下。";
    return false;
  }
#elif defined(__APPLE__)
  const char* candidates[] = {
    "@executable_path/libmpv.2.dylib",
    "@executable_path/libmpv.dylib",
    "./libmpv.2.dylib",
    "libmpv.2.dylib",
    "libmpv.dylib",
    "/opt/homebrew/lib/libmpv.2.dylib",
    "/usr/local/lib/libmpv.2.dylib"
  };
  for (const char* name : candidates) {
    g_lib = dlopen(name, RTLD_NOW);
    if (g_lib) break;
  }
  if (!g_lib) {
    outError = "Failed to load libmpv.2.dylib on macOS.";
    return false;
  }
#else
  const char* candidates[] = { "libmpv.so.2", "libmpv.so", "libmpv.2.dylib" };
  for (const char* name : candidates) {
    g_lib = dlopen(name, RTLD_NOW);
    if (g_lib) break;
  }
  if (!g_lib) {
    outError = "Failed to load libmpv shared library.";
    return false;
  }
#endif

  bool ok = true;
  ok &= loadSym(g_api.client_api_version, "mpv_client_api_version");
  ok &= loadSym(g_api.create, "mpv_create");
  ok &= loadSym(g_api.initialize, "mpv_initialize");
  ok &= loadSym(g_api.terminate_destroy, "mpv_terminate_destroy");
  ok &= loadSym(g_api.set_option_string, "mpv_set_option_string");
  ok &= loadSym(g_api.set_property, "mpv_set_property");
  ok &= loadSym(g_api.set_property_string, "mpv_set_property_string");
  ok &= loadSym(g_api.get_property, "mpv_get_property");
  ok &= loadSym(g_api.get_property_string, "mpv_get_property_string");
  ok &= loadSym(g_api.observe_property, "mpv_observe_property");
  ok &= loadSym(g_api.free_mem, "mpv_free");
  ok &= loadSym(g_api.command, "mpv_command");
  ok &= loadSym(g_api.command_async, "mpv_command_async");
  ok &= loadSym(g_api.wait_event, "mpv_wait_event");
  ok &= loadSym(g_api.error_string, "mpv_error_string");

  ok &= loadSym(g_api.render_context_create, "mpv_render_context_create");
  ok &= loadSym(g_api.render_context_set_update_callback, "mpv_render_context_set_update_callback");
  ok &= loadSym(g_api.render_context_update, "mpv_render_context_update");
  ok &= loadSym(g_api.render_context_render, "mpv_render_context_render");
  ok &= loadSym(g_api.render_context_report_swap, "mpv_render_context_report_swap");
  ok &= loadSym(g_api.render_context_free, "mpv_render_context_free");

  if (!ok) {
    outError = "libmpv-2.dll 缺少必要的 API 导出符号，请确认使用 libmpv v2。";
    unloadLibrary();
    return false;
  }

  g_loaded = true;
  return true;
}

void unloadLibrary() {
  g_loaded = false;
  g_api = Api{};
  if (g_lib) {
#ifdef _WIN32
    FreeLibrary(g_lib);
#else
    dlclose(g_lib);
#endif
    g_lib = nullptr;
  }
}

const Api& api() { return g_api; }
bool isLoaded() { return g_loaded; }

} // namespace svp::mpv
