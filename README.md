# dsh-local-voice

DeepSeek Harness（DSH）的本地多语言语音输入插件。

GitHub: <https://github.com/NULL142857/dsh-local-voice>

- 本地 **Whisper large-v3 Q5**（whisper.cpp v1.9.2），多国语言自动检测，音频不离开本机
- 常驻 `whisper-server` 保持模型热加载；首次识别后无请求 10 分钟会自动退出并释放显存，下次识别自动重启
- 恰好四个设置：
  1. **收音设备**：选择电脑上的麦克风；设备失效时回退到系统默认
  2. **快捷键**：可录制；支持 `F1–F12` 或 `Ctrl / Alt / Shift` 组合
  3. **触发方式**：按住说话（松开结束） / 按一下开始，再按一下结束
  4. **说完之后**：放进发送框（不发送） / 直接发送
- 输入框右侧有麦克风按钮，设置页有“语音输入”分区
- 界面支持 **简体中文 / English**，跟随 DSH 自身的语言选择（默认按系统/浏览器语言）；插件内没有单独的语言设置
- 使用本机 GPU（NVIDIA CUDA）加速（如果可用），否则自动回退 CPU
- 支持 Windows 桌面版（DSH 0.2.0-rc.2 实测目标）

## 安装

从 GitHub 安装到 DSH 的 profile（桌面版为 `desktop`）：

```powershell
dsh plugin --profile desktop add github:NULL142857/dsh-local-voice
```

也可以在 DSH 的插件管理页的安装框中填入 `github:NULL142857/dsh-local-voice`。

或者在 DSH 的 profile（桌面版为 `desktop`）中安装本目录：

```powershell
dsh plugin --profile desktop add "C:\path\to\dsh-local-voice"
```

或者把本包加入该 profile 的 `package.json`：

```json
{
  "dependencies": { "dsh-local-voice": "file:C:/path/to/dsh-local-voice" },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-local-voice"]
    }
  }
}
```

安装后重启 DSH。

## 首次准备

打开 **设置 → 语音输入**（或在 插件 → dsh-local-voice 详情页），点击 **下载并准备**：

- whisper.cpp v1.9.2 运行时（Windows x64）
- Whisper large-v3 Q5 模型（约 1.0 GB）
- CUDA 运行时（检测到 NVIDIA GPU 时下载，约 640 MB）；CPU BLAS 运行时（约 20 MB）作为回退

资源保存在 `%DSH_HOME%\voice-local\`（默认 `C:\Users\<you>\.dsh\voice-local\`）。下载完成后即可离线使用。

也可以手动准备：把 `whisper-cli.exe` 放在 `voice-local\runtime\cuda` 或 `voice-local\runtime\cpu`，把 `ggml-large-v3-q5_0.bin` 放在 `voice-local\models\`。

## 使用

1. 在 **设置 → 语音输入** 中选择收音设备、快捷键、触发方式和完成后动作。
2. 在会话输入框获得焦点时按下快捷键：
   - 按住说话：按下开始，松开结束
   - 按一下切换：按一下开始，再按一下结束
3. 松开 / 第二次按下后，文字会写入草稿；设置为“直接发送”时自动提交。
4. `Esc` 可以取消当前录音或识别；也可以点击浮层里的“取消”。

## 设置说明

| 设置 | 取值 | 说明 |
|---|---|---|
| 收音设备 | 系统默认 / 设备列表 | 通过 `deviceId` 精确采集；保存时同时记录设备名，端口或 origin 变化后可尝试按名称重新匹配 |
| 快捷键 | F1–F12 或带修饰键的组合 | 在 DSH 页面内有效（不是操作系统全局热键） |
| 触发方式 | 按住 / 点按切换 | 输入框按钮也遵循同一方式 |
| 说完之后 | 放进发送框 / 直接发送 | 直接发送前请留意同音字和专有名词 |

## 准确度说明

- 默认模型是 Whisper **large-v3 Q5_0**，不是 tiny/base/small；在本地可选模型中兼顾多语言准确率。
- 解码使用 beam size 5 / best-of 5，并启用 non-speech token 抑制。
- 录音先在浏览器端去静音、归一化到 16 kHz 单声道 PCM16，再交给 whisper.cpp。
- 语言自动检测（`-l auto`），不要求用户每次切换语言；短句语言检测偶尔会误判，这是自动识别的固有限制。

## 隐私

- 音频只发送给 DSH 本机 host 的 `/voice-local/transcribe`；随后写入临时文件交给本地 `whisper-cli.exe`，完成即删除。
- 本插件不包含任何云端语音识别、遥测或上传逻辑。
- 设置保存在 `%DSH_HOME%\voice-local\settings.json`（不含音频、密钥）。
- 识别后的文本才会由你选择的“填入草稿 / 直接发送”进入 DSH 会话；进入会话后的内容按 DSH 自己的会话/模型规则处理。

## 已知边界

- 快捷键是页面内热键，DSH 窗口不在前台时不能触发；全局热键需要额外的系统级键盘钩子，当前未实现。
- 模型为量化版；如需更高准确率可替换 `models` 下的模型并设置环境变量 `DSH_VOICE_LOCAL_MODEL`。
- 首次下载体积较大；已准备后完全离线。
- 仅支持 Windows x64 运行时下载（whisper.cpp 的其他平台运行时可通过 `DSH_VOICE_LOCAL_RUNTIME_DIR` 手动指定）。

## 环境变量（可选）

- `DSH_VOICE_LOCAL_MODEL`：自定义 ggml 模型文件路径
- `DSH_VOICE_LOCAL_RUNTIME_DIR`：包含 `whisper-cli(.exe)` 的目录（跳过自动下载）
- `DSH_HOME`：DSH 数据根目录（默认 `~/.dsh`）

## License

MIT。`host-utils.js` 的信任围栏与 JSON 读取逻辑改编自 dsh-voice-scribe（MIT, PensiveFei）。
