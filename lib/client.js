// SPDX-License-Identifier: MIT
// dsh-local-voice — browser half.
//
// A compact, purpose-built DSH client plugin:
//   * microphone device picker
//   * recordable global (in-page) hotkey
//   * hold-to-talk / tap-to-toggle
//   * insert into the composer or send automatically
//
// Audio is captured in the browser, decoded/resampled locally to 16 kHz mono
// PCM16 WAV, and posted to the host's /voice-local/transcribe route. Host-side
// whisper.cpp does the actual recognition; nothing leaves this machine.

window.__ModuleLoader__.load({
	id: "dsh-local-voice",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		var React = require("react");
		var ReactDOM = null;
		try {
			ReactDOM = require("react-dom");
		} catch (error) {
			ReactDOM = null;
		}
		var h = React.createElement;
		var useLayoutEffect = React.useLayoutEffect || React.useEffect;

		// ══════════════════════════════════════════════════════════════════════
		// Module-level state
		// ══════════════════════════════════════════════════════════════════════

		var API = "/voice-local";
		var LS_KEY = "dsh-local-voice:settings";
		var DEFAULT_HOTKEY = { code: "F9", ctrl: false, alt: false, shift: false, meta: false, label: "F9" };
		var DEFAULT_MODEL = "ggml-large-v3-q5_0.bin";
		var DEFAULT_SETTINGS = {
			deviceId: "",
			deviceLabel: "",
			hotkey: DEFAULT_HOTKEY,
			mode: "hold",
			delivery: "insert",
			model: DEFAULT_MODEL
		};

		// Locale namespace + dictionaries. The Chinese dictionary uses the
		// source strings as keys; English is supplied alongside. DSH's locale
		// service picks the active locale (system/browser default or the
		// General → Language setting) and re-renders slots registered with a
		// `locale` namespace, so this plugin follows DSH without its own
		// language selector.
		var NS = "dsh-local-voice";
		var LOCALE_EN = {
			"语音输入": "Voice Input",
			"未设置": "Not set",
			"主机不可用": "Host unavailable",
			"语音输入主机不可用": "Voice input host unavailable",
			"语音输入主机不可用：{error}": "Voice input host unavailable: {error}",
			"设置保存失败：{error}": "Failed to save settings: {error}",
			"准备失败": "Preparation failed",
			"准备失败：{error}": "Preparation failed: {error}",
			"麦克风 {n}": "Microphone {n}",
			"当前环境不支持麦克风": "Microphone is not supported in this environment",
			"麦克风授权失败": "Microphone access was not granted",
			"当前没有可用的会话输入框，请先打开一个会话": "No active conversation composer. Open a conversation first.",
			"当前没有可用的会话输入框": "No active conversation composer",
			"正在打开麦克风…": "Opening microphone…",
			"无法打开麦克风：{error}": "Could not open microphone: {error}",
			"请检查权限与设备": "Check permissions and the selected device",
			"无法开始录音：{error}": "Could not start recording: {error}",
			"浏览器不支持录音": "This browser does not support recording",
			"已回退到系统默认麦克风": "Fell back to the system default microphone",
			"已取消": "Cancelled",
			"没有录到音频": "No audio was recorded",
			"正在本地识别…": "Transcribing locally…",
			"没有检测到有效语音": "No speech detected",
			"没有识别到语音": "No speech was recognized",
			"识别失败": "Recognition failed",
			"输入框已关闭，识别结果未写入": "The composer was closed; the transcript was not inserted",
			"识别结果无法写入输入框": "Could not insert the transcript into the composer",
			"自动发送失败：{error}": "Auto-send failed: {error}",
			"未知错误": "Unknown error",
			"语音已发送": "Voice message sent",
			"已填入输入框": "Inserted into the composer",
			"请按下新的快捷键；Esc 取消": "Press the new shortcut; Esc to cancel",
			"继续按住修饰键，再按一个非修饰键（或直接按 F1–F12）": "Keep holding the modifier and press a non-modifier key (or press F1–F12 directly)",
			"请使用 F1–F12，或 Ctrl / Alt / Shift 配合其他键；单独字母键会干扰打字": "Use F1–F12 or a Ctrl / Alt / Shift combination; a bare letter key would interfere with typing",
			"系统默认（由浏览器决定）": "System default (chosen by browser)",
			"{label}（当前不可用）": "{label} (unavailable)",
			"已保存的设备": "Saved device",
			"已获得麦克风权限，设备列表已刷新": "Microphone access granted; device list refreshed",
			"正在检查本地识别组件…": "Checking local recognition components…",
			"本地运行时": "Local runtime",
			"Whisper {model}（本地）已就绪 · 加速：{runtime} · 自动检测语言": "Whisper {model} (local) is ready · Acceleration: {runtime} · Automatic language detection",
			"首次使用需要准备 whisper.cpp 运行时与默认 Whisper large-v3 Q5 模型（合计约 1.7 GB）；已导入的模型不会重复下载。": "First use sets up the whisper.cpp runtimes and the default Whisper large-v3 Q5 model (about 1.7 GB total). Models you imported are not downloaded again.",
			"识别模型已就绪；首次使用还需要准备 whisper.cpp 运行时。下载只进行一次，全部在本机运行。": "The recognition model is ready; first use still needs the whisper.cpp runtime. The download happens once and everything runs locally.",
			"正在准备": "Preparing",
			"下载并准备": "Download & prepare",
			"之前选择的麦克风当前不可用（设备 id 可能已过期），录音时会回退到系统默认麦克风。": "The previously selected microphone is unavailable (its device id may have expired). Recording will fall back to the system default.",
			"正在请求权限…": "Requesting permission…",
			"授权 / 刷新设备列表": "Grant access / Refresh devices",
			"未授权时浏览器不会显示真实设备名": "The browser hides real device names until microphone access is granted",
			"收音设备": "Microphone",
			"选择使用电脑上的哪一路麦克风。选中后以 deviceId 精确请求；选中设备失效时回退到系统默认。": "Choose which microphone on this computer to use. The selected device is requested by exact deviceId; if it becomes unavailable, recording falls back to the system default.",
			"快捷键": "Shortcut",
			"点击录制后按下新的组合键。支持 F1–F12，或 Ctrl / Alt / Shift 配合其他键。快捷键在 DSH 页面内有效。": "Click Record, then press the new key combination. F1–F12 or Ctrl / Alt / Shift plus another key is supported. The shortcut is active inside the DSH page.",
			"当前快捷键": "Current shortcut",
			"录制": "Record",
			"按下新快捷键…（Esc 取消）": "Press new shortcut… (Esc to cancel)",
			"触发方式": "Trigger mode",
			"按住说话：按下快捷键开始录音，松开结束。点按切换：按一下开始，再按一下结束。": "Hold to talk: press and hold to record, release to stop. Tap to toggle: press once to start, press again to stop.",
			"按住说话（松开结束）": "Hold to talk (release to stop)",
			"按一下开始，再按一下结束": "Tap to start, tap again to stop",
			"说完之后": "After transcription",
			"识别完成后，把文字放进输入框，或直接发送。直接发送前请留意中文同音字与专有名词。": "After recognition, insert the text into the composer or send it immediately. Watch for homophones and proper nouns before sending.",
			"放进发送框（不发送）": "Insert into composer (do not send)",
			"直接发送": "Send immediately",
			"本地识别": "Local recognition",
			"本地 Whisper · 支持多国语言自动检测 · 音频只在本机处理，不上传云端。": "Local Whisper · automatic multilingual detection · audio is processed only on this machine and is never uploaded.",
			"识别模型": "Recognition model",
			"导入模型…": "Import model…",
			"删除当前模型": "Delete current model",
			"删除": "Delete",
			"确定删除模型 {name} 吗？这会从本机模型目录永久删除该文件。": "Delete model {name}? This permanently removes the file from the local models folder.",
			"已删除 {name}，已切换到默认模型": "Deleted {name}; switched to the default model",
			"已删除 {name}": "Deleted {name}",
			"删除失败：{error}": "Delete failed: {error}",
			"默认模型不能删除": "The default model cannot be deleted",
			"模型不存在或已被删除": "The model does not exist or was already deleted",
			"删除模型失败": "Failed to delete the model",
			"正在识别语音，请稍后再删除模型": "Transcription is in progress; try again shortly",
			"运行时尚未就绪，请先准备本地识别运行时": "The local recognition runtime is not ready yet",
			"正在导入…": "Importing…",
			"正在导入 {name} · {percent}%": "Importing {name} · {percent}%",
			"模型导入进度": "Model import progress",
			"重试": "Retry",
			"正在读取并验证本地模型…": "Loading and validating local models…",
			"正在验证本地模型…": "Validating local model…",
			"正在验证…": "Validating…",
			"正在验证 {name}…": "Validating {name}…",
			"没有可用的识别模型": "No recognition model available",
			"默认模型（尚未下载）": "Default model (not downloaded yet)",
			"{name}（文件不存在）": "{name} (file missing)",
			"{name}（由环境变量指定）": "{name} (set by environment variable)",
			"{name}（不兼容）": "{name} (incompatible)",
			"{name}（未验证）": "{name} (unverified)",
			"不兼容：{name} — {reason}": "Incompatible: {name} — {reason}",
			"不是 whisper.cpp 可用的 Whisper 模型（架构：{architecture}）": "Not a Whisper model usable by whisper.cpp (architecture: {architecture})",
			"无法被当前 whisper.cpp 运行时加载": "Cannot be loaded by the current whisper.cpp runtime",
			"本地运行时尚未准备，无法验证": "The local runtime is not ready, so the model cannot be verified",
			"不是有效的 whisper.cpp Whisper 模型": "Not a valid whisper.cpp Whisper model",
			"所选模型 {name} 无法用于语音输入：{reason}": "The selected model {name} cannot be used for speech input: {reason}",
			"请从上方列表选择兼容的模型，或导入 Whisper 模型。": "Choose a compatible model from the list above, or import a Whisper model.",
			"模型列表读取失败：{error}": "Failed to load model list: {error}",
			"读取模型目录失败": "Failed to read the model directory",
			"已导入并选择：{name}": "Imported and selected: {name}",
			"已导入 {name}，但设为当前模型失败：{error}": "Imported {name}, but failed to select it: {error}",
			"已选择：{name}": "Selected: {name}",
			"当前模型：{name}": "Current model: {name}",
			"仅支持 whisper.cpp 的 .bin 或 .gguf 模型文件": "Only whisper.cpp .bin or .gguf model files are supported",
			"模型文件过小，不是有效的 whisper.cpp 模型": "The model file is too small to be a valid whisper.cpp model",
			"模型文件过大（上限 16 GB）": "Model file is too large (16 GB limit)",
			"模型文件名无效": "Invalid model file name",
			"已有同名模型，请重命名文件后再导入": "A model with that name already exists; rename the file and try again",
			"模型文件无效，或不是 whisper.cpp 可用的 Whisper 语音模型": "The model file is invalid or not a Whisper model usable by whisper.cpp",
			"所选模型不是可用的 Whisper 语音模型": "The selected model is not a usable Whisper speech model",
			"模型导入失败": "Model import failed",
			"导入失败：{error}": "Import failed: {error}",
			"已保存的模型 {name} 不可用，已回退到默认模型。": "The saved model {name} is unavailable; using the default model instead.",
			"当前模型由环境变量 DSH_VOICE_LOCAL_MODEL 指定；移除该变量并重启后可在此切换。": "The model is set by DSH_VOICE_LOCAL_MODEL. Remove that variable and restart to switch here.",
			"正在听… {time}": "Listening… {time}",
			"首次使用请在系统或浏览器弹窗中允许访问": "Allow microphone access in the system or browser prompt on first use",
			"松开 {hotkey} 结束 · Esc 取消": "Release {hotkey} to stop · Esc to cancel",
			"再按一下 {hotkey} 结束 · Esc 取消": "Press {hotkey} again to stop · Esc to cancel",
			"Whisper 正在处理，请稍候": "Whisper is processing, please wait",
			"完成": "Done",
			"语音输入失败": "Voice input failed",
			"取消本次录音（Esc）": "Cancel this recording (Esc)",
			"取消": "Cancel",
			"关闭": "Close",
			"停止并转写（{hotkey}）": "Stop and transcribe ({hotkey})",
			"正在识别…": "Recognizing…",
			"语音输入：按住 {hotkey} 说话": "Voice input: hold {hotkey} to talk",
			"语音输入：点击 {hotkey} 说话": "Voice input: press {hotkey} to talk",
			"语音输入组件未就绪，请在 设置 → 语音输入 中点击“下载并准备”": "Voice input components are not ready. Open Settings → Voice Input and click “Download & prepare”.",
			"本地识别正忙，请稍后重试": "Local recognition is busy; try again shortly",
			"音频数据无效": "Invalid audio data",
			"本地识别失败": "Local recognition failed",
			"本地识别超时": "Local recognition timed out",
			"本地语音服务内部错误": "Internal error in the local voice service",
			"松开 {hotkey} 结束": "Release {hotkey} to stop",
			"再按一下 {hotkey} 结束": "Press {hotkey} again to stop"
		};
		var LOCALE_ZH = {};
		Object.keys(LOCALE_EN).forEach(function (key) { LOCALE_ZH[key] = key; });
		var L = function (key) { return key; };
		var localeService = null;
		function isChineseLocale() {
			try {
				var snap = localeService && typeof localeService.getLocale === "function" ? localeService.getLocale() : null;
				return !snap || String(snap.active || "zh").toLowerCase().startsWith("zh");
			} catch (error) {
				return true;
			}
		}

		function createStore(initial) {
			var value = initial;
			var listeners = new Set();
			return {
				get: function () { return value; },
				set: function (next) {
					if (Object.is(next, value)) return;
					value = next;
					listeners.forEach(function (listener) { try { listener(); } catch (error) { /* ignore */ } });
				},
				subscribe: function (listener) {
					listeners.add(listener);
					return function () { listeners.delete(listener); };
				}
			};
		}
		function useStore(store) {
			var pair = React.useReducer(function (n) { return n + 1; }, 0);
			var force = pair[1];
			React.useEffect(function () { return store.subscribe(force); }, [store]);
			return store.get();
		}

		function normalizeHotkey(raw) {
			var source = raw && typeof raw === "object" ? raw : {};
			var code = typeof source.code === "string" && /^[A-Za-z0-9]{1,32}$/.test(source.code) ? source.code : DEFAULT_HOTKEY.code;
			return {
				code: code,
				ctrl: source.ctrl === true,
				alt: source.alt === true,
				shift: source.shift === true,
				meta: source.meta === true,
				label: typeof source.label === "string" && source.label.trim() ? source.label.trim().slice(0, 64) : code
			};
		}
		function normalizeSettings(raw) {
			var source = raw && typeof raw === "object" ? raw : {};
			return {
				deviceId: typeof source.deviceId === "string" ? source.deviceId : "",
				deviceLabel: typeof source.deviceLabel === "string" ? source.deviceLabel : "",
				hotkey: normalizeHotkey(source.hotkey),
				mode: source.mode === "toggle" ? "toggle" : "hold",
				delivery: source.delivery === "send" ? "send" : "insert",
				model: typeof source.model === "string" && /^[^./\\][^/\\]{0,239}\.(?:bin|gguf)$/i.test(source.model.trim())
					? source.model.trim()
					: DEFAULT_MODEL
			};
		}
		function loadLocalSettings() {
			try {
				var raw = window.localStorage.getItem(LS_KEY);
				return normalizeSettings(raw ? JSON.parse(raw) : null);
			} catch (error) {
				return normalizeSettings(null);
			}
		}
		function persistLocal(settings) {
			try { window.localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (error) { /* ignore */ }
		}

		var settingsStore = createStore(loadLocalSettings());
		var devicesStore = createStore([]);
		var statusStore = createStore(null);
		var statusErrorStore = createStore("");
		var captureStore = createStore(false);
		var uiStore = createStore({ status: "idle", message: "", tone: "info", elapsedMs: 0, level: 0, detail: "" });
		var modelsStore = createStore({ loading: true, models: [], envOverride: false, fallbackFrom: null, error: "" });

		var hotkeyCaptureActive = false;
		var activeComposer = null;
		var recording = null;
		var recordingSeq = 0;
		var uiHideTimer = null;
		var statusPollTimer = null;

		// ══════════════════════════════════════════════════════════════════════
		// Tiny host API client
		// ══════════════════════════════════════════════════════════════════════

		async function api(method, path, body, options) {
			var request = {
				method: method,
				credentials: "same-origin",
				headers: {}
			};
			if (options && options.signal) request.signal = options.signal;
			if (body !== undefined) {
				request.headers["content-type"] = "application/json";
				request.body = JSON.stringify(body);
			}
			var response = await fetch(API + path, request);
			var data = null;
			try { data = await response.json(); } catch (error) { data = null; }
			if (!response.ok || (data && data.ok === false)) {
				var error = new Error((data && data.error && data.error.message) || ("HTTP " + response.status));
				error.code = data && data.error && data.error.code;
				error.status = response.status;
				throw error;
			}
			return data;
		}

		function localizedError(error) {
			var code = error && error.code;
			if (code === "not-ready" || code === "model-missing" || code === "runtime-missing") {
				return L("语音输入组件未就绪，请在 设置 → 语音输入 中点击“下载并准备”");
			}
			if (code === "busy") return L("本地识别正忙，请稍后重试");
			if (code === "bad-audio") return L("音频数据无效");
			if (code === "transcribe-timeout") return L("本地识别超时");
			if (code === "transcribe-failed") return L("本地识别失败");
			if (code === "internal") return L("本地语音服务内部错误");
			if (code === "invalid-model") return isChineseLocale() && error.message ? error.message : L("所选模型不是可用的 Whisper 语音模型");
			return error && error.message ? error.message : L("识别失败");
		}

		function localizedModelError(error) {
			var code = error && error.code;
			if (code === "bad-model-name") return L("模型文件名无效");
			if (code === "model-exists") return L("已有同名模型，请重命名文件后再导入");
			if (code === "model-too-small") return L("模型文件过小，不是有效的 whisper.cpp 模型");
			if (code === "model-too-large") return L("模型文件过大（上限 16 GB）");
			if (code === "invalid-model") {
				return isChineseLocale() && error.message ? error.message : L("模型文件无效，或不是 whisper.cpp 可用的 Whisper 语音模型");
			}
			if (code === "import-failed" || code === "import-aborted" || code === "network") return L("模型导入失败");
			if (code === "protected-model") return L("默认模型不能删除");
			if (code === "model-not-found") return L("模型不存在或已被删除");
			if (code === "delete-failed") return L("删除模型失败");
			if (code === "busy") return L("正在识别语音，请稍后再删除模型");
			if (code === "runtime-missing") return L("运行时尚未就绪，请先准备本地识别运行时");
			return error && error.message ? error.message : L("模型导入失败");
		}

		function saveSettingsLocal(patch) {
			var next = normalizeSettings(Object.assign({}, settingsStore.get(), patch));
			settingsStore.set(next);
			persistLocal(next);
			return next;
		}
		var settingsSaveChain = Promise.resolve();
		function queueSettingsSave() {
			// Serialize writes: a slow PUT for an older value must not overwrite a
			// newer choice on the host.
			var pending = settingsSaveChain.then(function () {
				return api("PUT", "/settings", { settings: settingsStore.get() });
			});
			settingsSaveChain = pending.catch(function (error) {
				statusErrorStore.set(L("设置保存失败：{error}", { error: error && error.message ? error.message : L("主机不可用") }));
			});
			return pending;
		}
		function saveSettings(patch) {
			var next = saveSettingsLocal(patch);
			queueSettingsSave().catch(function () { /* statusErrorStore carries the failure */ });
			return next;
		}
		async function saveSettingsNow(patch) {
			var previous = settingsStore.get();
			var next = saveSettingsLocal(patch);
			try {
				await queueSettingsSave();
				return next;
			} catch (error) {
				// Do not leave an unsaved model choice looking selected in the UI.
				if (settingsStore.get() === next) {
					settingsStore.set(previous);
					persistLocal(previous);
				}
				throw error;
			}
		}
		async function syncSettingsFromHost() {
			try {
				var data = await api("GET", "/settings");
				if (data && data.settings) {
					var next = normalizeSettings(data.settings);
					settingsStore.set(next);
					persistLocal(next);
				}
			} catch (error) { /* host may not be ready yet; localStorage remains */ }
		}
		async function refreshStatus() {
			try {
				var data = await api("GET", "/status");
				if (data && data.status) {
					statusStore.set(data.status);
					statusErrorStore.set("");
					return data.status;
				}
			} catch (error) {
				statusErrorStore.set(error && error.message ? error.message : L("语音输入主机不可用"));
			}
			return null;
		}
		async function refreshModels() {
			var previous = modelsStore.get();
			modelsStore.set(Object.assign({}, previous, { loading: true, error: "" }));
			try {
				var data = await api("GET", "/models");
				modelsStore.set({
					loading: false,
					models: Array.isArray(data.models) ? data.models : [],
					envOverride: data.envOverride === true,
					fallbackFrom: data.fallbackFrom || null,
					error: ""
				});
				// Runtime probing may have changed the active model's validation
				// state; refresh status so a green "ready" never outlives it.
				await refreshStatus();
				return data;
			} catch (error) {
				modelsStore.set({
					loading: false,
					// Keep the last good list visible when a refresh fails.
					models: previous.models || [],
					envOverride: previous.envOverride === true,
					fallbackFrom: previous.fallbackFrom || null,
					error: error && error.code === "model-list-failed"
						? L("读取模型目录失败")
						: (error && error.message ? error.message : L("语音输入主机不可用"))
				});
				return null;
			}
		}
		function uploadModelFile(file, onProgress) {
			return new Promise(function (resolve, reject) {
				var xhr = new XMLHttpRequest();
				xhr.open("POST", API + "/models/import?name=" + encodeURIComponent(file.name), true);
				xhr.setRequestHeader("Content-Type", "application/octet-stream");
				if (xhr.upload) {
					xhr.upload.onprogress = function (event) {
						onProgress(event.loaded, event.lengthComputable ? event.total : file.size);
					};
				}
				xhr.onload = function () {
					var data = null;
					try { data = JSON.parse(xhr.responseText); } catch (error) { data = null; }
					if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) {
						resolve(data);
						return;
					}
					var error = new Error((data && data.error && data.error.message) || ("HTTP " + xhr.status));
					error.code = data && data.error && data.error.code;
					error.status = xhr.status;
					reject(error);
				};
				xhr.onerror = function () {
					var error = new Error(L("模型导入失败"));
					error.code = "network";
					reject(error);
				};
				xhr.onabort = function () {
					var error = new Error(L("模型导入失败"));
					error.code = "import-aborted";
					reject(error);
				};
				try {
					xhr.send(file);
				} catch (error) {
					reject(error);
				}
			});
		}
		async function prepareRuntime() {
			try {
				await api("POST", "/prepare");
				await refreshStatus();
				startStatusPolling();
			} catch (error) {
				statusErrorStore.set(error && error.message ? error.message : L("准备失败"));
			}
		}
		function startStatusPolling() {
			if (statusPollTimer !== null) return;
			statusPollTimer = setInterval(async function () {
				var status = await refreshStatus();
				if (!status || !status.preparing) {
					clearInterval(statusPollTimer);
					statusPollTimer = null;
					// A freshly installed runtime unlocks model verification.
					await refreshModels();
				}
			}, 1000);
		}
		function stopStatusPolling() {
			if (statusPollTimer !== null) {
				clearInterval(statusPollTimer);
				statusPollTimer = null;
			}
		}

		// ══════════════════════════════════════════════════════════════════════
		// UI transient status
		// ══════════════════════════════════════════════════════════════════════

		function setUi(next) {
			if (uiHideTimer !== null) {
				clearTimeout(uiHideTimer);
				uiHideTimer = null;
			}
			uiStore.set(next);
		}
		function transientUi(message, tone, delayMs) {
			setUi({ status: "done", message: message, tone: tone || "ok", elapsedMs: 0, level: 0, detail: "" });
			uiHideTimer = setTimeout(function () {
				if (uiStore.get().status === "done" && uiStore.get().message === message) {
					uiHideTimer = null;
					uiStore.set({ status: "idle", message: "", tone: "info", elapsedMs: 0, level: 0, detail: "" });
				}
			}, delayMs || 1800);
		}
		function errorUi(message, detail) {
			uiStore.set({ status: "error", message: message, tone: "error", elapsedMs: 0, level: 0, detail: detail || "" });
		}
		function idleUi() {
			if (uiHideTimer !== null) {
				clearTimeout(uiHideTimer);
				uiHideTimer = null;
			}
			uiStore.set({ status: "idle", message: "", tone: "info", elapsedMs: 0, level: 0, detail: "" });
		}

		// ══════════════════════════════════════════════════════════════════════
		// Microphone devices
		// ══════════════════════════════════════════════════════════════════════

		async function refreshDevices() {
			try {
				if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
					devicesStore.set([]);
					return [];
				}
				var list = await navigator.mediaDevices.enumerateDevices();
				var inputs = [];
				var count = 0;
				for (var i = 0; i < list.length; i++) {
					if (list[i].kind !== "audioinput") continue;
					count++;
					inputs.push({
						id: list[i].deviceId,
						label: list[i].label || "",
						index: count,
						groupId: list[i].groupId || ""
					});
				}
				devicesStore.set(inputs);
				remapSavedDevice(inputs);
				return inputs;
			} catch (error) {
				devicesStore.set([]);
				return [];
			}
		}
		function remapSavedDevice(devices) {
			var settings = settingsStore.get();
			if (!settings.deviceId) return;
			for (var i = 0; i < devices.length; i++) {
				if (devices[i].id === settings.deviceId) return;
			}
			if (settings.deviceLabel) {
				for (var j = 0; j < devices.length; j++) {
					if (devices[j].label === settings.deviceLabel) {
						saveSettings({ deviceId: devices[j].id, deviceLabel: devices[j].label });
						return;
					}
				}
			}
		}
		async function requestMicrophonePermission() {
			try {
				if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
					throw new Error(L("当前环境不支持麦克风"));
				}
				var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
				stream.getTracks().forEach(function (track) { try { track.stop(); } catch (error) { /* ignore */ } });
				await refreshDevices();
				return { ok: true };
			} catch (error) {
				return { ok: false, message: error && error.message ? error.message : L("麦克风授权失败") };
			}
		}

		// ══════════════════════════════════════════════════════════════════════
		// Hotkey helpers
		// ══════════════════════════════════════════════════════════════════════

		function isModifierCode(code) {
			return code === "ControlLeft" || code === "ControlRight"
				|| code === "AltLeft" || code === "AltRight"
				|| code === "ShiftLeft" || code === "ShiftRight"
				|| code === "MetaLeft" || code === "MetaRight"
				|| code === "OSLeft" || code === "OSRight";
		}
		function isFunctionKey(code) {
			return /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code);
		}
		function matchesHotkey(event, hotkey) {
			return Boolean(hotkey && hotkey.code)
				&& event.code === hotkey.code
				&& event.ctrlKey === Boolean(hotkey.ctrl)
				&& event.altKey === Boolean(hotkey.alt)
				&& event.shiftKey === Boolean(hotkey.shift)
				&& event.metaKey === Boolean(hotkey.meta);
		}
		function releaseEndsHold(event, hotkey) {
			if (!hotkey) return false;
			if (event.code === hotkey.code) return true;
			if (hotkey.ctrl && (event.code === "ControlLeft" || event.code === "ControlRight")) return true;
			if (hotkey.alt && (event.code === "AltLeft" || event.code === "AltRight")) return true;
			if (hotkey.shift && (event.code === "ShiftLeft" || event.code === "ShiftRight")) return true;
			if (hotkey.meta && (event.code === "MetaLeft" || event.code === "MetaRight" || event.code === "OSLeft" || event.code === "OSRight")) return true;
			return false;
		}
		function formatHotkey(event) {
			var parts = [];
			if (event.ctrlKey) parts.push("Ctrl");
			if (event.altKey) parts.push("Alt");
			if (event.shiftKey) parts.push("Shift");
			if (event.metaKey) parts.push("Meta");
			var key = event.key;
			if (!key || key === "Unidentified") key = event.code;
			if (key === " ") key = "Space";
			else if (key.length === 1) key = key.toUpperCase();
			parts.push(key);
			return parts.join("+");
		}
		function describeHotkey(hotkey) {
			return (hotkey && (hotkey.label || hotkey.code)) || L("未设置");
		}
		function setHotkeyCapture(active) {
			hotkeyCaptureActive = active === true;
			captureStore.set(hotkeyCaptureActive);
		}

		// ══════════════════════════════════════════════════════════════════════
		// Audio: capture, decode, resample, trim, WAV encode
		// ══════════════════════════════════════════════════════════════════════

		function pickRecorderMime() {
			if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
			var candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
			for (var i = 0; i < candidates.length; i++) {
				try { if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i]; } catch (error) { /* ignore */ }
			}
			return "";
		}

		function mixDown(audioBuffer) {
			var channels = audioBuffer.numberOfChannels;
			if (channels <= 1) {
				return audioBuffer.getChannelData(0).slice();
			}
			var length = audioBuffer.length;
			var out = new Float32Array(length);
			for (var c = 0; c < channels; c++) {
				var data = audioBuffer.getChannelData(c);
				for (var i = 0; i < length; i++) out[i] += data[i] / channels;
			}
			return out;
		}

		async function resampleTo16k(samples, fromRate) {
			if (fromRate === 16000) return samples;
			var OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
			if (!OfflineCtx) {
				// Last-resort linear resample (should not be reached in Chromium).
				var ratio = fromRate / 16000;
				var length = Math.max(1, Math.floor(samples.length / ratio));
				var out = new Float32Array(length);
				for (var i = 0; i < length; i++) {
					var pos = i * ratio;
					var index = Math.floor(pos);
					var frac = pos - index;
					var a = samples[index] || 0;
					var b = samples[index + 1] || a;
					out[i] = a + (b - a) * frac;
				}
				return out;
			}
			var targetLength = Math.max(1, Math.ceil(samples.length * 16000 / fromRate));
			var ctx = new OfflineCtx(1, targetLength, 16000);
			var buffer = ctx.createBuffer(1, samples.length, fromRate);
			try {
				buffer.copyToChannel(samples, 0);
			} catch (error) {
				buffer.getChannelData(0).set(samples);
			}
			var source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(ctx.destination);
			source.start(0);
			var rendered = await ctx.startRendering();
			var data = rendered.getChannelData(0);
			return data.length === targetLength ? data : data.slice(0, targetLength);
		}

		function trimSilence(samples, sampleRate) {
			var frame = Math.max(1, Math.round(sampleRate * 0.02));
			var frameCount = Math.floor(samples.length / frame);
			if (frameCount < 1) return { samples: new Float32Array(0), peak: 0, durationMs: 0 };
			var rms = new Float32Array(frameCount);
			var peak = 0;
			for (var f = 0; f < frameCount; f++) {
				var sum = 0;
				var start = f * frame;
				for (var i = 0; i < frame; i++) {
					var value = samples[start + i] || 0;
					sum += value * value;
					var abs = Math.abs(value);
					if (abs > peak) peak = abs;
				}
				rms[f] = Math.sqrt(sum / frame);
			}
			if (peak < 0.004) {
				return { samples: new Float32Array(0), peak: peak, durationMs: 0 };
			}
			var threshold = Math.max(0.0025, peak * 0.035);
			var first = 0;
			while (first < frameCount && rms[first] <= threshold) first++;
			var last = frameCount - 1;
			while (last >= first && rms[last] <= threshold) last--;
			if (last < first) return { samples: new Float32Array(0), peak: peak, durationMs: 0 };
			var padFrames = Math.round(0.16 / 0.02);
			var from = Math.max(0, (first - padFrames)) * frame;
			var to = Math.min(samples.length, (last + 1 + padFrames) * frame);
			var slice = samples.slice(from, to);
			return { samples: slice, peak: peak, durationMs: slice.length * 1000 / sampleRate };
		}

		function encodeWav16(samples, sampleRate) {
			var length = samples.length;
			var buffer = new ArrayBuffer(44 + length * 2);
			var view = new DataView(buffer);
			writeAscii(view, 0, "RIFF");
			view.setUint32(4, 36 + length * 2, true);
			writeAscii(view, 8, "WAVE");
			writeAscii(view, 12, "fmt ");
			view.setUint32(16, 16, true);
			view.setUint16(20, 1, true);
			view.setUint16(22, 1, true);
			view.setUint32(24, sampleRate, true);
			view.setUint32(28, sampleRate * 2, true);
			view.setUint16(32, 2, true);
			view.setUint16(34, 16, true);
			writeAscii(view, 36, "data");
			view.setUint32(40, length * 2, true);
			var offset = 44;
			for (var i = 0; i < length; i++) {
				var sample = samples[i];
				if (sample > 1) sample = 1;
				else if (sample < -1) sample = -1;
				view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
				offset += 2;
			}
			return new Uint8Array(buffer);
		}
		function writeAscii(view, offset, text) {
			for (var i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
		}
		function bytesToBase64(bytes) {
			var binary = "";
			var step = 0x8000;
			for (var i = 0; i < bytes.length; i += step) {
				var slice = bytes.subarray(i, Math.min(bytes.length, i + step));
				binary += String.fromCharCode.apply(null, slice);
			}
			return window.btoa(binary);
		}

		async function blobToWav(blob) {
			if (!blob || blob.size === 0) return null;
			var raw = await blob.arrayBuffer();
			var AudioCtx = window.AudioContext || window.webkitAudioContext;
			var ctx = new AudioCtx();
			var decoded;
			try {
				decoded = await ctx.decodeAudioData(raw.slice(0));
			} finally {
				try { await ctx.close(); } catch (error) { /* ignore */ }
			}
			var mono = mixDown(decoded);
			var nativeRate = decoded.sampleRate;
			var samples = await resampleTo16k(mono, nativeRate);
			var trimmed = trimSilence(samples, 16000);
			if (!trimmed.samples || trimmed.samples.length < 16000 * 0.18) return null;
			return {
				bytes: encodeWav16(trimmed.samples, 16000),
				durationMs: trimmed.durationMs,
				peak: trimmed.peak
			};
		}

		function composeDraft(current, text) {
			var left = typeof current === "string" ? current : "";
			if (left === "") return text;
			if (/\s$/.test(left) || /^[\s，。！？、；：,.!?;:)]/.test(text)) return left + text;
			var leftCjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]$/.test(left);
			var rightCjk = /^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text);
			if (leftCjk || rightCjk) return left + text;
			return left + " " + text;
		}

		// ══════════════════════════════════════════════════════════════════════
		// Recording state machine
		// ══════════════════════════════════════════════════════════════════════

		function clearRecordingResources(rec) {
			if (!rec) return;
			if (rec.timer !== null) {
				clearInterval(rec.timer);
				rec.timer = null;
			}
			if (rec.abortController) {
				try { rec.abortController.abort(); } catch (error) { /* ignore */ }
				rec.abortController = null;
			}
			if (rec.stream) {
				try { rec.stream.getTracks().forEach(function (track) { try { track.stop(); } catch (e) { /* ignore */ } }); } catch (error) { /* ignore */ }
				rec.stream = null;
			}
			if (rec.meterCtx) {
				try { rec.meterCtx.close(); } catch (error) { /* ignore */ }
				rec.meterCtx = null;
			}
			if (rec.recorder && rec.recorder.state !== "inactive") {
				try { rec.recorder.stop(); } catch (error) { /* ignore */ }
			}
		}

		function captureSpan(composer) {
			try {
				if (composer && composer.inputActions && typeof composer.inputActions.captureInsertion === "function") {
					return composer.inputActions.captureInsertion();
				}
			} catch (error) { /* ignore */ }
			return null;
		}

		async function startRecording(options) {
			if (recording) return;
			var composer = activeComposer;
			if (!composer || !composer.inputActions) {
				errorUi(L("当前没有可用的会话输入框，请先打开一个会话"));
				return;
			}
			if (hotkeyCaptureActive) return;
			var settings = settingsStore.get();
			var mode = options && options.hold ? "hold" : "toggle";
			if (options && options.source === "hotkey") mode = settings.mode === "hold" ? "hold" : "toggle";
			var rec = {
				id: ++recordingSeq,
				state: "starting",
				source: (options && options.source) || "button",
				hold: mode === "hold",
				composer: composer,
				span: captureSpan(composer),
				settings: settings,
				hotkey: settings.hotkey,
				cancelled: false,
				stream: null,
				recorder: null,
				chunks: [],
				mime: "",
				timer: null,
				meterCtx: null,
				analyser: null,
				levelBuffer: null,
				startedAt: 0,
				abortController: null
			};
			recording = rec;
			setUi({ status: "starting", message: L("正在打开麦克风…"), tone: "info", elapsedMs: 0, level: 0, detail: "" });

			var audio = {
				channelCount: 1,
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true
			};
			if (settings.deviceId) audio.deviceId = { exact: settings.deviceId };
			var stream = null;
			var fallback = false;
			try {
				stream = await navigator.mediaDevices.getUserMedia({ audio: audio });
			} catch (firstError) {
				if (settings.deviceId && (firstError.name === "OverconstrainedError" || firstError.name === "NotFoundError" || firstError.name === "NotReadableError")) {
					try {
						stream = await navigator.mediaDevices.getUserMedia({ audio: true });
						fallback = true;
					} catch (secondError) {
						stream = null;
						firstError = secondError;
					}
				}
				if (!stream) {
					if (recording === rec) recording = null;
					errorUi(L("无法打开麦克风：{error}", { error: firstError && firstError.message ? firstError.message : L("请检查权限与设备") }), firstError && firstError.name ? firstError.name : "");
					return;
				}
			}
			if (rec.cancelled || recording !== rec || !stream) {
				try { stream.getTracks().forEach(function (track) { track.stop(); }); } catch (error) { /* ignore */ }
				if (recording === rec) recording = null;
				return;
			}
			rec.stream = stream;
			if (fallback) rec.deviceFallback = true;

			try {
				var mime = pickRecorderMime();
				rec.mime = mime;
				rec.recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
				rec.recorder.ondataavailable = function (event) {
					if (event.data && event.data.size > 0) rec.chunks.push(event.data);
				};
				rec.recorder.start(250);
			} catch (error) {
				clearRecordingResources(rec);
				if (recording === rec) recording = null;
				errorUi(L("无法开始录音：{error}", { error: error && error.message ? error.message : L("浏览器不支持录音") }), "");
				return;
			}

			try {
				var AudioCtx = window.AudioContext || window.webkitAudioContext;
				var actx = new AudioCtx();
				var source = actx.createMediaStreamSource(stream);
				var analyser = actx.createAnalyser();
				analyser.fftSize = 512;
				var gain = actx.createGain();
				gain.gain.value = 0;
				source.connect(analyser);
				analyser.connect(gain);
				gain.connect(actx.destination);
				rec.meterCtx = actx;
				rec.analyser = analyser;
				rec.levelBuffer = new Uint8Array(analyser.fftSize);
			} catch (error) {
				rec.meterCtx = null;
				rec.analyser = null;
			}

			rec.state = "recording";
			rec.startedAt = Date.now();
			setUi({
				status: "recording",
				message: rec.deviceFallback ? L("已回退到系统默认麦克风") : "",
				tone: rec.deviceFallback ? "warn" : "info",
				elapsedMs: 0,
				level: 0,
				detail: ""
			});
			rec.timer = setInterval(function () {
				if (recording !== rec || rec.state !== "recording") return;
				var elapsed = Date.now() - rec.startedAt;
				var level = 0;
				if (rec.analyser && rec.levelBuffer) {
					try {
						rec.analyser.getByteTimeDomainData(rec.levelBuffer);
						var sum = 0;
						for (var i = 0; i < rec.levelBuffer.length; i++) {
							var value = (rec.levelBuffer[i] - 128) / 128;
							sum += value * value;
						}
						level = Math.min(1, Math.sqrt(sum / rec.levelBuffer.length) * 5);
					} catch (error) { level = 0; }
				}
				uiStore.set({
					status: "recording",
					message: rec.deviceFallback ? L("已回退到系统默认麦克风") : "",
					tone: rec.deviceFallback ? "warn" : "info",
					elapsedMs: elapsed,
					level: level,
					detail: ""
				});
				if (elapsed >= 120000) stopRecording();
			}, 100);
		}

		function stopRecorder(rec) {
			return new Promise(function (resolve) {
				if (!rec.recorder || rec.recorder.state === "inactive") {
					resolve(new Blob(rec.chunks, { type: rec.mime || "audio/webm" }));
					return;
				}
				var done = false;
				var finish = function () {
					if (done) return;
					done = true;
					resolve(new Blob(rec.chunks, { type: rec.mime || "audio/webm" }));
				};
				rec.recorder.onstop = finish;
				try { rec.recorder.stop(); } catch (error) { finish(); }
				setTimeout(finish, 2000);
			});
		}

		async function stopRecording() {
			var rec = recording;
			if (!rec) return;
			if (rec.state === "starting") {
				cancelRecording(L("已取消"));
				return;
			}
			if (rec.state !== "recording") return;
			rec.state = "stopping";
			if (rec.timer !== null) {
				clearInterval(rec.timer);
				rec.timer = null;
			}
			var blob = await stopRecorder(rec);
			if (rec.meterCtx) {
				try { rec.meterCtx.close(); } catch (error) { /* ignore */ }
				rec.meterCtx = null;
			}
			if (rec.stream) {
				try { rec.stream.getTracks().forEach(function (track) { try { track.stop(); } catch (e) { /* ignore */ } }); } catch (error) { /* ignore */ }
				rec.stream = null;
			}
			if (recording !== rec) return;
			if (!blob || blob.size === 0) {
				recording = null;
				errorUi(L("没有录到音频"));
				return;
			}
			rec.state = "transcribing";
			setUi({ status: "transcribing", message: L("正在本地识别…"), tone: "info", elapsedMs: 0, level: 0, detail: "" });
			var wav;
			try {
				wav = await blobToWav(blob);
			} catch (error) {
				wav = null;
			}
			if (!wav) {
				recording = null;
				rec.state = "idle";
				errorUi(L("没有检测到有效语音"));
				return;
			}
			if (recording !== rec || rec.cancelled) {
				if (recording === rec) recording = null;
				return;
			}
			rec.abortController = new AbortController();
			try {
				var data = await api("POST", "/transcribe", {
					audio: bytesToBase64(wav.bytes),
					language: "auto"
				}, { signal: rec.abortController.signal });
				if (recording !== rec || rec.cancelled) return;
				recording = null;
				var text = data && typeof data.text === "string" ? data.text.trim() : "";
				if (!text) {
					errorUi(L("没有识别到语音"));
					return;
				}
				await applyTranscript(rec, text);
			} catch (error) {
				if (recording === rec) recording = null;
				if (rec.cancelled || (error && error.name === "AbortError")) return;
				errorUi(localizedError(error), error && error.code && error.code !== "not-ready" && isChineseLocale() ? (error.message || "") : "");
			}
		}

		function cancelRecording(message) {
			var rec = recording;
			if (!rec) return;
			rec.cancelled = true;
			if (rec.abortController) {
				try { rec.abortController.abort(); } catch (error) { /* ignore */ }
				rec.abortController = null;
			}
			clearRecordingResources(rec);
			recording = null;
			if (message) transientUi(message, "info", 1200);
			else idleUi();
		}

		async function applyTranscript(rec, text) {
			var composer = rec.composer;
			var delivery = rec.settings.delivery;
			if (!composer || !composer.inputActions) {
				errorUi(L("输入框已关闭，识别结果未写入"), text);
				return;
			}
			var inserted = false;
			if (rec.span && typeof composer.inputActions.insertText === "function") {
				try { inserted = composer.inputActions.insertText(text, rec.span) === true; } catch (error) { inserted = false; }
			}
			if (!inserted) {
				try {
					var current = composer.getDraft ? composer.getDraft() : "";
					var next = composeDraft(current, text);
					composer.inputActions.setDraft(next);
					if (composer.acceptDraft) composer.acceptDraft(next);
					inserted = true;
				} catch (error) {
					inserted = false;
				}
			}
			if (!inserted) {
				errorUi(L("识别结果无法写入输入框"), text);
				return;
			}
			if (delivery === "send") {
				await new Promise(function (resolve) { setTimeout(resolve, 90); });
				try {
					composer.inputActions.submit();
				} catch (error) {
					errorUi(L("自动发送失败：{error}", { error: error && error.message ? error.message : L("未知错误") }));
					return;
				}
				transientUi(L("语音已发送"), "ok", 1600);
			} else {
				transientUi(L("已填入输入框"), "ok", 1500);
			}
		}

		// ══════════════════════════════════════════════════════════════════════
		// Global hotkey listeners
		// ══════════════════════════════════════════════════════════════════════

		function onKeyDown(event) {
			if (hotkeyCaptureActive) return;
			if (event.isComposing || event.keyCode === 229) return;

			if (event.key === "Escape" && recording) {
				event.preventDefault();
				event.stopPropagation();
				cancelRecording(L("已取消"));
				return;
			}
			if (event.repeat) return;
			var settings = settingsStore.get();
			if (!matchesHotkey(event, settings.hotkey)) return;
			if (!activeComposer || !activeComposer.inputActions) {
				errorUi(L("当前没有可用的会话输入框"));
				return;
			}
			event.preventDefault();
			event.stopPropagation();

			if (settings.mode === "hold") {
				if (!recording) startRecording({ source: "hotkey", hold: true });
				return;
			}
			if (!recording) {
				startRecording({ source: "hotkey", hold: false });
			} else if (recording.state === "recording") {
				stopRecording();
			} else if (recording.state === "starting") {
				cancelRecording(L("已取消"));
			}
		}

		function onKeyUp(event) {
			if (hotkeyCaptureActive) return;
			var rec = recording;
			if (!rec || rec.source !== "hotkey" || !rec.hold) return;
			if (!releaseEndsHold(event, rec.hotkey)) return;
			event.preventDefault();
			if (rec.state === "recording") stopRecording();
			else if (rec.state === "starting") cancelRecording(L("已取消"));
		}

		function onWindowBlur() {
			// Do not cancel while getUserMedia is still waiting for the permission
			// prompt: that prompt itself can blur the page.
			if (recording && recording.state === "recording") cancelRecording(L("已取消"));
		}
		function onVisibilityChange() {
			if (document.hidden && recording && recording.state === "recording") cancelRecording(L("已取消"));
		}

		// ══════════════════════════════════════════════════════════════════════
		// Styling
		// ══════════════════════════════════════════════════════════════════════

		var S = {
			panel: { display: "flex", flexDirection: "column", gap: "2px", width: "100%" },
			row: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 0", borderBottom: "0.5px solid var(--dsw-alias-border-l2)" },
			rowHead: { display: "flex", flexDirection: "column", gap: "2px" },
			title: { color: "var(--dsw-alias-label-primary)", fontSize: "14px", lineHeight: "22px" },
			desc: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", lineHeight: "18px" },
			control: {
				width: "100%",
				boxSizing: "border-box",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-primary)",
				border: "1px solid var(--dsw-alias-border-l2)",
				borderRadius: "8px",
				padding: "6px 10px",
				fontSize: "13px",
				lineHeight: "20px",
				fontFamily: "inherit"
			},
			button: {
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-primary)",
				border: "1px solid var(--dsw-alias-border-l2)",
				borderRadius: "8px",
				padding: "6px 12px",
				fontSize: "12px",
				lineHeight: "18px",
				cursor: "pointer",
				whiteSpace: "nowrap",
				fontFamily: "inherit"
			},
			primaryButton: {
				background: "var(--dsw-alias-state-business-primary, #4d6bfe)",
				color: "#fff",
				border: "none",
				borderRadius: "8px",
				padding: "6px 14px",
				fontSize: "12px",
				lineHeight: "18px",
				cursor: "pointer",
				whiteSpace: "nowrap",
				fontFamily: "inherit"
			},
			small: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px", lineHeight: "18px" },
			warn: { color: "var(--dsw-alias-label-warning, #d97706)", fontSize: "12px", lineHeight: "18px" },
			ok: { color: "var(--dsw-alias-label-success, #2f9e44)", fontSize: "12px", lineHeight: "18px" },
			err: { color: "var(--dsw-alias-label-danger, #e5484d)", fontSize: "12px", lineHeight: "18px" },
			progressOuter: { height: "6px", background: "var(--dsw-alias-bg-layer-1)", borderRadius: "99px", overflow: "hidden" },
			progressInner: { height: "100%", background: "var(--dsw-alias-state-business-primary, #4d6bfe)", borderRadius: "99px", transition: "width 0.2s" }
		};

		// ══════════════════════════════════════════════════════════════════════
		// Settings panel
		// ══════════════════════════════════════════════════════════════════════

		function SettingsRow(props) {
			return h("div", { style: S.row }, h("div", { style: S.rowHead }, h("div", { style: S.title }, props.title), props.desc ? h("div", { style: S.desc }, props.desc) : null), props.children);
		}

		function SelectControl(props) {
			return h("select", {
				value: props.value,
				onChange: function (event) { props.onChange(event.target.value); },
				style: S.control,
				disabled: props.disabled === true,
				"aria-label": props.ariaLabel,
				title: props.title
			}, props.options.map(function (option) {
				return h("option", { key: option.value, value: option.value, disabled: option.disabled === true }, option.label);
			}));
		}

		function formatModelSize(bytes) {
			var size = Number(bytes);
			if (!Number.isFinite(size) || size <= 0) return "";
			var gb = size / (1024 * 1024 * 1024);
			if (gb >= 1) return gb.toFixed(2) + " GB";
			return Math.round(size / (1024 * 1024)) + " MB";
		}

		function SettingsPanel() {
			var settings = useStore(settingsStore);
			var devices = useStore(devicesStore);
			var hostStatus = useStore(statusStore);
			var hostError = useStore(statusErrorStore);
			var capturing = useStore(captureStore);
			var state = React.useState("");
			var deviceNotice = state[0];
			var setDeviceNotice = state[1];
			var state2 = React.useState("");
			var captureHint = state2[0];
			var setCaptureHint = state2[1];
			var state3 = React.useState(false);
			var permissionBusy = state3[0];
			var setPermissionBusy = state3[1];
			var modelsState = useStore(modelsStore);
			var state4 = React.useState({ busy: false, saving: false, name: "", loaded: 0, total: 0, error: "", notice: "" });
			var modelUi = state4[0];
			var setModelUi = state4[1];
			var fileInputRef = React.useRef(null);

			React.useEffect(function () {
				var alive = true;
				syncSettingsFromHost().then(function () {
					return refreshDevices();
				});
				refreshStatus().then(function (status) {
					if (!alive) return;
					if (status && status.preparing) startStatusPolling();
					return refreshModels();
				});
				return function () {
					alive = false;
					stopStatusPolling();
				};
			}, []);

			React.useEffect(function () {
				if (!capturing) {
					setCaptureHint("");
					return undefined;
				}
				setCaptureHint(L("请按下新的快捷键；Esc 取消"));
				var onCaptureKeyDown = function (event) {
					if (event.repeat) return;
					if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						setHotkeyCapture(false);
						setCaptureHint("");
						return;
					}
					if (isModifierCode(event.code)) {
						setCaptureHint(L("继续按住修饰键，再按一个非修饰键（或直接按 F1–F12）"));
						return;
					}
					var hasModifier = event.ctrlKey || event.altKey || event.shiftKey || event.metaKey;
					if (!hasModifier && !isFunctionKey(event.code)) {
						setCaptureHint(L("请使用 F1–F12，或 Ctrl / Alt / Shift 配合其他键；单独字母键会干扰打字"));
						return;
					}
					event.preventDefault();
					event.stopPropagation();
					var hotkey = {
						code: event.code,
						ctrl: event.ctrlKey,
						alt: event.altKey,
						shift: event.shiftKey,
						meta: event.metaKey,
						label: formatHotkey(event)
					};
					saveSettings({ hotkey: hotkey });
					setHotkeyCapture(false);
					setCaptureHint("");
				};
				window.addEventListener("keydown", onCaptureKeyDown, true);
				return function () {
					window.removeEventListener("keydown", onCaptureKeyDown, true);
					setHotkeyCapture(false);
				};
			}, [capturing]);

			var deviceOptions = [{ value: "", label: L("系统默认（由浏览器决定）") }];
			for (var i = 0; i < devices.length; i++) {
				deviceOptions.push({ value: devices[i].id, label: devices[i].label || L("麦克风 {n}", { n: i + 1 }) });
			}
			var deviceMissing = false;
			if (settings.deviceId && devices.length > 0) {
				var found = false;
				for (var j = 0; j < devices.length; j++) if (devices[j].id === settings.deviceId) { found = true; break; }
				if (!found) {
					deviceMissing = true;
					deviceOptions.push({ value: settings.deviceId, label: L("{label}（当前不可用）", { label: settings.deviceLabel || L("已保存的设备") }) });
				}
			}

			function changeDevice(value) {
				var label = "";
				for (var k = 0; k < devices.length; k++) if (devices[k].id === value) { label = devices[k].label; break; }
				saveSettings({ deviceId: value, deviceLabel: label });
				setDeviceNotice("");
			}
			async function grantMicrophone() {
				setPermissionBusy(true);
				setDeviceNotice("");
				var result = await requestMicrophonePermission();
				setPermissionBusy(false);
				if (result.ok) setDeviceNotice(L("已获得麦克风权限，设备列表已刷新"));
				else setDeviceNotice(result.message || L("麦克风授权失败"));
			}
			function toggleCapture() {
				var next = !capturing;
				setHotkeyCapture(next);
				if (!next) setCaptureHint("");
			}

			var hostModel = hostStatus && hostStatus.model ? hostStatus.model : null;
			var envOverride = Boolean(hostModel && hostModel.envOverride) || modelsState.envOverride === true;
			var modelList = modelsState.models || [];
			var validModels = [];
			var invalidModels = [];
			for (var ml = 0; ml < modelList.length; ml++) {
				if (modelList[ml].valid === false) invalidModels.push(modelList[ml]);
				else validModels.push(modelList[ml]);
			}
			function validationProblemText(check) {
				var reason = check && check.reason;
				if (reason === "unsupported-architecture") {
					return L("不是 whisper.cpp 可用的 Whisper 模型（架构：{architecture}）", { architecture: (check && check.architecture) || "?" });
				}
				if (reason === "runtime-rejected") return L("无法被当前 whisper.cpp 运行时加载");
				if (reason === "runtime-missing") return L("本地运行时尚未准备，无法验证");
				return L("不是有效的 whisper.cpp Whisper 模型");
			}
			var selectedModel = envOverride && hostModel ? hostModel.name : settings.model;
			var modelsUnavailable = Boolean(modelsState.error) && modelList.length === 0;
			var modelOptions = [];
			var selectedEntryFound = false;
			var selectedEntry = null;
			for (var ms = 0; ms < modelList.length; ms++) {
				if (modelList[ms].file === selectedModel) { selectedEntry = modelList[ms]; break; }
			}
			if ((modelsState.loading || modelsUnavailable) && modelList.length === 0) {
				modelOptions.push({
					value: selectedModel,
					label: modelsUnavailable ? ((hostModel && (hostModel.displayName || hostModel.name)) || selectedModel) : L("正在读取并验证本地模型…")
				});
			} else {
				for (var mo = 0; mo < validModels.length; mo++) {
					var entry = validModels[mo];
					var sizeLabel = formatModelSize(entry.size);
					var optionLabel = entry.valid === null ? L("{name}（未验证）", { name: entry.displayName }) : entry.displayName;
					modelOptions.push({ value: entry.file, label: optionLabel + (sizeLabel ? " · " + sizeLabel : "") });
					if (entry.file === selectedModel) selectedEntryFound = true;
				}
				if (!selectedEntryFound && selectedModel) {
					if (envOverride) {
						modelOptions.push({ value: selectedModel, label: L("{name}（由环境变量指定）", { name: (hostModel && hostModel.displayName) || selectedModel }) });
					} else if (selectedEntry && selectedEntry.valid === false) {
						modelOptions.push({ value: selectedModel, label: L("{name}（不兼容）", { name: selectedEntry.displayName || selectedModel }), disabled: true });
					} else if (modelList.length === 0 && selectedModel === DEFAULT_MODEL) {
						modelOptions.push({ value: selectedModel, label: L("默认模型（尚未下载）") });
					} else {
						modelOptions.push({ value: selectedModel, label: L("{name}（文件不存在）", { name: selectedModel }) });
					}
				}
				if (modelOptions.length === 0) modelOptions.push({ value: "", label: L("没有可用的识别模型") });
			}
			var modelBusy = modelUi.busy === true;
			var modelSaving = modelUi.saving === true;
			var modelControlsLocked = modelBusy || modelSaving || envOverride || modelsState.loading || modelsUnavailable;
			var deleteBusy = modelBusy || modelSaving || modelsState.loading || modelsUnavailable;
			var modelPercent = modelUi.total > 0 ? Math.min(100, Math.floor(modelUi.loaded * 100 / modelUi.total)) : 0;
			var modelValidating = modelBusy && modelUi.total > 0 && modelUi.loaded >= modelUi.total;

			async function handleModelChange(value) {
				if (!value || modelControlsLocked || value === settings.model) return;
				var pickedName = value;
				var pickedEntry = null;
				for (var mi = 0; mi < modelList.length; mi++) {
					if (modelList[mi].file === value) { pickedEntry = modelList[mi]; break; }
				}
				if (!pickedEntry || pickedEntry.valid === false) return;
				pickedName = pickedEntry.displayName || value;
				setModelUi(function (prev) {
					return Object.assign({}, prev, { busy: false, saving: true, error: "", notice: "" });
				});
				try {
					await saveSettingsNow({ model: value });
					await Promise.all([refreshModels(), refreshStatus()]);
					setModelUi(function (prev) {
						return Object.assign({}, prev, { saving: false, error: "", notice: L("已选择：{name}", { name: pickedName }) });
					});
				} catch (error) {
					await syncSettingsFromHost();
					await Promise.all([refreshModels(), refreshStatus()]);
					setModelUi(function (prev) {
						return Object.assign({}, prev, { busy: false, saving: false, notice: "", error: L("设置保存失败：{error}", { error: error && error.message ? error.message : L("主机不可用") }) });
					});
				}
			}
			function chooseModelFile() {
				if (modelControlsLocked) return;
				if (fileInputRef.current) {
					fileInputRef.current.value = "";
					fileInputRef.current.click();
				}
			}
			async function handleImportFile(event) {
				var file = event.target.files && event.target.files[0];
				try { event.target.value = ""; } catch (error) { /* ignore */ }
				if (!file) return;
				if (envOverride || modelsState.loading || modelsUnavailable || modelUi.saving) return;
				if (!/\.(?:bin|gguf)$/i.test(file.name || "")) {
					setModelUi({ busy: false, saving: false, name: "", loaded: 0, total: 0, error: L("仅支持 whisper.cpp 的 .bin 或 .gguf 模型文件"), notice: "" });
					return;
				}
				if (file.size <= 1024 * 1024) {
					setModelUi({ busy: false, saving: false, name: "", loaded: 0, total: 0, error: L("模型文件过小，不是有效的 whisper.cpp 模型"), notice: "" });
					return;
				}
				if (file.size > 16 * 1024 * 1024 * 1024) {
					setModelUi({ busy: false, saving: false, name: "", loaded: 0, total: 0, error: L("模型文件过大（上限 16 GB）"), notice: "" });
					return;
				}
				setModelUi({ busy: true, saving: false, name: file.name, loaded: 0, total: file.size, error: "", notice: "" });
				var lastPaint = 0;
				var uploaded = null;
				try {
					var data = await uploadModelFile(file, function (loaded, total) {
						var now = Date.now();
						if (now - lastPaint < 120 && loaded < total) return;
						lastPaint = now;
						setModelUi(function (prev) {
							return Object.assign({}, prev, { busy: true, name: file.name, loaded: loaded, total: total || file.size });
						});
					});
					uploaded = data.model;
					await saveSettingsNow({ model: data.model.file });
					await refreshModels();
					await refreshStatus();
					setModelUi({ busy: false, saving: false, name: "", loaded: file.size, total: file.size, error: "", notice: L("已导入并选择：{name}", { name: data.model.displayName || data.model.file }) });
				} catch (error) {
					if (uploaded) {
						await syncSettingsFromHost();
						await Promise.all([refreshModels(), refreshStatus()]);
						setModelUi({ busy: false, saving: false, name: "", loaded: 0, total: file.size, error: L("已导入 {name}，但设为当前模型失败：{error}", { name: uploaded.displayName || uploaded.file, error: localizedModelError(error) }), notice: "" });
					} else {
						refreshModels();
						setModelUi({ busy: false, saving: false, name: "", loaded: 0, total: file.size, error: L("导入失败：{error}", { error: localizedModelError(error) }), notice: "" });
					}
				}
			}
			async function handleDeleteModel(fileName) {
				if (!fileName || modelBusy || modelSaving || modelsState.loading || modelsUnavailable) return;
				var targetEntry = null;
				for (var di = 0; di < modelList.length; di++) {
					if (modelList[di].file === fileName) { targetEntry = modelList[di]; break; }
				}
				var displayName = targetEntry ? (targetEntry.displayName || targetEntry.file) : fileName;
				var confirmed = false;
				try {
					confirmed = window.confirm(L("确定删除模型 {name} 吗？这会从本机模型目录永久删除该文件。", { name: displayName }));
				} catch (error) {
					confirmed = false;
				}
				if (!confirmed) return;
				setModelUi(function (prev) {
					return Object.assign({}, prev, { busy: false, saving: true, error: "", notice: "" });
				});
				try {
					var data = await api("DELETE", "/models?name=" + encodeURIComponent(fileName));
					await syncSettingsFromHost();
					await Promise.all([refreshModels(), refreshStatus()]);
					setModelUi({
						busy: false,
						saving: false,
						name: "",
						loaded: 0,
						total: 0,
						error: "",
						notice: data.switchedToDefault
							? L("已删除 {name}，已切换到默认模型", { name: displayName })
							: L("已删除 {name}", { name: displayName })
					});
				} catch (error) {
					await Promise.all([refreshModels(), refreshStatus()]);
					setModelUi({
						busy: false,
						saving: false,
						name: "",
						loaded: 0,
						total: 0,
						error: L("删除失败：{error}", { error: localizedModelError(error) }),
						notice: ""
					});
				}
			}

			var statusNode = null;
			if (hostError) {
				statusNode = h("div", { style: S.err }, L("语音输入主机不可用：{error}", { error: hostError }));
			} else if (!hostStatus) {
				statusNode = h("div", { style: S.small }, L("正在检查本地识别组件…"));
			} else if (hostStatus.ready) {
				var runtimeLabel = hostStatus.runtime && hostStatus.runtime.active === "cuda" ? "NVIDIA CUDA" : (hostStatus.runtime && hostStatus.runtime.active === "cpu" ? "CPU" : L("本地运行时"));
				var modelLabel = hostModel ? (hostModel.displayName || hostModel.name) : "Whisper";
				statusNode = h("div", { style: S.ok }, L("Whisper {model}（本地）已就绪 · 加速：{runtime} · 自动检测语言", { model: modelLabel, runtime: runtimeLabel }));
			} else if (hostModel && hostModel.invalid) {
				var invalidReason = validationProblemText({
					reason: hostModel.validation && hostModel.validation.reason,
					architecture: hostModel.validation && hostModel.validation.architecture
				});
				statusNode = h("div", { key: "model-invalid-status", style: { display: "flex", flexDirection: "column", gap: "4px" } },
					h("div", { role: "alert", style: S.err }, L("所选模型 {name} 无法用于语音输入：{reason}", { name: hostModel.displayName || hostModel.name, reason: invalidReason })),
					h("div", { style: S.small }, L("请从上方列表选择兼容的模型，或导入 Whisper 模型。"))
				);
			} else if (hostModel && hostModel.present && hostStatus.runtime && hostStatus.runtime.active) {
				statusNode = h("div", { role: "status", style: S.small }, L("正在验证本地模型…"));
			} else {
				var prep = hostStatus.prepare || { phase: "idle", step: "", done: 0, total: 0, error: null };
				var percent = prep.total > 0 ? Math.min(100, Math.floor(prep.done * 100 / prep.total)) : 0;
				var preparing = hostStatus.preparing === true;
				var modelAlreadyPresent = Boolean(hostModel && hostModel.present);
				var children = [
					h("div", { key: "title", style: S.small }, modelAlreadyPresent
						? L("识别模型已就绪；首次使用还需要准备 whisper.cpp 运行时。下载只进行一次，全部在本机运行。")
						: L("首次使用需要准备 whisper.cpp 运行时与默认 Whisper large-v3 Q5 模型（合计约 1.7 GB）；已导入的模型不会重复下载。"))
				];
				if (preparing) {
					children.push(h("div", { key: "step", style: S.small }, L("正在准备") + (prep.total > 0 ? "  " + percent + "%" : "")));
					children.push(h("div", { key: "bar", style: S.progressOuter }, h("div", { style: Object.assign({}, S.progressInner, { width: percent + "%" }) })));
				} else {
					if (prep.error) children.push(h("div", { key: "err", style: S.err }, L("准备失败：{error}", { error: prep.error })));
					if (prep.phase === "error" && prep.warning) children.push(h("div", { key: "warn", style: S.warn }, prep.warning));
					children.push(h("div", { key: "actions", style: { display: "flex", alignItems: "center", gap: "8px", marginTop: "2px" } },
						h("button", { type: "button", style: S.primaryButton, onClick: prepareRuntime }, L("下载并准备"))
					));
				}
				statusNode = h("div", { key: "status", style: { display: "flex", flexDirection: "column", gap: "6px" } }, children);
			}

			var importButtonStyle = Object.assign({}, S.button, modelControlsLocked ? { opacity: 0.55, cursor: "not-allowed" } : {});
			var selectedManaged = false;
			for (var dm = 0; dm < modelList.length; dm++) {
				if (modelList[dm].file === selectedModel) { selectedManaged = true; break; }
			}
			var deleteDisabled = deleteBusy || envOverride || selectedModel === DEFAULT_MODEL || !selectedManaged;
			var deleteButtonStyle = Object.assign({}, S.button, { color: "var(--dsw-alias-label-danger, #e5484d)" }, deleteDisabled ? { opacity: 0.55, cursor: "not-allowed" } : {});
			var modelControls = h("div", { key: "model-controls", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
				h("div", { style: { flex: "1 1 220px", minWidth: "180px" } },
					h(SelectControl, {
						value: selectedModel,
						options: modelOptions,
						onChange: handleModelChange,
						disabled: modelControlsLocked,
						ariaLabel: L("识别模型"),
						title: hostModel ? L("当前模型：{name}", { name: hostModel.displayName || hostModel.name || selectedModel }) : undefined
					})
				),
				h("button", { type: "button", style: importButtonStyle, disabled: modelControlsLocked, onClick: chooseModelFile }, modelBusy ? (modelValidating ? L("正在验证…") : L("正在导入…")) : L("导入模型…")),
				h("button", { type: "button", style: deleteButtonStyle, disabled: deleteDisabled, onClick: function () { handleDeleteModel(selectedModel); } }, L("删除当前模型")),
				h("input", {
					ref: fileInputRef,
					type: "file",
					accept: ".bin,.gguf",
					style: { display: "none" },
					onChange: handleImportFile
				})
			);

			var modelNoticeNodes = [];
			invalidModels.forEach(function (badModel) {
				var badProtected = badModel.file === DEFAULT_MODEL || badModel.isDefault === true;
				var badDisabled = deleteBusy || badProtected;
				var badStyle = Object.assign({}, S.button, { color: "var(--dsw-alias-label-danger, #e5484d)" }, badDisabled ? { opacity: 0.55, cursor: "not-allowed" } : {});
				modelNoticeNodes.push(h("div", { key: "model-invalid-" + badModel.file, role: "status", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
					h("span", { style: S.warn }, L("不兼容：{name} — {reason}", { name: badModel.displayName || badModel.file, reason: validationProblemText(badModel) })),
					h("button", { type: "button", style: badStyle, disabled: badDisabled, title: badProtected ? L("默认模型不能删除") : undefined, onClick: function () { handleDeleteModel(badModel.file); } }, L("删除"))
				));
			});
			if (hostModel && hostModel.envOverride) {
				modelNoticeNodes.push(h("div", { key: "model-env", style: S.small }, L("当前模型由环境变量 DSH_VOICE_LOCAL_MODEL 指定；移除该变量并重启后可在此切换。")));
			}
			if (hostModel && hostModel.fallbackFrom) {
				modelNoticeNodes.push(h("div", { key: "model-fallback", role: "status", "aria-live": "polite", style: S.warn }, L("已保存的模型 {name} 不可用，已回退到默认模型。", { name: hostModel.fallbackFrom })));
			}
			if (modelsState.error) {
				modelNoticeNodes.push(h("div", { key: "model-list-error", role: "alert", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
					h("span", { style: S.err }, L("模型列表读取失败：{error}", { error: modelsState.error })),
					h("button", { type: "button", style: S.button, onClick: function () { refreshModels(); } }, L("重试"))
				));
			}
			if (modelBusy) {
				modelNoticeNodes.push(h("div", { key: "model-import-progress", role: "status", "aria-live": "polite", style: { display: "flex", flexDirection: "column", gap: "4px" } },
					h("div", { style: S.small }, modelValidating
						? L("正在验证 {name}…", { name: modelUi.name || "" })
						: L("正在导入 {name} · {percent}%", { name: modelUi.name || "", percent: modelPercent })),
					h("div", { style: S.progressOuter, role: "progressbar", "aria-label": L("模型导入进度"), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": modelPercent }, h("div", { style: Object.assign({}, S.progressInner, { width: modelPercent + "%" }) }))
				));
			} else if (modelUi.error) {
				modelNoticeNodes.push(h("div", { key: "model-error", role: "alert", style: S.err }, modelUi.error));
			} else if (modelUi.notice) {
				modelNoticeNodes.push(h("div", { key: "model-notice", role: "status", "aria-live": "polite", style: S.ok }, modelUi.notice));
			}
			var recognitionChildren = [modelControls].concat(modelNoticeNodes).concat([statusNode]);

			var deviceChildren = [
				h(SelectControl, { key: "select", value: settings.deviceId, options: deviceOptions, onChange: changeDevice }),
				deviceMissing ? h("div", { key: "missing", style: S.warn }, L("之前选择的麦克风当前不可用（设备 id 可能已过期），录音时会回退到系统默认麦克风。")) : null,
				devices.length === 0 || devices.some(function (device) { return !device.label; })
					? h("div", { key: "permRow", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
						h("button", { type: "button", style: S.button, disabled: permissionBusy, onClick: grantMicrophone }, permissionBusy ? L("正在请求权限…") : L("授权 / 刷新设备列表")),
						h("span", { style: S.small }, L("未授权时浏览器不会显示真实设备名")))
					: null,
				deviceNotice ? h("div", { key: "notice", style: S.small }, deviceNotice) : null
			];

			return h("div", { style: S.panel },
				h(SettingsRow, { title: L("收音设备"), desc: L("选择使用电脑上的哪一路麦克风。选中后以 deviceId 精确请求；选中设备失效时回退到系统默认。") }, deviceChildren),
				h(SettingsRow, { title: L("快捷键"), desc: L("点击录制后按下新的组合键。支持 F1–F12，或 Ctrl / Alt / Shift 配合其他键。快捷键在 DSH 页面内有效。") },
					h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
						h("span", { style: S.control, "aria-label": L("当前快捷键") }, describeHotkey(settings.hotkey)),
						h("button", { type: "button", style: capturing ? S.primaryButton : S.button, onClick: toggleCapture }, capturing ? L("按下新快捷键…（Esc 取消）") : L("录制"))
					),
					captureHint ? h("div", { style: S.small }, captureHint) : null
				),
				h(SettingsRow, { title: L("触发方式"), desc: L("按住说话：按下快捷键开始录音，松开结束。点按切换：按一下开始，再按一下结束。") },
					h(SelectControl, {
						value: settings.mode,
						options: [
							{ value: "hold", label: L("按住说话（松开结束）") },
							{ value: "toggle", label: L("按一下开始，再按一下结束") }
						],
						onChange: function (value) { saveSettings({ mode: value === "toggle" ? "toggle" : "hold" }); }
					})
				),
				h(SettingsRow, { title: L("说完之后"), desc: L("识别完成后，把文字放进输入框，或直接发送。直接发送前请留意中文同音字与专有名词。") },
					h(SelectControl, {
						value: settings.delivery,
						options: [
							{ value: "insert", label: L("放进发送框（不发送）") },
							{ value: "send", label: L("直接发送") }
						],
						onChange: function (value) { saveSettings({ delivery: value === "send" ? "send" : "insert" }); }
					})
				),
				h(SettingsRow, { title: L("本地识别"), desc: L("本地 Whisper · 支持多国语言自动检测 · 音频只在本机处理，不上传云端。") }, recognitionChildren)
			);
		}

		// ══════════════════════════════════════════════════════════════════════
		// Overlay
		// ══════════════════════════════════════════════════════════════════════

		function formatElapsed(ms) {
			var seconds = Math.max(0, Math.floor((ms || 0) / 1000));
			var m = Math.floor(seconds / 60);
			var s = seconds % 60;
			return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
		}

		function VoiceOverlay() {
			var ui = useStore(uiStore);
			var settings = useStore(settingsStore);
			if (!ui || ui.status === "idle") return null;
			var active = ui.status === "starting" || ui.status === "recording" || ui.status === "transcribing";
			var title = "";
			var subtitle = "";
			if (ui.status === "starting") {
				title = L("正在打开麦克风…");
				subtitle = L("首次使用请在系统或浏览器弹窗中允许访问");
			} else if (ui.status === "recording") {
				title = L("正在听… {time}", { time: formatElapsed(ui.elapsedMs) });
				subtitle = settings.mode === "hold" ? L("松开 {hotkey} 结束 · Esc 取消", { hotkey: describeHotkey(settings.hotkey) }) : L("再按一下 {hotkey} 结束 · Esc 取消", { hotkey: describeHotkey(settings.hotkey) });
			} else if (ui.status === "transcribing") {
				title = L("正在本地识别…");
				subtitle = L("Whisper 正在处理，请稍候");
			} else if (ui.status === "done") {
				title = ui.message || L("完成");
				subtitle = "";
			} else if (ui.status === "error") {
				title = ui.message || L("语音输入失败");
				subtitle = ui.detail || "";
			}
			var tone = ui.tone || "info";
			var dotColor = tone === "error" ? "var(--dsw-alias-state-error-primary, #e5484d)" : (tone === "ok" ? "var(--dsw-alias-state-success-primary, #2f9e44)" : (ui.status === "recording" ? "#e5484d" : "var(--dsw-alias-state-business-primary, #4d6bfe)"));
			var box = {
				position: "fixed",
				left: "50%",
				bottom: "calc(var(--dsh-composer-height, 160px) + 18px)",
				transform: "translateX(-50%)",
				zIndex: 2147483000,
				display: "flex",
				alignItems: "center",
				gap: "10px",
				maxWidth: "min(560px, calc(100vw - 32px))",
				padding: "10px 12px",
				borderRadius: "14px",
				background: "var(--dsw-alias-bg-module-platform, #1f1f1f)",
				color: "var(--dsw-alias-label-primary, #fff)",
				border: "1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12))",
				boxShadow: "0 8px 28px rgba(0,0,0,0.28)",
				fontFamily: "inherit",
				pointerEvents: "auto"
			};
			var dot = h("span", {
				style: {
					width: "9px",
					height: "9px",
					borderRadius: "50%",
					background: dotColor,
					flex: "0 0 auto",
					boxShadow: ui.status === "recording" ? "0 0 0 4px rgba(229,72,77,0.18)" : "none"
				}
			});
			var meter = null;
			if (ui.status === "recording") {
				meter = h("div", { style: { width: "72px", height: "4px", borderRadius: "99px", background: "var(--dsw-alias-border-l2, rgba(255,255,255,0.15))", overflow: "hidden", flex: "0 0 auto" } },
					h("div", { style: { width: Math.min(100, Math.round((ui.level || 0) * 100)) + "%", height: "100%", background: dotColor, transition: "width 80ms linear" } })
				);
			}
			var buttons = [];
			if (active) {
				buttons.push(h("button", {
					key: "cancel",
					type: "button",
					title: L("取消本次录音（Esc）"),
					onClick: function () { cancelRecording(L("已取消")); },
					style: { background: "transparent", color: "var(--dsw-alias-label-secondary, #bbb)", border: "1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16))", borderRadius: "8px", padding: "4px 8px", fontSize: "12px", cursor: "pointer" }
				}, L("取消")));
			} else {
				buttons.push(h("button", {
					key: "close",
					type: "button",
					onClick: idleUi,
					style: { background: "transparent", color: "var(--dsw-alias-label-secondary, #bbb)", border: "1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.16))", borderRadius: "8px", padding: "4px 8px", fontSize: "12px", cursor: "pointer" }
				}, L("关闭")));
			}
			return h("div", { style: box, "data-dsh-local-voice-overlay": "1", role: "status", "aria-live": "polite" },
				dot,
				meter,
				h("div", { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 } },
					h("div", { style: { fontSize: "13px", lineHeight: "18px", whiteSpace: "pre-wrap", wordBreak: "break-word" } }, title),
					subtitle ? h("div", { style: { fontSize: "11px", lineHeight: "16px", color: "var(--dsw-alias-label-tertiary, #999)", whiteSpace: "pre-wrap", wordBreak: "break-word" } }, subtitle) : null
				),
				h("div", { style: { display: "flex", gap: "6px", flex: "0 0 auto" } }, buttons)
			);
		}

		function OverlayPortal() {
			var element = h(VoiceOverlay);
			if (ReactDOM && typeof ReactDOM.createPortal === "function" && typeof document !== "undefined") {
				return ReactDOM.createPortal(element, document.body);
			}
			return element;
		}

		// ══════════════════════════════════════════════════════════════════════
		// Composer microphone button
		// ══════════════════════════════════════════════════════════════════════

		function MicButton(props) {
			var sessionId = typeof props.sessionId === "string" ? props.sessionId : (typeof props.voiceSessionId === "string" ? props.voiceSessionId : "");
			var inputActions = props.inputActions;
			var useDraft = typeof props.useInput === "function" ? props.useInput : function () { return undefined; };
			var liveDraft = useDraft(function (state) { return state && typeof state.draft === "string" ? state.draft : undefined; });
			var draftRef = React.useRef("");
			draftRef.current = typeof liveDraft === "string" ? liveDraft : (props.input && typeof props.input.draft === "string" ? props.input.draft : "");

			useLayoutEffect(function () {
				if (!sessionId || !inputActions) return undefined;
				var desktop = {
					sessionId: sessionId,
					inputActions: inputActions,
					getDraft: function () { return draftRef.current; },
					acceptDraft: function (text) { draftRef.current = text; }
				};
				var previous = activeComposer;
				if (previous && previous !== desktop && recording) {
					// A session switch must not write a recording into the wrong chat.
					cancelRecording(L("已取消"));
				}
				activeComposer = desktop;
				return function () {
					if (activeComposer === desktop) activeComposer = null;
					if (recording && recording.composer === desktop) cancelRecording(L("已取消"));
				};
			}, [sessionId, inputActions]);

			var ui = useStore(uiStore);
			var settings = useStore(settingsStore);
			var recordingNow = ui.status === "recording" || ui.status === "starting";
			var transcribing = ui.status === "transcribing";
			var hotkeyLabel = describeHotkey(settings.hotkey);
			var label;
			if (ui.status === "starting") label = L("正在打开麦克风…");
			else if (ui.status === "recording") label = L("停止并转写（{hotkey}）", { hotkey: hotkeyLabel });
			else if (transcribing) label = L("正在识别…");
			else label = settings.mode === "hold" ? L("语音输入：按住 {hotkey} 说话", { hotkey: hotkeyLabel }) : L("语音输入：点击 {hotkey} 说话", { hotkey: hotkeyLabel });

			function toggleByButton() {
				if (recording && recording.state === "recording") stopRecording();
				else if (recording && recording.state === "starting") cancelRecording(L("已取消"));
				else startRecording({ source: "button", hold: settings.mode === "hold" });
			}
			var pressProps;
			if (settings.mode === "hold") {
				pressProps = {
					onPointerDown: function (event) {
						if (event.button !== undefined && event.button !== 0) return;
						event.preventDefault();
						event.stopPropagation();
						startRecording({ source: "button", hold: true });
					},
					onPointerUp: function (event) {
						event.preventDefault();
						event.stopPropagation();
						if (recording && recording.source === "button") {
							if (recording.state === "recording") stopRecording();
							else if (recording.state === "starting") cancelRecording(L("已取消"));
						}
					},
					onPointerLeave: function () {
						if (recording && recording.source === "button" && recording.state === "recording") stopRecording();
					},
					onPointerCancel: function () {
						if (recording && recording.source === "button") cancelRecording(L("已取消"));
					}
				};
			} else {
				pressProps = {
					onClick: function (event) {
						event.preventDefault();
						event.stopPropagation();
						toggleByButton();
					}
				};
			}

			var color = recordingNow ? "#e5484d" : (transcribing ? "var(--dsw-alias-state-business-primary, #4d6bfe)" : "var(--dsw-alias-label-secondary)");
			return h(React.Fragment, null,
				h("button", Object.assign({
					type: "button",
					title: label,
					"aria-label": label,
					"aria-pressed": recordingNow ? "true" : "false",
					style: {
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						width: "32px",
						height: "32px",
						padding: "0",
						background: recordingNow ? "color-mix(in srgb, #e5484d 14%, transparent)" : "transparent",
						border: "1px solid " + (recordingNow ? "#e5484d" : "var(--dsw-alias-border-l2)"),
						borderRadius: "8px",
						cursor: "pointer",
						color: color,
						flex: "0 0 auto",
						opacity: transcribing ? "0.75" : "1"
					}
				}, pressProps), h("svg", {
					width: 16,
					height: 16,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 2,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": true
				}, h("g", null,
					h("path", { d: "M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" }),
					h("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }),
					h("line", { x1: 12, y1: 19, x2: 12, y2: 22 })
				))),
				h(OverlayPortal)
			);
		}

		// ══════════════════════════════════════════════════════════════════════
		// Plugin contract
		// ══════════════════════════════════════════════════════════════════════

		var inject = ["slots", "locale"];

		function MicrophoneIcon(props) {
			var size = props && typeof props.size === "number" ? props.size : 16;
			return h("svg", {
				viewBox: "0 0 24 24",
				width: size,
				height: size,
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.8,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true,
				style: { display: "block" }
			},
			h("rect", { x: 9, y: 3, width: 6, height: 11, rx: 3 }),
			h("path", { d: "M5 11a7 7 0 0 0 14 0" }),
			h("path", { d: "M12 18v3" }));
		}

		function installSettingsIconPatch() {
			if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
				return function () {};
			}
			var scheduled = false;
			var labels = ["语音输入", "Voice Input"];

			function makeMicIcon(oldIcon) {
				var ns = "http://www.w3.org/2000/svg";
				var svg = document.createElementNS(ns, "svg");
				var copiedClass = oldIcon && oldIcon.getAttribute ? oldIcon.getAttribute("class") : "";
				if (copiedClass) svg.setAttribute("class", copiedClass);
				svg.setAttribute("viewBox", "0 0 24 24");
				svg.setAttribute("width", "16");
				svg.setAttribute("height", "16");
				svg.setAttribute("fill", "none");
				svg.setAttribute("stroke", "currentColor");
				svg.setAttribute("stroke-width", "1.8");
				svg.setAttribute("stroke-linecap", "round");
				svg.setAttribute("stroke-linejoin", "round");
				svg.setAttribute("aria-hidden", "true");
				svg.setAttribute("data-dsh-local-voice-icon", "true");
				svg.style.display = "block";
				var capsule = document.createElementNS(ns, "rect");
				capsule.setAttribute("x", "9");
				capsule.setAttribute("y", "3");
				capsule.setAttribute("width", "6");
				capsule.setAttribute("height", "11");
				capsule.setAttribute("rx", "3");
				var arc = document.createElementNS(ns, "path");
				arc.setAttribute("d", "M5 11a7 7 0 0 0 14 0");
				var stem = document.createElementNS(ns, "path");
				stem.setAttribute("d", "M12 18v3");
				svg.appendChild(capsule);
				svg.appendChild(arc);
				svg.appendChild(stem);
				return svg;
			}

			function patch() {
				scheduled = false;
				var buttons;
				try {
					buttons = document.querySelectorAll('[data-shortcut-modal="settings"] nav button');
				} catch (error) {
					return;
				}
				for (var i = 0; i < buttons.length; i++) {
					var button = buttons[i];
					var label = String(button.textContent || "").trim();
					if (label !== L("语音输入") && labels.indexOf(label) === -1) continue;
					if (button.querySelector('svg[data-dsh-local-voice-icon="true"]')) continue;
					var oldIcon = button.querySelector("svg");
					var mic = makeMicIcon(oldIcon);
					if (oldIcon) oldIcon.replaceWith(mic);
					else button.insertBefore(mic, button.firstChild);
				}
			}

			function schedule() {
				if (scheduled) return;
				scheduled = true;
				setTimeout(patch, 0);
			}

			var observer = new MutationObserver(schedule);
			observer.observe(document.body, { childList: true, subtree: true });
			schedule();
			return function () { observer.disconnect(); };
		}

		function registerSlots(ctx) {
			try {
				ctx.slots.inject("conversation.input.right", function () {
					return ctx.slots.register({
						name: "conversation.input.right",
						id: "dsh-local-voice-mic",
						order: 40,
						locale: NS,
						inject: function (sessionId) {
							return { voiceSessionId: typeof sessionId === "string" ? sessionId : undefined };
						}
					}, MicButton);
				});
			} catch (error) {
				console.warn("[dsh-local-voice] microphone button registration skipped:", error && error.message ? error.message : error);
			}
			try {
				ctx.slots.inject("settings.section", function () {
					return ctx.slots.register({
						name: "settings.section",
						id: "local-voice",
						order: 60,
						locale: NS,
						label: function () { return L("语音输入"); }
					}, SettingsPanel);
				});
			} catch (error) {
				console.warn("[dsh-local-voice] settings section registration skipped:", error && error.message ? error.message : error);
			}
			try {
				ctx.slots.inject("settings.section.icon", function () {
					return ctx.slots.register({
						name: "settings.section.icon",
						id: "local-voice",
						order: 60
					}, MicrophoneIcon);
				});
			} catch (error) {
				console.warn("[dsh-local-voice] settings icon registration skipped:", error && error.message ? error.message : error);
			}
			try {
				ctx.slots.inject("plugins.bundle.config", function () {
					return ctx.slots.register({
						name: "plugins.bundle.config",
						key: "dsh-local-voice",
						locale: NS
					}, SettingsPanel);
				});
			} catch (error) {
				/* optional */
			}
		}

		function apply(ctx) {
			// Follow DSH's own locale (zh/en; browser/OS-derived by default, or
			// whichever language is selected in Settings → General → Language).
			localeService = ctx.locale;
			L = ctx.locale.bind(NS);
			ctx.effect(function () {
				return ctx.locale.register(NS, { zh: LOCALE_ZH, en: LOCALE_EN });
			}, "dsh-local-voice: locale");
			ctx.effect(function () {
				return installSettingsIconPatch();
			}, "dsh-local-voice: settings icon");
			ctx.effect(function () {
				window.addEventListener("keydown", onKeyDown, true);
				window.addEventListener("keyup", onKeyUp, true);
				window.addEventListener("blur", onWindowBlur, true);
				document.addEventListener("visibilitychange", onVisibilityChange);
				syncSettingsFromHost().then(function () { return refreshDevices(); });
				refreshStatus().then(function (status) {
					if (status && status.preparing) startStatusPolling();
				});
				return function () {
					window.removeEventListener("keydown", onKeyDown, true);
					window.removeEventListener("keyup", onKeyUp, true);
					window.removeEventListener("blur", onWindowBlur, true);
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (recording) cancelRecording("");
					stopStatusPolling();
				};
			}, "dsh-local-voice: lifecycle");
			registerSlots(ctx);
		}

		module.exports = {
			inject: inject,
			apply: apply,
			// Exported for offline tests without a DSH shell.
			_normalizeSettings: normalizeSettings,
			_formatHotkey: formatHotkey,
			_composeDraft: composeDraft,
			_trimSilence: trimSilence,
			_encodeWav16: encodeWav16
		};
		return module.exports;
	}
});
