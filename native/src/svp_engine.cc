#include <napi.h>
#include "hap_dxv_parser.h"

namespace {

Napi::Object GetEngineInfo(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  Napi::Object obj = Napi::Object::New(env);
  obj.Set("version", "3.0.0-beta.1");
#if defined(_WIN32)
  obj.Set("backend", "Direct3D 11 / NVDEC");
  obj.Set("maxOutputs", 4);
#elif defined(__APPLE__)
  obj.Set("backend", "Metal / VideoToolbox");
  obj.Set("maxOutputs", 2);
#else
  obj.Set("backend", "Vulkan / OpenGL / VAAPI");
  obj.Set("maxOutputs", 4);
#endif
  obj.Set("hapSupported", true);
  obj.Set("dxv3Supported", true);
  return obj;
}

Napi::Object ProbeMediaFile(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::string filePath;
  if (info.Length() >= 1 && info[0].IsString()) {
    filePath = info[0].As<Napi::String>().Utf8Value();
  }
  svp::MediaProbeResult r = svp::probeQuickTimeOrMp4(filePath);
  Napi::Object out = Napi::Object::New(env);
  out.Set("codec", r.codec);
  out.Set("fourcc", r.fourcc);
  out.Set("hasAlpha", r.hasAlpha);
  out.Set("pipeline", r.pipeline);
  out.Set("fileSizeBytes", static_cast<double>(r.fileSizeBytes));
  out.Set("width", r.width);
  out.Set("height", r.height);
  out.Set("fps", r.fps);
  out.Set("durationSec", r.durationSec);
  return out;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getEngineInfo", Napi::Function::New(env, GetEngineInfo));
  exports.Set("probeMediaFile", Napi::Function::New(env, ProbeMediaFile));
  return exports;
}

NODE_API_MODULE(svp_native_engine, Init)

} // namespace
