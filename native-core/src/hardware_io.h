#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <queue>
#include <string>
#include <thread>
#include <vector>

namespace svp {

// 1. Real Windows WinMM MIDI Input
class MidiInput {
public:
  MidiInput() = default;
  ~MidiInput() { close(); }

  std::vector<std::string> enumerateDevices() const;
  bool open(int deviceIndex);
  void close();
  bool isOpen() const { return open_; }
  int openDeviceIndex() const { return devIndex_; }

  // Thread-safe pop of received Note On (0..127)
  bool popNote(int& outNote);
  int lastNote() const { return lastNote_.load(); }

  void pushNoteFromCallback(int note);

private:
  void* handle_ = nullptr;
  bool open_ = false;
  int devIndex_ = -1;
  std::mutex mtx_;
  std::queue<int> notes_;
  std::atomic<int> lastNote_{ -1 };
};

// 2. Real UDP Master / Backup Sync (Winsock2)
enum class BackupRole : int {
  Off = 0,
  Master = 1,
  Backup = 2,
};

struct SyncCommand {
  std::string action; // "go", "play", "pause", "stop", "hold", "blackout"
  int cueIndex = 0;
  int pageIndex = 0;
  int flag = 0;
};

class BackupSync {
public:
  BackupSync();
  ~BackupSync();

  bool configure(BackupRole role, const std::string& targetIp, int port);
  void shutdown();

  BackupRole role() const { return role_; }
  const std::string& targetIp() const { return targetIp_; }
  int port() const { return port_; }
  bool isReady() const { return sock_ != ~uintptr_t(0); }
  int sentCount() const { return sentCount_; }
  int recvCount() const { return recvCount_; }

  void sendCommand(const SyncCommand& cmd);
  bool pollCommand(SyncCommand& outCmd);

private:
  BackupRole role_ = BackupRole::Off;
  std::string targetIp_ = "192.168.10.22";
  int port_ = 9420;
  uintptr_t sock_ = ~uintptr_t(0);
  int sentCount_ = 0;
  int recvCount_ = 0;
};

// 3. Real SMPTE LTC Timecode Clock & Bi-Phase Mark Audio Generator (WinMM waveOut)
class LtcGenerator {
public:
  LtcGenerator() = default;
  ~LtcGenerator() { stop(); }

  void start(int fps, int startHour, int startMin, int startSec, bool audioOut);
  void stop();
  bool isRunning() const { return running_.load(); }
  bool isAudioEnabled() const { return audioEnabled_.load(); }
  int fps() const { return fps_; }

  void tick(double dtSec);
  std::string formatTimecode() const;
  double totalSeconds() const { return totalSec_; }

private:
  void audioThreadFunc();

  std::atomic<bool> running_{ false };
  std::atomic<bool> audioEnabled_{ false };
  int fps_ = 25;
  double totalSec_ = 3600.0; // default 01:00:00:00
  std::thread audioThread_;
};

// 4. Real Windows Core Audio WASAPI Stereo Peak Meter (IAudioMeterInformation)
class AudioPeakMeter {
public:
  AudioPeakMeter();
  ~AudioPeakMeter();

  // Returns real stereo peak in dBFS (-60..0) and whether signal > -59dB
  bool readDb(float& outDbL, float& outDbR);

private:
  void* meter_ = nullptr; // IAudioMeterInformation*
  bool comInit_ = false;
};

} // namespace svp
