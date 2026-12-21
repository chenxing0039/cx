# Stage Visual Player (SVP 3.0 Beta)

专业现场舞美/活动级多图层播控软件（Electron + React/TypeScript + 原生 C++ N-API 媒体引擎）。

## 特性概览
- **原生 C++ 媒体引擎 (`native/`)**：QuickTime/MP4 容器与 HAP / HAP Q / HAP Alpha / DXV3 / H.264 / HEVC 编码识别与硬件解码/GPU 压缩纹理路由。
- **多屏物理输出**：Windows 支持最高 4 路 4K 独立全屏输出，macOS 独立版支持 2 路 4K 输出；无论舞台预览屏尺寸如何，显卡输出画面自动铺满对应现场 LED 屏幕。
- **专业现场控台**：启动页、可拖动焦点倒计时栏、媒体库（文件夹管理/拖拽排序/Delete 撤销）、屏幕与 Layer 双模式舞台预览、Run Show 矩阵、CueList Pro、播放状态同步/独立彩排快进、实时 Web Audio LTC 发生器、Web MIDI 映射、Windows 局域网 UDP 主备联机、`.svp` 工程与每 5 分钟自动保存。
- **设计档案**：详见 [docs/SVP_3.0_Design_Spec.md](docs/SVP_3.0_Design_Spec.md)。

## 本地开发与打包

```bash
npm install
npm run build        # 编译 C++ 原生引擎 + 前端 + Electron 主进程
npm run dist:win     # 打包 Windows x64 安装包 (.exe) 与绿色便携版
npm run dist:mac     # 打包 macOS Universal (Intel + Apple Silicon) 通用安装包 (.dmg)
```

推送至 GitHub `main` 分支后，`.github/workflows/build-beta.yml` 会自动在 Windows 与 macOS 云端构建机上编译并产出可下载的 **Windows `.exe`** 与 **macOS Universal `.dmg`** 测试版安装包。