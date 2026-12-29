# dsh-local-voice

DeepSeek Harness（DSH）的本地多语言语音输入插件。

GitHub: <https://github.com/NULL142857/dsh-local-voice>

- 本地 **Whisper large-v3 Q5**（whisper.cpp v1.9.2），多国语言自动检测，音频不离开本机
- 可在设置中选择已导入的其他 whisper.cpp 模型，模型名称由实际选择的文件自动得出
- 常驻 `whisper-server` 保持模型热加载；首次识别后无请求 10 分钟会自动退出并释放显存，下次识别自动重启
- 设置保持精简：
  1. **收音设备**：选择电脑上的麦克风；设备失效时回退到系统默认
  2. **快捷键**：可录制；支持 `F1–F12` 或 `Ctrl / Alt / Shift` 组合
  3. **触发方式**：按住说话（松开结束） / 按一下开始，再按一下结束
  4. **说完之后**：放进发送框（不发送） / 直接发送
  5. **识别模型**：从简约列表中选择本地模型，可导入自己的 Whisper 模型，也可删除已导入的模型
- 输入框右侧有麦克风按钮，设置页有“语音输入”分区
- 界面支持 **简体中文 / English / 日本語 / Español / Français / Deutsch / Русский / Português**，完整覆盖 DSH 官方内置的 8 种界面语言，自动跟随 DSH 自身的语言选择（默认按系统/浏览器语言）；插件内没有单独的语言设置，切换后由 DSH 的 locale 服务立即刷新界面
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

## 模型选择与导入

位置：**设置 → 语音输入 → 本地识别**。

- 模型列表显示 `%DSH_HOME%\voice-local\models\` 中的候选文件，默认模型排在最前。插件会用内置 whisper.cpp 运行时验证每个候选模型，只有兼容的 Whisper 模型才可选择。
- 点击 **导入模型…** 选择本机模型文件。插件会把文件流式复制到 `voice-local\models\`，不会引用原文件路径，也不会自动上网下载模型；导入过程显示进度，单个文件上限 16 GB。
- 导入不是“只看扩展名”：对于 GGUF 会先检查 `general.architecture` 必须是 `whisper`；随后用当前 whisper.cpp 的 `whisper-cli` 实际加载模型并处理 0.5 秒静音 WAV（优先当前加速运行时，必要时再试 CPU）。校验失败会立即删除刚导入的临时副本并给出原因，不会加入可选列表。
- **已存在的文件**也会被检测：例如 Qwen3-ASR 的 `qwen3vl`、混元翻译模型的 `hunyuan-dense` 会被标记为“不兼容：不是 whisper.cpp 可用的 Whisper 模型（架构：…）”，不会出现在可选列表中；每个不兼容项旁有 **删除** 按钮。若已保存的当前模型不兼容，状态行会变红说明原因并禁止用于识别。
- **删除模型**：工具栏的 **删除当前模型** 可删除当前选中的非默认导入模型；不兼容项可直接点旁边的 **删除**。删除前会弹出确认，文件会从本机 `voice-local\models\` 永久移除。内置默认模型受保护不可删除；若删除的是当前选中模型，会自动切回默认模型。正在识别时不允许删除。
- 导入成功后会自动选中该模型并写入 `settings.json` 的 `model` 字段。也可以随时从下拉列表切换；选择会立即保存，**下次识别时生效，并在 DSH 完全重启后保持**。
- 状态行的名称来自实际生效的模型文件名（去掉扩展名和开头的 `ggml-`，例如 `ggml-large-v3-turbo-q5_0.bin` 显示为 `large-v3-turbo-q5_0`），不再写死 `large-v3 Q5`。
- 如果之前选择的模型文件被删除或改名，状态行会提示并回退到默认模型；重新选择其他模型即可恢复。
- 同名模型不会覆盖，需先重命名待导入文件。当前内置 whisper.cpp v1.9.2 实际可加载的是其 GGML `.bin` Whisper 模型（如官方 `ggml-*.bin`）；通用 `.gguf` 文件即使也是语音模型，只要不是该运行时支持的 Whisper 架构就会被拒绝。
- 设置 `DSH_VOICE_LOCAL_MODEL` 时，该显式路径优先，界面列表会显示只读提示；移除该环境变量并重启后即可在界面切换。
- 选择新模型后的下一次识别会自动停掉旧的 `whisper-server`、加载新模型，无需为了切换再次下载运行时。

## 设置说明

| 设置 | 取值 | 说明 |
|---|---|---|
| 收音设备 | 系统默认 / 设备列表 | 通过 `deviceId` 精确采集；保存时同时记录设备名，端口或 origin 变化后可尝试按名称重新匹配 |
| 快捷键 | F1–F12 或带修饰键的组合 | 在 DSH 页面内有效（不是操作系统全局热键） |
| 触发方式 | 按住 / 点按切换 | 输入框按钮也遵循同一方式 |
| 说完之后 | 放进发送框 / 直接发送 | 直接发送前请留意同音字和专有名词 |
| 识别模型 | 模型列表 / 导入模型 / 删除当前模型 | 选择保存于 `settings.json`；导入文件保存在 `voice-local\models\`；启动校验失败的文件会单独标记并可删除；重启后继续使用所选模型 |

## 准确度说明

- 默认模型是 Whisper **large-v3 Q5_0**，不是 tiny/base/small；在本地可选模型中兼顾多语言准确率。导入 turbo / medium / small 等模型后可按速度与准确率自行取舍。
- 解码使用 beam size 5 / best-of 5，并启用 non-speech token 抑制。
- 录音先在浏览器端去静音、归一化到 16 kHz 单声道 PCM16，再交给 whisper.cpp。
- 语言自动检测（`-l auto`），不要求用户每次切换语言；短句语言检测偶尔会误判，这是自动识别的固有限制。

## 隐私

- 音频只发送给 DSH 本机 host 的 `/voice-local/transcribe`；随后写入临时文件交给本地 `whisper-cli.exe`，完成即删除。
- 本插件不包含任何云端语音识别、遥测或上传逻辑。
- 设置保存在 `%DSH_HOME%\voice-local\settings.json`（含收音设备、快捷键、触发方式、发送方式与所选模型文件名；不含音频、密钥）。导入的模型保存在 `%DSH_HOME%\voice-local\models\`。
- 识别后的文本才会由你选择的“填入草稿 / 直接发送”进入 DSH 会话；进入会话后的内容按 DSH 自己的会话/模型规则处理。

## 已知边界

- 快捷键是页面内热键，DSH 窗口不在前台时不能触发；全局热键需要额外的系统级键盘钩子，当前未实现。
- 默认模型为量化版；如需更高准确率或更快速度，可在界面选择或导入其他尺寸/量化的模型。
- 模型校验使用内置 `whisper-cli` 实际加载并推理 0.5 秒静音，首次验证一个有效的大模型通常需要数秒（CUDA）或更久（CPU）；验证结果在本次 DSH 进程内按文件路径/大小/修改时间缓存。校验通过代表当前运行时能加载并识别，不保证转写准确率或语言能力。导入上限为 16 GB，且不会覆盖同名文件。
- 首次下载体积较大；已准备后完全离线。
- 仅支持 Windows x64 运行时下载（whisper.cpp 的其他平台运行时可通过 `DSH_VOICE_LOCAL_RUNTIME_DIR` 手动指定）。

## 环境变量（可选，高级用法）

日常使用请直接在 **设置 → 语音输入 → 本地识别** 中选择或导入模型；以下变量只用于高级覆盖：

- `DSH_VOICE_LOCAL_MODEL`：直接指定任意位置的 whisper.cpp 兼容模型文件（不必位于 `voice-local\models\`），优先于界面选择；设置后界面模型选择会被锁定并显示只读提示，移除该变量并重启 DSH 即可恢复界面切换。适合固定配置、脚本启动或模型文件放在其他磁盘的场景。
- `DSH_VOICE_LOCAL_RUNTIME_DIR`：包含 `whisper-cli(.exe)` 的目录（跳过自动下载；自定义编译或非 Windows 平台可用）
- `DSH_HOME`：DSH 数据根目录（默认 `~/.dsh`）

## 本地开发与测试

```powershell
npm test
```

测试使用 Node 内置测试运行器，覆盖 8 种官方界面语言词典的键集、非空值、占位符一致性，以及模型选择持久化、重启后名称解析、缺失回退、环境变量覆盖、GGUF 架构识别、非 Whisper 模型拒绝、流式导入校验、删除与默认模型保护，还有 Host HTTP 路由。

## License

MIT。`host-utils.js` 的信任围栏与 JSON 读取逻辑改编自 dsh-voice-scribe（MIT, PensiveFei）。
