// SPDX-License-Identifier: MIT
// Local Whisper runtime management + transcription for dsh-local-voice.
//
// Default model: Whisper large-v3 Q5_0. Users can import and select other
// whisper.cpp GGML/GGUF models from the plugin settings. Runtime: whisper.cpp v1.9.2.
// A CUDA build is preferred when an NVIDIA GPU is present; the CPU BLAS build
// is always kept as a fallback. All audio stays on this machine.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { DEFAULT_MODEL_FILE, voiceLocalRoot } from "./settings.js";
import { defaultModelPath, describeModelIssue, inspectModelFile, resolveActiveModel } from "./models.js";

export class VoiceError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "VoiceError";
		this.code = code;
	}
}

const WHISPER_TAG = "v1.9.2";
const GITHUB_RELEASE = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_TAG}`;

export const MODEL_FILE = DEFAULT_MODEL_FILE;
export const MODEL_SIZE = 1081140203;
export const MODEL_SHA256 = "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1";
const MODEL_URLS = [
	`https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}`,
	`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}`
];

const RUNTIMES = {
	cuda: {
		label: "CUDA 12.4",
		zipName: "whisper-cublas-12.4.0-bin-x64.zip",
		url: `${GITHUB_RELEASE}/whisper-cublas-12.4.0-bin-x64.zip`,
		size: 670611449,
		sha256: "443110ddaad70d4290ab2e77179e31cf712035bbc4fad56bb4519a90c917b39c"
	},
	cpu: {
		label: "CPU BLAS",
		zipName: "whisper-blas-bin-x64.zip",
		url: `${GITHUB_RELEASE}/whisper-blas-bin-x64.zip`,
		size: 20981386,
		sha256: "ffe5b47ca8e53a7677949f23a9c4641bbec4eee8a5714c3d14b67bb8d7b24a78"
	}
};

const MAX_TRANSIENT_BYTES = 128 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 240_000;
const PREPARE_TIMEOUT_MS = 30 * 60_000;

let gpuCache = { at: 0, value: false };

export function hasNvidiaGpu() {
	if (Date.now() - gpuCache.at < 30_000) return gpuCache.value;
	let value = false;
	try {
		const result = spawnSync("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], {
			encoding: "utf8",
			timeout: 5000,
			windowsHide: true
		});
		value = result.status === 0 && String(result.stdout || "").trim() !== "";
	} catch {
		value = false;
	}
	gpuCache = { at: Date.now(), value };
	return value;
}

function findWhisperCli(dir) {
	if (!dir || !existsSync(dir)) return null;
	const pending = [dir];
	try {
		while (pending.length > 0) {
			const current = pending.pop();
			for (const entry of readdirSync(current, { withFileTypes: true })) {
				const full = path.join(current, entry.name);
				if (entry.isDirectory()) {
					pending.push(full);
				} else if (entry.isFile() && /^whisper-cli(?:\.exe)?$/i.test(entry.name)) {
					return full;
				}
			}
		}
	} catch {
		/* unreadable directory */
	}
	return null;
}

export function runtimeDir(kind) {
	const override = process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
	if (override && override.length > 0) return override;
	return path.join(voiceLocalRoot(), "runtime", kind);
}

export function resolveRuntime(kind) {
	const override = process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
	if (override && override.length > 0) {
		const exe = findWhisperCli(override);
		return exe ? { kind: "custom", dir: path.dirname(exe), exe } : null;
	}
	const dir = runtimeDir(kind);
	const exe = findWhisperCli(dir);
	return exe ? { kind, dir: path.dirname(exe), exe } : null;
}

export function activeRuntime() {
	const override = process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
	if (override && override.length > 0) return resolveRuntime("custom");
	const cuda = resolveRuntime("cuda");
	const cpu = resolveRuntime("cpu");
	if (hasNvidiaGpu() && cuda) return cuda;
	if (cpu) return cpu;
	return cuda;
}

export function modelPath() {
	return resolveActiveModel().path;
}

export function modelPresent() {
	return resolveActiveModel().present;
}

let prepareState = {
	phase: "idle",
	step: "",
	done: 0,
	total: 0,
	error: null,
	warning: null
};
let preparePromise = null;

export function getPrepareState() {
	return { ...prepareState };
}

export function getStatus() {
	const runtime = activeRuntime();
	const activeModel = resolveActiveModel();
	const cuda = resolveRuntime("cuda");
	const cpu = resolveRuntime("cpu");
	const inspection = activeModel.present ? inspectModelFile(activeModel.path) : null;
	const cached = activeModel.present ? peekModelProbe(activeModel.path) : null;
	const validation = inspection && !inspection.ok ? inspection : cached;
	const invalid = Boolean(validation && validation.ok === false);
	const validated = Boolean(validation && validation.ok !== false);
	return {
		// "Ready" means the bundled runtime has actually accepted this model
		// (or is already serving it), not merely that a plausible file exists.
		ready: Boolean(runtime && activeModel.present && validated),
		model: {
			name: activeModel.file,
			displayName: activeModel.displayName,
			present: activeModel.present,
			size: activeModel.size,
			expectedSize: activeModel.isDefault ? MODEL_SIZE : 0,
			isDefault: activeModel.isDefault,
			source: activeModel.envOverride ? "environment" : activeModel.fallbackFrom ? "fallback" : activeModel.isDefault ? "default" : "selected",
			envOverride: activeModel.envOverride,
			selected: activeModel.selected,
			fallbackFrom: activeModel.fallbackFrom,
			invalid,
			validated,
			validation: validation ? {
				ok: validation.ok !== false,
				reason: validation.reason || null,
				architecture: validation.architecture || null,
				detail: validation.detail || null
			} : null
		},
		runtime: {
			active: runtime ? runtime.kind : null,
			cuda: Boolean(cuda),
			cpu: Boolean(cpu),
			gpu: hasNvidiaGpu()
		},
		preparing: preparePromise !== null,
		prepare: getPrepareState(),
		server: serverStatus()
	};
}

function setPrepare(patch) {
	prepareState = { ...prepareState, ...patch };
}

function sha256File(file) {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		const stream = createReadStream(file);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("end", () => resolve(hash.digest("hex").toLowerCase()));
		stream.on("error", reject);
	});
}

function runProcess(exe, args, options = {}) {
	return new Promise((resolve) => {
		const child = spawn(exe, args, {
			cwd: options.cwd,
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"]
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				child.kill("SIGKILL");
			} catch {
				/* already gone */
			}
		}, options.timeoutMs || TRANSCRIBE_TIMEOUT_MS);
		const finish = (value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(value);
		};
		child.stdout.on("data", (chunk) => {
			if (stdout.length < MAX_TRANSIENT_BYTES) stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk) => {
			if (stderr.length < MAX_TRANSIENT_BYTES) stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			finish({ code: -1, stdout, stderr: stderr + "\n" + (error?.message || String(error)), timedOut });
		});
		child.on("close", (code) => finish({ code, stdout, stderr, timedOut }));
	});
}

// ── model validation probe ──────────────────────────────────────────────────
// Header inspection is cheap but cannot prove that a legacy GGML file is a
// Whisper ASR model this runtime can load. The authoritative check is running
// the bundled whisper-cli on half a second of silence. Results are cached per
// path/size/mtime for this host process.

const PROBE_TIMEOUT_MS = 120_000;
const probeCache = new Map();

function probeWavBuffer() {
	const sampleRate = 16000;
	const samples = 8000;
	const dataBytes = samples * 2;
	const buf = Buffer.alloc(44 + dataBytes);
	buf.write("RIFF", 0, "ascii");
	buf.writeUInt32LE(36 + dataBytes, 4);
	buf.write("WAVE", 8, "ascii");
	buf.write("fmt ", 12, "ascii");
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20);
	buf.writeUInt16LE(1, 22);
	buf.writeUInt32LE(sampleRate, 24);
	buf.writeUInt32LE(sampleRate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write("data", 36, "ascii");
	buf.writeUInt32LE(dataBytes, 40);
	return buf;
}

function probeFailureDetail(result) {
	const source = result.stderr || result.stdout || "";
	const detail = tailText(source, 300);
	if (result.timedOut) return ("验证超时（" + Math.round(PROBE_TIMEOUT_MS / 1000) + " 秒）" + (detail ? "：" + detail : ""));
	return detail || ("whisper-cli 退出码 " + result.code);
}

async function runModelProbe(modelFile) {
	const runtime = activeRuntime();
	if (!runtime) return { ok: false, reason: "runtime-missing" };
	const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-voice-probe-"));
	const wavPath = path.join(dir, "silence.wav");
	try {
		await writeFile(wavPath, probeWavBuffer());
		const attempt = async (rt, noGpu) => {
			const args = ["-m", modelFile, "-f", wavPath, "-np", "-nt", "-t", "4"];
			if (noGpu) args.push("-ng");
			return runProcess(rt.exe, args, { cwd: rt.dir, timeoutMs: PROBE_TIMEOUT_MS });
		};
		const primary = await attempt(runtime, runtime.kind !== "cuda");
		if (!primary.timedOut && primary.code === 0) return { ok: true, runtime: runtime.kind };
		let detail = probeFailureDetail(primary);
		// A valid model may be too large for CUDA. Confirm with the CPU build
		// before declaring the file unusable.
		if (runtime.kind === "cuda") {
			const cpu = resolveRuntime("cpu");
			if (cpu) {
				const fallback = await attempt(cpu, true);
				if (!fallback.timedOut && fallback.code === 0) return { ok: true, runtime: "cpu" };
				detail = probeFailureDetail(fallback) || detail;
			}
		}
		return { ok: false, reason: "runtime-rejected", detail };
	} finally {
		try { await rm(dir, { recursive: true, force: true }); } catch { /* ignore */ }
	}
}

function peekModelProbe(modelFile) {
	const resolved = path.resolve(modelFile);
	if (server && !server.exited && path.resolve(server.modelPath) === resolved) {
		return { ok: true, runtime: server.runtime.kind, source: "running-server" };
	}
	let info;
	try { info = statSync(resolved); } catch { return null; }
	const entry = probeCache.get(resolved);
	return entry && entry.signature === info.size + ":" + info.mtimeMs ? entry.result : null;
}

export function peekCachedModelCheck(modelFile) {
	return peekModelProbe(modelFile);
}

export async function probeModelFile(modelFile) {
	const resolved = path.resolve(modelFile);
	let info;
	try { info = statSync(resolved); } catch { return { ok: false, reason: "missing" }; }
	if (!info.isFile() || info.size <= 1024 * 1024) return { ok: false, reason: "too-small" };
	if (server && !server.exited && path.resolve(server.modelPath) === resolved) {
		return { ok: true, runtime: server.runtime.kind, source: "running-server" };
	}
	const inspection = inspectModelFile(resolved);
	if (!inspection.ok) return inspection;
	const signature = info.size + ":" + info.mtimeMs;
	const cached = probeCache.get(resolved);
	if (cached && cached.signature === signature) return cached.promise;
	const entry = { signature, promise: null, result: null };
	entry.promise = (async () => {
		let result;
		try {
			result = await runModelProbe(resolved);
		} catch (error) {
			result = { ok: false, reason: "probe-failed", detail: error?.message || String(error) };
		}
		entry.result = result;
		if (result.reason === "runtime-missing" && probeCache.get(resolved) === entry) {
			probeCache.delete(resolved);
		}
		return result;
	})();
	probeCache.set(resolved, entry);
	return entry.promise;
}

export function forgetModelProbe(modelFile) {
	probeCache.delete(path.resolve(modelFile));
}

export function isTranscribing() {
	return pending > 0;
}

export async function stopServerForModel(modelFile) {
	const resolved = path.resolve(modelFile);
	const current = server;
	if (!current || current.exited || path.resolve(current.modelPath) !== resolved) return false;
	const child = current.child;
	stopServer();
	if (current.exited || child.exitCode !== null) return true;
	await new Promise((resolve) => {
		let done = false;
		const finish = () => { if (done) return; done = true; resolve(); };
		child.once("exit", finish);
		const timer = setTimeout(finish, 2500);
		if (typeof timer.unref === "function") timer.unref();
	});
	return true;
}

async function downloadWithUrls(dest, urls, expectedSize, expectedSha256, label) {
	const part = dest + ".part";
	await mkdir(path.dirname(dest), { recursive: true });
	let start = 0;
	try {
		const info = await stat(part);
		start = info.isFile() ? info.size : 0;
	} catch {
		start = 0;
	}
	if (expectedSize > 0 && start >= expectedSize) {
		// A previous run may have finished writing the part file before renaming.
		if (start === expectedSize) {
			await renameWithReplace(part, dest);
			if (expectedSha256) {
				const digest = await sha256File(dest);
				if (digest !== expectedSha256.toLowerCase()) {
					await rm(dest, { force: true });
					start = 0;
				}
			}
		} else {
			await rm(part, { force: true });
			start = 0;
		}
	}
	let lastError = null;
	for (const url of urls) {
		try {
			let offset = start;
			let response = null;
			while (true) {
				const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};
				response = await fetch(url, {
					headers,
					redirect: "follow",
					signal: AbortSignal.timeout(PREPARE_TIMEOUT_MS)
				});
				if (response.status === 416 && expectedSize > 0 && offset >= expectedSize) {
					await renameWithReplace(part, dest);
					if (expectedSha256) {
						const digest = await sha256File(dest);
						if (digest !== expectedSha256.toLowerCase()) {
							await rm(dest, { force: true });
							throw new Error("下载校验失败");
						}
					}
					return;
				}
				if (response.status === 200 || response.status === 206) break;
				if (response.status === 404) throw new Error("HTTP 404");
				throw new Error("HTTP " + response.status);
			}
			const resumed = response.status === 206 && offset > 0;
			if (!resumed) offset = 0;
			const total = expectedSize > 0
				? expectedSize
				: offset + (Number(response.headers.get("content-length")) || 0);
			if (!response.body) throw new Error("empty response body");
			const file = await open(part, resumed ? "a" : "w");
			let done = offset;
			let lastUpdate = 0;
			try {
				for await (const chunk of Readable.fromWeb(response.body)) {
					await file.write(chunk);
					done += chunk.length;
					const now = Date.now();
					if (now - lastUpdate > 200 || done === total) {
						lastUpdate = now;
						setPrepare({
							phase: "downloading",
							step: `下载 ${label}`,
							done,
							total
						});
					}
				}
			} finally {
				await file.close();
			}
			if (expectedSize > 0 && done < expectedSize) {
				// Some CDNs end a range response early; keep the part and retry.
				offset = done;
				if (offset >= expectedSize) break;
				continue;
			}
			if (expectedSize > 0 && done !== expectedSize) throw new Error(`下载大小不符（${done}/${expectedSize}）`);
			if (expectedSha256) {
				setPrepare({ phase: "verifying", step: `校验 ${label}` });
				const digest = await sha256File(part);
				if (digest !== expectedSha256.toLowerCase()) {
					await rm(part, { force: true });
					throw new Error("下载校验失败");
				}
			}
			await renameWithReplace(part, dest);
			return;
		} catch (error) {
			lastError = error;
			try {
				const info = await stat(part);
				start = info.isFile() ? info.size : 0;
			} catch {
				start = 0;
			}
			if (start > (expectedSize || Number.MAX_SAFE_INTEGER)) start = 0;
		}
	}
	throw new VoiceError("prepare-failed", `${label} 下载失败：${lastError?.message || "网络错误"}`);
}

async function renameWithReplace(from, to) {
	try {
		await rename(from, to);
	} catch {
		await rm(to, { force: true });
		await rename(from, to);
	}
}

async function ensureModel() {
	const active = resolveActiveModel();
	if (active.present) return;
	if (process.env.DSH_VOICE_LOCAL_MODEL) {
		throw new VoiceError("model-missing", "DSH_VOICE_LOCAL_MODEL 指向的模型不存在：" + active.path);
	}
	const file = defaultModelPath();
	await downloadWithUrls(
		file,
		MODEL_URLS,
		MODEL_SIZE,
		MODEL_SHA256,
		"Whisper large-v3 Q5 模型（约 1.0 GB）"
	);
}

function findRuntime(kind) {
	return resolveRuntime(kind);
}

async function ensureRuntime(kind) {
	if (process.env.DSH_VOICE_LOCAL_RUNTIME_DIR) {
		if (findRuntime("custom")) return;
		throw new VoiceError("runtime-missing", "DSH_VOICE_LOCAL_RUNTIME_DIR 中没有 whisper-cli");
	}
	if (findRuntime(kind)) return;
	const spec = RUNTIMES[kind];
	const downloads = path.join(voiceLocalRoot(), "downloads");
	const zip = path.join(downloads, spec.zipName);
	const dir = runtimeDir(kind);
	if (!existsSync(zip) || (() => {
		try {
			return statSync(zip).size !== spec.size;
		} catch {
			return true;
		}
	})()) {
		await downloadWithUrls(zip, [spec.url], spec.size, spec.sha256, `Whisper.cpp ${spec.label} 运行时（${(spec.size / 1024 / 1024).toFixed(0)} MB）`);
	} else {
		const digest = await sha256File(zip);
		if (digest !== spec.sha256.toLowerCase()) {
			await rm(zip, { force: true });
			await downloadWithUrls(zip, [spec.url], spec.size, spec.sha256, `Whisper.cpp ${spec.label} 运行时`);
		}
	}
	setPrepare({ phase: "extracting", step: `解压 ${spec.label} 运行时`, done: 0, total: 0 });
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	const result = await runProcess("tar", ["-xf", zip, "-C", dir], {
		timeoutMs: 300_000
	});
	if (result.code !== 0) {
		throw new VoiceError("prepare-failed", `解压运行时失败：${(result.stderr || result.stdout || "tar error").trim().slice(0, 300)}`);
	}
	await rm(zip, { force: true });
	if (!findRuntime(kind)) {
		throw new VoiceError("prepare-failed", "运行时解压后没有找到 whisper-cli");
	}
}

/**
 * Download the model and runtimes needed for local transcription. Idempotent;
 * returns the shared state immediately.
 */
export function startPrepare() {
	if (preparePromise) return getPrepareState();
	prepareState = { phase: "checking", step: "检查本地组件", done: 0, total: 0, error: null, warning: null };
	const previous = prepareState;
	preparePromise = (async () => {
		const warnings = [];
		try {
			await ensureModel();
			if (hasNvidiaGpu()) {
				try {
					await ensureRuntime("cuda");
				} catch (error) {
					warnings.push("CUDA 运行时不可用，将使用 CPU：" + (error?.message || String(error)));
				}
			}
			try {
				await ensureRuntime("cpu");
			} catch (error) {
				if (!findRuntime("cuda")) throw error;
				warnings.push("CPU 备用运行时不可用：" + (error?.message || String(error)));
			}
			if (!activeRuntime()) throw new VoiceError("prepare-failed", "没有可用的 whisper.cpp 运行时");
			prepareState = {
				...previous,
				phase: "ready",
				step: "语音输入组件已就绪",
				done: prepareState.total,
				total: prepareState.total,
				error: null,
				warning: warnings.length > 0 ? warnings.join("；") : null
			};
		} catch (error) {
			prepareState = {
				...previous,
				phase: "error",
				step: prepareState.step,
				error: error?.message || String(error)
			};
			throw error;
		} finally {
			preparePromise = null;
		}
	})();
	preparePromise.catch(() => {
		/* state carries the failure */
	});
	return getPrepareState();
}

function normalizeText(text) {
	let out = String(text || "").replace(/\r\n?/g, "\n");
	out = out.replace(/\[(?:BLANK_AUDIO|BLANK|SILENCE| Silence )\]/gi, " ");
	out = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
	// Whisper sometimes separates CJK characters with spaces; collapse those.
	out = out.replace(/([\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])[ \t]+(?=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])/g, "$1");
	out = out.replace(/([\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])[ \t]+(?=[，。！？、；：」』）》】])/g, "$1");
	out = out.replace(/([，。！？、；：」』）》】])[ \t]+/g, "$1");
	return out.trim();
}

function inspectWav(buffer) {
	if (!Buffer.isBuffer(buffer) || buffer.length < 44) {
		throw new VoiceError("bad-audio", "音频数据为空或过短");
	}
	if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
		throw new VoiceError("bad-audio", "音频不是 WAV 格式");
	}
	let pos = 12;
	let format = null;
	while (pos + 8 <= buffer.length) {
		const id = buffer.toString("ascii", pos, pos + 4);
		const size = buffer.readUInt32LE(pos + 4);
		if (id === "fmt " && size >= 16 && pos + 8 + 16 <= buffer.length) {
			format = {
				audioFormat: buffer.readUInt16LE(pos + 8),
				channels: buffer.readUInt16LE(pos + 10),
				sampleRate: buffer.readUInt32LE(pos + 12),
				bitsPerSample: buffer.readUInt16LE(pos + 22)
			};
			break;
		}
		pos += 8 + size + (size & 1);
	}
	if (!format) throw new VoiceError("bad-audio", "WAV 缺少 fmt 块");
	if (format.sampleRate !== 16000 || format.channels !== 1 || format.bitsPerSample !== 16) {
		throw new VoiceError("bad-audio", `音频必须是 16 kHz 单声道 16-bit WAV（收到 ${format.sampleRate} Hz / ${format.channels} 声道 / ${format.bitsPerSample}-bit）`);
	}
	return format;
}

function argsForWhisper(runtimeExe, wavPath, prefix, language) {
	const threads = Math.max(4, Math.min(12, os.cpus()?.length || 8));
	return [
		"-m", modelPath(),
		"-f", wavPath,
		"-l", language || "auto",
		"-otxt",
		"-of", prefix,
		"-nt",
		"-np",
		"-bs", "5",
		"-bo", "5",
		"-sns",
		"-t", String(threads)
	];
}

async function runWhisper(runtime, wavPath, prefix, language) {
	const args = argsForWhisper(runtime.exe, wavPath, prefix, language);
	const result = await runProcess(runtime.exe, args, {
		cwd: runtime.dir,
		timeoutMs: TRANSCRIBE_TIMEOUT_MS
	});
	if (result.timedOut) {
		return { ...result, error: new VoiceError("transcribe-timeout", "本地识别超时") };
	}
	if (result.code !== 0) {
		const detail = (result.stderr || result.stdout || "").trim().split(/\r?\n/).slice(-4).join(" ");
		return {
			...result,
			error: new VoiceError("transcribe-failed", "whisper-cli 失败（退出码 " + result.code + "）" + (detail ? "：" + detail.slice(0, 300) : ""))
		};
	}
	let text = "";
	try {
		text = await readFile(prefix + ".txt", "utf8");
	} catch {
		// Very old builds may not emit the txt file; fall back to stdout.
		text = result.stdout;
	}
	return { ...result, text: normalizeText(text) };
}

// ── persistent whisper-server ────────────────────────────────────────────────
// Starting whisper-cli per utterance reloads the ~1 GB model every time (about
// 2 s even on CUDA, 20 s+ on CPU). whisper-server keeps the model warm, so a
// request only pays inference time.

let server = null;
let serverStarting = null;
let exitHookInstalled = false;

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.unref();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const port = probe.address().port;
			probe.close(() => resolve(port));
		});
	});
}

function tailText(value, max = 600) {
	const text = String(value || "").trim();
	const lines = text.split(/\r?\n/).filter(Boolean);
	const tail = lines.slice(-4).join(" ");
	return tail.length > max ? tail.slice(0, max) + "…" : tail;
}

function serverExeFor(runtime) {
	const name = process.platform === "win32" ? "whisper-server.exe" : "whisper-server";
	return path.join(runtime.dir, name);
}

async function startServerForRuntime(runtime, modelFile) {
	const exe = serverExeFor(runtime);
	if (!existsSync(exe)) {
		throw new VoiceError("transcribe-failed", "运行时中没有 whisper-server，无法常驻加载模型");
	}
	const port = await getFreePort();
	const threads = Math.max(4, Math.min(12, os.cpus()?.length || 8));
	const args = [
		"-m", modelFile,
		"-l", "auto",
		"-t", String(threads),
		"-bs", "5",
		"-bo", "5",
		"-sns",
		"-nt",
		"--host", "127.0.0.1",
		"--port", String(port)
	];
	const child = spawn(exe, args, {
		cwd: runtime.dir,
		windowsHide: true,
		stdio: ["ignore", "ignore", "pipe"]
	});
	const state = {
		child,
		runtime,
		modelPath: modelFile,
		port,
		url: "http://127.0.0.1:" + port,
		stderr: "",
		exited: false,
		exitCode: null
	};
	child.stderr.on("data", (chunk) => {
		state.stderr = (state.stderr + chunk.toString("utf8")).slice(-8192);
	});
	child.on("error", (error) => {
		state.exited = true;
		state.stderr = (state.stderr + "\n" + (error?.message || String(error))).slice(-8192);
	});
	child.on("exit", (code) => {
		state.exited = true;
		state.exitCode = code;
		if (server === state) server = null;
	});
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		if (state.exited) {
			throw new VoiceError("transcribe-failed", "whisper-server 启动失败：" + (tailText(state.stderr) || "进程提前退出"));
		}
		try {
			const response = await fetch(state.url + "/", { signal: AbortSignal.timeout(1200) });
			if (response.status < 500) return state;
		} catch {
			/* still loading the model */
		}
		await sleep(150);
	}
	try { child.kill("SIGKILL"); } catch { /* already gone */ }
	throw new VoiceError("transcribe-timeout", "whisper-server 启动超时");
}

function ensureExitHook() {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.once("exit", () => {
		try {
			if (server && !server.exited) server.child.kill();
		} catch { /* ignore */ }
	});
}

async function ensureServer() {
	const active = resolveActiveModel();
	if (server && !server.exited) {
		if (server.modelPath === active.path) return server;
		// The user selected a different model: unload the old one before the
		// next transcription so the new selection is actually used.
		stopServer();
	}
	if (serverStarting) return serverStarting;
	serverStarting = (async () => {
		const runtime = activeRuntime();
		if (!runtime || !active.present) {
			throw new VoiceError("not-ready", "语音输入组件未就绪，请在 设置 → 语音输入 中点击“下载并准备”");
		}
		const validation = await probeModelFile(active.path);
		if (!validation.ok) {
			throw new VoiceError(
				validation.reason === "runtime-missing" ? "runtime-missing" : "invalid-model",
				describeModelIssue(active.file, validation)
			);
		}
		const modelFile = active.path;
		const candidates = [runtime];
		const cpu = resolveRuntime("cpu");
		if (runtime.kind === "cuda" && cpu) candidates.push(cpu);
		const cuda = resolveRuntime("cuda");
		if (runtime.kind !== "cuda" && hasNvidiaGpu() && cuda) candidates.push(cuda);
		let lastError = null;
		for (const candidate of candidates) {
			try {
				const started = await startServerForRuntime(candidate, modelFile);
				server = started;
				return started;
			} catch (error) {
				lastError = error;
			}
		}
		throw lastError || new VoiceError("transcribe-failed", "无法启动 whisper-server");
	})().finally(() => {
		serverStarting = null;
	});
	ensureExitHook();
	return serverStarting;
}

async function requestServer(state, wavBuffer, language) {
	if (typeof FormData === "undefined" || typeof Blob === "undefined") {
		throw new VoiceError("transcribe-failed", "当前 Node 版本不支持 FormData/Blob");
	}
	const form = new FormData();
	form.append("file", new Blob([wavBuffer], { type: "audio/wav" }), "audio.wav");
	form.append("response_format", "json");
	if (language && language !== "auto") form.append("language", language);
	const response = await fetch(state.url + "/inference", {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)
	});
	const raw = await response.text();
	let parsed = null;
	try { parsed = JSON.parse(raw); } catch { /* non-JSON error page */ }
	if (!response.ok) {
		const detail = parsed && typeof parsed.error === "string" ? parsed.error : tailText(raw);
		throw new VoiceError("transcribe-failed", "whisper-server 失败（HTTP " + response.status + "）" + (detail ? "：" + detail : ""));
	}
	const text = parsed && typeof parsed.text === "string" ? parsed.text : raw;
	return {
		text: normalizeText(text),
		language: language === "auto" ? null : language,
		runtime: state.runtime.kind
	};
}

async function transcribeViaServer(wavBuffer, language) {
	const started = Date.now();
	let lastError = null;
	for (let attempt = 0; attempt < 2; attempt++) {
		let state = null;
		try {
			state = await ensureServer();
			const result = await requestServer(state, wavBuffer, language);
			return { ...result, elapsedMs: Date.now() - started };
		} catch (error) {
			lastError = error;
			if (state && (state.exited || state.child.exitCode !== null)) {
				if (server === state) server = null;
				continue;
			}
			throw error;
		}
	}
	throw lastError || new VoiceError("transcribe-failed", "本地识别失败");
}

async function transcribeCliFallback(wavBuffer, language, runtime) {
	const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-voice-local-"));
	const wavPath = path.join(dir, "input.wav");
	const prefix = path.join(dir, "result");
	try {
		await writeFile(wavPath, wavBuffer);
		const started = Date.now();
		let used = runtime;
		let result = await runWhisper(used, wavPath, prefix, language);
		if (result.error && runtime.kind === "cuda") {
			const cpu = resolveRuntime("cpu");
			if (cpu) {
				used = cpu;
				result = await runWhisper(cpu, wavPath, prefix, language);
			}
		}
		if (result.error) throw result.error;
		return {
			text: result.text || "",
			language: language === "auto" ? null : language,
			runtime: used.kind,
			elapsedMs: Date.now() - started
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function transcribeWavInternal(wavBuffer, options = {}) {
	const runtime = activeRuntime();
	if (!runtime || !modelPresent()) {
		throw new VoiceError("not-ready", "语音输入组件未就绪，请在 设置 → 语音输入 中点击“下载并准备”");
	}
	inspectWav(wavBuffer);
	const language = typeof options.language === "string" && /^(auto|[a-z]{2,3})$/i.test(options.language)
		? options.language.toLowerCase()
		: "auto";
	try {
		return await transcribeViaServer(wavBuffer, language);
	} catch (serverError) {
		if (serverError instanceof VoiceError && (serverError.code === "not-ready" || serverError.code === "runtime-missing" || serverError.code === "invalid-model")) throw serverError;
		// Last-resort path: if whisper-server is unavailable, use whisper-cli once.
		try {
			return await transcribeCliFallback(wavBuffer, language, runtime);
		} catch (cliError) {
			if (cliError instanceof VoiceError) throw cliError;
			throw serverError;
		}
	}
}

let idleTimer = null;
const SERVER_IDLE_MS = 10 * 60_000;

function clearIdleTimer() {
	if (idleTimer !== null) {
		clearTimeout(idleTimer);
		idleTimer = null;
	}
}

function scheduleIdleStop() {
	clearIdleTimer();
	if (!server) return;
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (pending === 0) stopServer();
	}, SERVER_IDLE_MS);
	if (typeof idleTimer.unref === "function") idleTimer.unref();
}

export function stopServer() {
	clearIdleTimer();
	const current = server;
	server = null;
	if (current && !current.exited) {
		try { current.child.kill(); } catch { /* ignore */ }
	}
}

export function serverStatus() {
	return server && !server.exited
		? { running: true, runtime: server.runtime.kind, port: server.port }
		: { running: false, runtime: null, port: null };
}

let queue = Promise.resolve();
let pending = 0;

/**
 * Serialize transcriptions (the GPU/model handle is not concurrency-safe and
 * voice input is one-at-a-time anyway).
 */
export function transcribeWav(wavBuffer, options = {}) {
	if (pending >= 2) {
		return Promise.reject(new VoiceError("busy", "本地识别正忙，请稍后重试"));
	}
	clearIdleTimer();
	pending++;
	const task = queue.then(() => transcribeWavInternal(wavBuffer, options));
	queue = task.catch(() => undefined);
	return task.finally(() => {
		pending--;
		if (pending === 0) scheduleIdleStop();
	});
}

export function cleanupTempOnExit() {
	stopServer();
}
