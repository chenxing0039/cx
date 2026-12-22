#include "win_dialogs.h"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <commdlg.h>
#include <vector>

namespace svp {

static std::string wideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  std::string out(len, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), out.data(), len, nullptr, nullptr);
  return out;
}

std::string openMediaFileDialog() {
  wchar_t fileBuf[4096] = { 0 };
  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.lpstrFilter =
    L"所有视频/图片/音频 (*.mov;*.mp4;*.mkv;*.avi;*.webm;*.png;*.jpg;*.wav;*.mp3)\0"
    L"*.mov;*.mp4;*.mkv;*.avi;*.webm;*.m4v;*.ts;*.png;*.jpg;*.jpeg;*.webp;*.wav;*.mp3;*.flac;*.aac\0"
    L"所有文件 (*.*)\0*.*\0";
  ofn.lpstrFile = fileBuf;
  ofn.nMaxFile = static_cast<DWORD>(sizeof(fileBuf) / sizeof(wchar_t));
  ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
  ofn.lpstrTitle = L"选择视频/媒体文件 (原生直解 HAP / DXV3 / H.264 / HEVC)";

  if (GetOpenFileNameW(&ofn)) {
    return wideToUtf8(std::wstring(fileBuf));
  }
  return {};
}

} // namespace svp
#else
namespace svp {
std::string openMediaFileDialog() { return {}; }
} // namespace svp
#endif
