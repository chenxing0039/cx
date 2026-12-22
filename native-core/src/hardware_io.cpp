#include "hardware_io.h"
#include <cmath>
#include <cstdio>
#include <cstring>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <mmsystem.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#endif

namespace svp {

#ifdef _WIN32
static std::string wideToUtf8Local(const wchar_t* w) {
  if (!w || !*w) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  if (len <= 1) return {};
  std::string s(len - 1, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), len - 1, nullptr, nullptr);
  return s;
}

static void CALLBACK midiInCallback(HMIDIIN /*hMidiIn*/, UINT wMsg, DWORD_PTR dwInstance, DWORD_PTR dwParam1, DWORD_PTR /*dwParam2*/) {
  if (wMsg != MIM_DATA) return;
  auto* self = reinterpret_cast<MidiInput*>(dwInstance);
  if (!self) return;
  uint8_t status = static_cast<uint8_t>(dwParam1 & 0xFF);
  uint8_t data1 = static_cast<uint8_t>((dwParam1 >> 8) & 0x7F);
  uint8_t data2 = static_cast<uint8_t>((dwParam1 >> 16) & 0x7F);
  // Note On with velocity > 0 OR Program Change
  if (((status & 0xF0) == 0x90 && data2 > 0) || (status & 0xF0) == 0xC0) {
    self->pushNoteFromCallback(static_cast<int>(data1));
  }
}
#endif

std::vector<std::string> MidiInput::enumerateDevices() const {
  std::vector<std::string> out;
#ifdef _WIN32
  UINT count = midiInGetNumDevs();
  for (UINT i = 0; i < count; ++i) {
    MIDIINCAPSW caps{};
    if (midiInGetDevCapsW(i, &caps, sizeof(caps)) == MMSYSERR_NOERROR) {
      out.push_back(wideToUtf8Local(caps.szPname));
    }
  }
#endif
  return out;
}

bool MidiInput::open(int deviceIndex) {
  close();
#ifdef _WIN32
  if (deviceIndex < 0 || static_cast<UINT>(deviceIndex) >= midiInGetNumDevs()) return false;
  HMIDIIN h = nullptr;
  if (midiInOpen(&h, static_cast<UINT>(deviceIndex), reinterpret_cast<DWORD_PTR>(midiInCallback), reinterpret_cast<DWORD_PTR>(this), CALLBACK_FUNCTION) != MMSYSERR_NOERROR) {
    return false;
  }
  midiInStart(h);
  handle_ = h;
  devIndex_ = deviceIndex;
  open_ = true;
  return true;
#else
  (void)deviceIndex;
  return false;
#endif
}

void MidiInput::close() {
#ifdef _WIN32
  if (handle_) {
    HMIDIIN h = static_cast<HMIDIIN>(handle_);
    midiInStop(h);
    midiInReset(h);
    midiInClose(h);
    handle_ = nullptr;
  }
#endif
  open_ = false;
  devIndex_ = -1;
}

void MidiInput::pushNoteFromCallback(int note) {
  lastNote_.store(note);
  std::lock_guard<std::mutex> lk(mtx_);
  if (notes_.size() < 64) notes_.push(note);
}

bool MidiInput::popNote(int& outNote) {
  std::lock_guard<std::mutex> lk(mtx_);
  if (notes_.empty()) return false;
  outNote = notes_.front();
  notes_.pop();
  return true;
}

// ==================== BACKUP UDP SYNC ====================
BackupSync::BackupSync() {
#ifdef _WIN32
  WSADATA wsa{};
  WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
}

BackupSync::~BackupSync() {
  shutdown();
}

void BackupSync::shutdown() {
#ifdef _WIN32
  if (sock_ != ~uintptr_t(0)) {
    closesocket(static_cast<SOCKET>(sock_));
    sock_ = ~uintptr_t(0);
  }
#endif
  role_ = BackupRole::Off;
}

bool BackupSync::configure(BackupRole role, const std::string& targetIp, int port) {
  shutdown();
  role_ = role;
  targetIp_ = targetIp;
  port_ = port;
  if (role == BackupRole::Off) return true;

#ifdef _WIN32
  SOCKET s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (s == INVALID_SOCKET) {
    role_ = BackupRole::Off;
    return false;
  }
  u_long nonBlock = 1;
  ioctlsocket(s, FIONBIO, &nonBlock);
  int reuse = 1;
  setsockopt(s, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuse), sizeof(reuse));

  if (role == BackupRole::Backup) {
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons(static_cast<u_short>(port));
    if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
      closesocket(s);
      role_ = BackupRole::Off;
      return false;
    }
  }
  sock_ = static_cast<uintptr_t>(s);
  return true;
#else
  return false;
#endif
}

void BackupSync::sendCommand(const SyncCommand& cmd) {
#ifdef _WIN32
  if (role_ != BackupRole::Master || sock_ == ~uintptr_t(0)) return;
  char buf[256];
  int len = std::snprintf(buf, sizeof(buf), "SVP3|%s|%d|%d|%d", cmd.action.c_str(), cmd.pageIndex, cmd.cueIndex, cmd.flag);
  if (len <= 0) return;

  sockaddr_in dst{};
  dst.sin_family = AF_INET;
  dst.sin_port = htons(static_cast<u_short>(port_));
  inet_pton(AF_INET, targetIp_.c_str(), &dst.sin_addr);
  sendto(static_cast<SOCKET>(sock_), buf, len, 0, reinterpret_cast<sockaddr*>(&dst), sizeof(dst));
  ++sentCount_;
#else
  (void)cmd;
#endif
}

bool BackupSync::pollCommand(SyncCommand& outCmd) {
#ifdef _WIN32
  if (role_ != BackupRole::Backup || sock_ == ~uintptr_t(0)) return false;
  char buf[256];
  sockaddr_in from{};
  int fromLen = sizeof(from);
  int n = recvfrom(static_cast<SOCKET>(sock_), buf, sizeof(buf) - 1, 0, reinterpret_cast<sockaddr*>(&from), &fromLen);
  if (n <= 0) return false;
  buf[n] = '\0';
  char act[64] = { 0 };
  int pg = 0, cue = 0, fl = 0;
  if (std::sscanf(buf, "SVP3|%63[^|]|%d|%d|%d", act, &pg, &cue, &fl) == 4) {
    outCmd.action = act;
    outCmd.pageIndex = pg;
    outCmd.cueIndex = cue;
    outCmd.flag = fl;
    ++recvCount_;
    return true;
  }
#else
  (void)outCmd;
#endif
  return false;
}

// ==================== SMPTE LTC GENERATOR ====================
void LtcGenerator::start(int fps, int startHour, int startMin, int startSec, bool audioOut) {
  stop();
  fps_ = (fps == 24 || fps == 25 || fps == 30) ? fps : 25;
  totalSec_ = startHour * 3600.0 + startMin * 60.0 + startSec;
  running_.store(true);
  audioEnabled_.store(audioOut);
  if (audioOut) {
    audioThread_ = std::thread(&LtcGenerator::audioThreadFunc, this);
  }
}

void LtcGenerator::stop() {
  running_.store(false);
  audioEnabled_.store(false);
  if (audioThread_.joinable()) audioThread_.join();
}

void LtcGenerator::tick(double dtSec) {
  if (!running_.load()) return;
  totalSec_ += dtSec;
  if (totalSec_ >= 86400.0) totalSec_ -= 86400.0;
}

std::string LtcGenerator::formatTimecode() const {
  int totalInt = static_cast<int>(totalSec_) % 86400;
  int h = totalInt / 3600;
  int m = (totalInt % 3600) / 60;
  int s = totalInt % 60;
  int f = static_cast<int>((totalSec_ - std::floor(totalSec_)) * fps_) % fps_;
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d:%02d", h, m, s, f);
  return buf;
}

void LtcGenerator::audioThreadFunc() {
#ifdef _WIN32
  // Real SMPTE 80-bit Bi-Phase Mark LTC Audio Output via WinMM waveOut (48kHz 16-bit mono)
  constexpr int sampleRate = 48000;
  WAVEFORMATEX wf{};
  wf.wFormatTag = WAVE_FORMAT_PCM;
  wf.nChannels = 1;
  wf.nSamplesPerSec = sampleRate;
  wf.wBitsPerSample = 16;
  wf.nBlockAlign = 2;
  wf.nAvgBytesPerSec = sampleRate * 2;

  HWAVEOUT hOut = nullptr;
  if (waveOutOpen(&hOut, WAVE_MAPPER, &wf, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) {
    return;
  }

  const int samplesPerFrame = sampleRate / std::max(24, fps_);
  std::vector<int16_t> bufs[2];
  WAVEHDR hdrs[2]{};
  for (int i = 0; i < 2; ++i) {
    bufs[i].resize(samplesPerFrame, 0);
    hdrs[i].lpData = reinterpret_cast<LPSTR>(bufs[i].data());
    hdrs[i].dwBufferLength = static_cast<DWORD>(bufs[i].size() * sizeof(int16_t));
    waveOutPrepareHeader(hOut, &hdrs[i], sizeof(WAVEHDR));
  }

  int curBuf = 0;
  int polarity = 1;
  while (running_.load() && audioEnabled_.load()) {
    // Encode current frame into 80 SMPTE LTC bits (including 16-bit sync word 0xBFFC)
    int totalInt = static_cast<int>(totalSec_) % 86400;
    int h = totalInt / 3600;
    int m = (totalInt % 3600) / 60;
    int s = totalInt % 60;
    int f = static_cast<int>((totalSec_ - std::floor(totalSec_)) * fps_) % fps_;

    uint8_t bits[80]{};
    auto setBcd = [&](int startBit, int val, int nbits) {
      for (int b = 0; b < nbits; ++b) bits[startBit + b] = static_cast<uint8_t>((val >> b) & 1);
    };
    setBcd(0, f % 10, 4);  setBcd(8, f / 10, 2);
    setBcd(16, s % 10, 4); setBcd(24, s / 10, 3);
    setBcd(32, m % 10, 4); setBcd(40, m / 10, 3);
    setBcd(48, h % 10, 4); setBcd(56, h / 10, 2);
    // Standard LTC sync word: 0011 1111 1111 1101 (bits 64..79)
    const uint16_t sync = 0xBFFC;
    for (int b = 0; b < 16; ++b) bits[64 + b] = static_cast<uint8_t>((sync >> b) & 1);

    auto& pcm = bufs[curBuf];
    const double spb = static_cast<double>(samplesPerFrame) / 80.0;
    for (int bitIdx = 0; bitIdx < 80; ++bitIdx) {
      int s0 = static_cast<int>(bitIdx * spb);
      int sMid = static_cast<int>((bitIdx + 0.5) * spb);
      int s1 = std::min(samplesPerFrame, static_cast<int>((bitIdx + 1.0) * spb));
      polarity = -polarity; // Always transition at bit boundary
      for (int k = s0; k < sMid && k < samplesPerFrame; ++k) pcm[k] = static_cast<int16_t>(polarity * 14000);
      if (bits[bitIdx]) polarity = -polarity; // Mid-bit transition for '1'
      for (int k = sMid; k < s1 && k < samplesPerFrame; ++k) pcm[k] = static_cast<int16_t>(polarity * 14000);
    }

    while ((hdrs[curBuf].dwFlags & WHDR_INQUEUE) && running_.load()) {
      Sleep(4);
    }
    if (!running_.load()) break;
    waveOutWrite(hOut, &hdrs[curBuf], sizeof(WAVEHDR));
    curBuf ^= 1;
  }

  waveOutReset(hOut);
  for (int i = 0; i < 2; ++i) waveOutUnprepareHeader(hOut, &hdrs[i], sizeof(WAVEHDR));
  waveOutClose(hOut);
#endif
}

// ==================== WINDOWS CORE AUDIO WASAPI PEAK METER ====================
AudioPeakMeter::AudioPeakMeter() {
#ifdef _WIN32
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  comInit_ = SUCCEEDED(hr);
  IMMDeviceEnumerator* enumerator = nullptr;
  if (SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator), reinterpret_cast<void**>(&enumerator))) && enumerator) {
    IMMDevice* device = nullptr;
    if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device)) && device) {
      IAudioMeterInformation* meter = nullptr;
      if (SUCCEEDED(device->Activate(__uuidof(IAudioMeterInformation), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&meter))) && meter) {
        meter_ = meter;
      }
      device->Release();
    }
    enumerator->Release();
  }
#endif
}

AudioPeakMeter::~AudioPeakMeter() {
#ifdef _WIN32
  if (meter_) {
    static_cast<IAudioMeterInformation*>(meter_)->Release();
    meter_ = nullptr;
  }
  if (comInit_) CoUninitialize();
#endif
}

bool AudioPeakMeter::readDb(float& outDbL, float& outDbR) {
  outDbL = -60.0f;
  outDbR = -60.0f;
#ifdef _WIN32
  if (!meter_) return false;
  auto* m = static_cast<IAudioMeterInformation*>(meter_);
  UINT chCount = 0;
  float peaks[2] = { 0.0f, 0.0f };
  if (SUCCEEDED(m->GetMeteringChannelCount(&chCount)) && chCount >= 2) {
    if (FAILED(m->GetChannelsPeakValues(2, peaks))) return false;
  } else {
    float p = 0.0f;
    if (FAILED(m->GetPeakValue(&p))) return false;
    peaks[0] = peaks[1] = p;
  }
  if (peaks[0] < 0.0005f && peaks[1] < 0.0005f) return false;
  outDbL = std::max(-60.0f, 20.0f * std::log10(std::max(0.0001f, peaks[0])));
  outDbR = std::max(-60.0f, 20.0f * std::log10(std::max(0.0001f, peaks[1])));
  return true;
#else
  return false;
#endif
}

} // namespace svp
