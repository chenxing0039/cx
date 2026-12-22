#include "win_dialogs.h"
#include <algorithm>
#include <filesystem>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <commdlg.h>
#include <shlobj.h>
#include <shellapi.h>
#include <vector>
#endif

namespace svp {

static bool isSupportedExt(const std::string& extLower) {
  static const char* exts[] = {
    ".mov", ".mp4", ".mkv", ".avi", ".webm", ".m4v", ".ts",
    ".png", ".jpg", ".jpeg", ".webp", ".bmp",
    ".wav", ".mp3", ".flac", ".aac", ".ogg"
  };
  for (const char* e : exts) {
    if (extLower == e) return true;
  }
  return false;
}

std::vector<std::string> scanMediaDirectory(const std::string& utf8Dir) {
  std::vector<std::string> res;
  if (utf8Dir.empty()) return res;
  try {
    std::filesystem::path dir = std::filesystem::u8path(utf8Dir);
    if (!std::filesystem::exists(dir) || !std::filesystem::is_directory(dir)) return res;
    for (const auto& entry : std::filesystem::directory_iterator(dir)) {
      if (!entry.is_regular_file()) continue;
      std::string ext = entry.path().extension().string();
      std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
      if (isSupportedExt(ext)) {
        auto u8 = entry.path().u8string();
        res.emplace_back(reinterpret_cast<const char*>(u8.data()), u8.size());
      }
    }
  } catch (...) {}
  return res;
}

#ifdef _WIN32
static std::string wideToUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  std::string out(len, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), out.data(), len, nullptr, nullptr);
  return out;
}

static std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int len = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring out(len, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), out.data(), len);
  return out;
}

std::string openMediaFileDialog() {
  wchar_t fileBuf[4096] = { 0 };
  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.lpstrFilter =
    L"所有支持媒体 (*.mov;*.mp4;*.mkv;*.avi;*.webm;*.png;*.jpg;*.wav;*.mp3)\0"
    L"*.mov;*.mp4;*.mkv;*.avi;*.webm;*.m4v;*.ts;*.png;*.jpg;*.jpeg;*.webp;*.wav;*.mp3;*.flac;*.aac\0"
    L"所有文件 (*.*)\0*.*\0";
  ofn.lpstrFile = fileBuf;
  ofn.nMaxFile = static_cast<DWORD>(sizeof(fileBuf) / sizeof(wchar_t));
  ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
  ofn.lpstrTitle = L"选择视频/媒体文件 (原生直解 HAP / DXV3 / H.264 / HEVC)";
  if (GetOpenFileNameW(&ofn)) return wideToUtf8(std::wstring(fileBuf));
  return {};
}

std::vector<std::string> openMediaFilesDialog() {
  std::vector<wchar_t> buf(65536, 0);
  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.lpstrFilter =
    L"所有支持媒体 (*.mov;*.mp4;*.mkv;*.avi;*.webm;*.png;*.jpg;*.wav;*.mp3)\0"
    L"*.mov;*.mp4;*.mkv;*.avi;*.webm;*.m4v;*.ts;*.png;*.jpg;*.jpeg;*.webp;*.wav;*.mp3;*.flac;*.aac\0"
    L"所有文件 (*.*)\0*.*\0";
  ofn.lpstrFile = buf.data();
  ofn.nMaxFile = static_cast<DWORD>(buf.size());
  ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_ALLOWMULTISELECT | OFN_EXPLORER;
  ofn.lpstrTitle = L"导入媒体文件 (支持多选)";

  std::vector<std::string> res;
  if (!GetOpenFileNameW(&ofn)) return res;

  const wchar_t* p = buf.data();
  std::wstring dir(p);
  p += dir.size() + 1;
  if (*p == 0) {
    res.push_back(wideToUtf8(dir));
  } else {
    while (*p) {
      std::wstring fname(p);
      res.push_back(wideToUtf8(dir + L"\\" + fname));
      p += fname.size() + 1;
    }
  }
  return res;
}

std::string openFolderDialog() {
  BROWSEINFOW bi{};
  bi.lpszTitle = L"选择要导入的媒体文件夹";
  bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
  LPITEMIDLIST pidl = SHBrowseForFolderW(&bi);
  if (!pidl) return {};
  wchar_t pathBuf[MAX_PATH] = { 0 };
  std::string out;
  if (SHGetPathFromIDListW(pidl, pathBuf)) {
    out = wideToUtf8(std::wstring(pathBuf));
  }
  CoTaskMemFree(pidl);
  return out;
}

std::string openProjectDialog() {
  wchar_t fileBuf[4096] = { 0 };
  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.lpstrFilter = L"Stage Visual Player 工程 (*.svp)\0*.svp\0所有文件 (*.*)\0*.*\0";
  ofn.lpstrFile = fileBuf;
  ofn.nMaxFile = static_cast<DWORD>(sizeof(fileBuf) / sizeof(wchar_t));
  ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
  ofn.lpstrTitle = L"打开 SVP 工程";
  if (GetOpenFileNameW(&ofn)) return wideToUtf8(std::wstring(fileBuf));
  return {};
}

std::string saveProjectDialog(const std::string& defaultName) {
  wchar_t fileBuf[4096] = { 0 };
  std::wstring defW = utf8ToWide(defaultName);
  wcsncpy(fileBuf, defW.c_str(), 4095);
  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.lpstrFilter = L"Stage Visual Player 工程 (*.svp)\0*.svp\0";
  ofn.lpstrDefExt = L"svp";
  ofn.lpstrFile = fileBuf;
  ofn.nMaxFile = static_cast<DWORD>(sizeof(fileBuf) / sizeof(wchar_t));
  ofn.Flags = OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR;
  ofn.lpstrTitle = L"保存 SVP 工程";
  if (GetSaveFileNameW(&ofn)) return wideToUtf8(std::wstring(fileBuf));
  return {};
}

void revealInExplorer(const std::string& utf8Path) {
  if (utf8Path.empty()) return;
  std::wstring arg = L"/select,\"" + utf8ToWide(utf8Path) + L"\"";
  ShellExecuteW(nullptr, L"open", L"explorer.exe", arg.c_str(), nullptr, SW_SHOWNORMAL);
}
#else
std::string openMediaFileDialog() { return {}; }
std::vector<std::string> openMediaFilesDialog() { return {}; }
std::string openFolderDialog() { return {}; }
std::string openProjectDialog() { return {}; }
std::string saveProjectDialog(const std::string&) { return {}; }
void revealInExplorer(const std::string&) {}
#endif

} // namespace svp
