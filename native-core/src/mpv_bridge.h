#pragma once

#include <cstdint>
#include <string>

// Frozen C ABI definitions for libmpv v2 (libmpv-2.dll / libmpv.so.2 / libmpv.2.dylib)
struct mpv_handle;
struct mpv_render_context;

enum mpv_format : int {
  MPV_FORMAT_NONE = 0,
  MPV_FORMAT_STRING = 1,
  MPV_FORMAT_OSD_STRING = 2,
  MPV_FORMAT_FLAG = 3,
  MPV_FORMAT_INT64 = 4,
  MPV_FORMAT_DOUBLE = 5,
};

enum mpv_event_id : int {
  MPV_EVENT_NONE = 0,
  MPV_EVENT_SHUTDOWN = 1,
  MPV_EVENT_START_FILE = 6,
  MPV_EVENT_END_FILE = 7,
  MPV_EVENT_FILE_LOADED = 8,
  MPV_EVENT_PLAYBACK_RESTART = 21,
  MPV_EVENT_PROPERTY_CHANGE = 22,
};

struct mpv_event_property {
  const char* name;
  int format;
  void* data;
};

struct mpv_event {
  int event_id;
  int error;
  uint64_t reply_userdata;
  void* data;
};

enum mpv_render_param_type : int {
  MPV_RENDER_PARAM_INVALID = 0,
  MPV_RENDER_PARAM_API_TYPE = 1,
  MPV_RENDER_PARAM_OPENGL_INIT_PARAMS = 2,
  MPV_RENDER_PARAM_OPENGL_FBO = 3,
  MPV_RENDER_PARAM_FLIP_Y = 4,
  MPV_RENDER_PARAM_DEPTH = 5,
  MPV_RENDER_PARAM_ICC_PROFILE = 6,
  MPV_RENDER_PARAM_AMBIENT_LIGHT = 7,
  MPV_RENDER_PARAM_X11_DISPLAY = 8,
  MPV_RENDER_PARAM_WL_DISPLAY = 9,
  MPV_RENDER_PARAM_ADVANCED_CONTROL = 10,
  MPV_RENDER_PARAM_NEXT_FRAME_INFO = 11,
  MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME = 12,
  MPV_RENDER_PARAM_SKIP_RENDERING = 13,
};

enum mpv_render_update_flag : uint64_t {
  MPV_RENDER_UPDATE_FRAME = 1 << 0,
};

struct mpv_render_param {
  int type;
  void* data;
};

struct mpv_opengl_init_params {
  void* (*get_proc_address)(void* ctx, const char* name);
  void* get_proc_address_ctx;
};

struct mpv_opengl_fbo {
  int fbo;
  int w;
  int h;
  int internal_format;
};

typedef void (*mpv_render_update_fn)(void* cb_ctx);

namespace svp::mpv {

struct Api {
  unsigned long (*client_api_version)() = nullptr;
  mpv_handle* (*create)() = nullptr;
  int (*initialize)(mpv_handle* ctx) = nullptr;
  void (*terminate_destroy)(mpv_handle* ctx) = nullptr;
  int (*set_option_string)(mpv_handle* ctx, const char* name, const char* data) = nullptr;
  int (*set_property)(mpv_handle* ctx, const char* name, int format, void* data) = nullptr;
  int (*set_property_string)(mpv_handle* ctx, const char* name, const char* data) = nullptr;
  int (*get_property)(mpv_handle* ctx, const char* name, int format, void* data) = nullptr;
  char* (*get_property_string)(mpv_handle* ctx, const char* name) = nullptr;
  int (*observe_property)(mpv_handle* mpv, uint64_t reply_userdata, const char* name, int format) = nullptr;
  void (*free_mem)(void* data) = nullptr;
  int (*command)(mpv_handle* ctx, const char** args) = nullptr;
  int (*command_async)(mpv_handle* ctx, uint64_t reply_userdata, const char** args) = nullptr;
  mpv_event* (*wait_event)(mpv_handle* ctx, double timeout) = nullptr;
  const char* (*error_string)(int error) = nullptr;

  int (*render_context_create)(mpv_render_context** res, mpv_handle* mpv, mpv_render_param* params) = nullptr;
  void (*render_context_set_update_callback)(mpv_render_context* ctx, mpv_render_update_fn callback, void* callback_ctx) = nullptr;
  uint64_t (*render_context_update)(mpv_render_context* ctx) = nullptr;
  int (*render_context_render)(mpv_render_context* ctx, mpv_render_param* params) = nullptr;
  void (*render_context_report_swap)(mpv_render_context* ctx) = nullptr;
  void (*render_context_free)(mpv_render_context* ctx) = nullptr;
};

bool loadLibrary(std::string& outError);
void unloadLibrary();
const Api& api();
bool isLoaded();

} // namespace svp::mpv
