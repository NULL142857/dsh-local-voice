// SPDX-License-Identifier: MIT
// Model discovery, selection and local import.
//
// Managed models live in %DSH_HOME%/voice-local/models. Settings only store a
// bare file name; DSH_VOICE_LOCAL_MODEL still wins as an explicit override.

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MODEL_FILE, isModelFileName, readSettings, voiceLocalRoot } from "./settings.js";

export const MIN_MODEL_BYTES = 1024 * 1024;
export const MAX_MODEL_BYTES = 16 * 1024 * 1024 * 1024;

// Legacy whisper.cpp/ggml files start with one of these four-byte magic
// values. GGUF is a generic container also used by LLMs and other model
// families, so its metadata must be checked before calling it a Whisper model.
const LEGACY_GGML_MAGICS = new Set(["lmgg", "ggml", "ggjt", "ggmf"]);
const MODEL_MAGICS = new Set([...LEGACY_GGML_MAGICS, "GGUF"]);

export class ModelError extends Error {
	constructor(code, message, status = 400) {
		super(message);
		this.name = "ModelError";
		this.code = code;
		this.status = status;
	}
}

export function modelsDir() {
	return path.join(voiceLocalRoot(), "models");
}

export function defaultModelPath() {
	return path.join(modelsDir(), DEFAULT_MODEL_FILE);
}

function inspectFile(file) {
	try {
		const info = statSync(file);
		return info.isFile() ? info : null;
	} catch {
		return null;
	}
}

export function modelPresentAt(file) {
	const info = inspectFile(file);
	return Boolean(info && info.size > MIN_MODEL_BYTES);
}

export function displayNameForFile(file) {
	const base = path.basename(String(file || ""));
	const stem = base.replace(/\.(?:bin|gguf)$/i, "").replace(/^ggml[-_]/i, "");
	return stem || base || DEFAULT_MODEL_FILE;
}

function readGgufSummary(fd, size) {
	// General metadata lives at the front of a GGUF file. 8 MiB is far more
	// than ample for general.architecture/general.name, while keeping listing
	// synchronous and bounded even for multi-gigabyte files.
	const limit = Math.min(size, 8 * 1024 * 1024);
	const buf = Buffer.allocUnsafe(limit);
	const got = readSync(fd, buf, 0, limit, 0);
	let p = 0;
	const summary = { architecture: null, name: null };
	const need = (n) => { if (n < 0 || p + n > got) throw new Error("truncated GGUF metadata"); };
	const u8 = () => { need(1); return buf[p++]; };
	const u32 = () => { need(4); const value = buf.readUInt32LE(p); p += 4; return value; };
	const u64 = () => {
		need(8);
		const value = buf.readBigUInt64LE(p);
		p += 8;
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("GGUF value too large");
		return Number(value);
	};
	const str = () => {
		const n = u64();
		need(n);
		const value = buf.toString("utf8", p, p + n);
		p += n;
		return value;
	};
	const fixedSizes = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
	function skipValue(type) {
		if (type === 8) {
			str();
			return;
		}
		if (type === 9) {
			const elementType = u32();
			const count = u64();
			if (elementType === 8) {
				for (let i = 0; i < count; i++) str();
				return;
			}
			const width = fixedSizes[elementType];
			if (!width) throw new Error("unsupported GGUF array type");
			if (count > Math.floor((got - p) / width)) throw new Error("truncated GGUF array");
			p += count * width;
			return;
		}
		const width = fixedSizes[type];
		if (!width) throw new Error("unsupported GGUF value type");
		need(width);
		p += width;
	}
	try {
		if (got < 24 || buf.toString("latin1", 0, 4) !== "GGUF") return summary;
		p = 4;
		u32(); // version
		u64(); // tensor count
		const kvCount = u64();
		if (kvCount > 1_000_000) return summary;
		for (let i = 0; i < kvCount; i++) {
			const key = str();
			const type = u32();
			if (key === "general.architecture" && type === 8) summary.architecture = str();
			else if (key === "general.name" && type === 8) summary.name = str();
			else skipValue(type);
			if (summary.architecture !== null && summary.name !== null) break;
		}
	} catch {
		/* Return whatever metadata could be read; callers still validate. */
	}
	return summary;
}

/**
 * Cheap container/architecture pre-check. Legacy GGML magic values are only
 * candidates (they still need the whisper.cpp runtime probe); GGUF metadata
 * must identify the Whisper architecture, not an LLM/translation/VL model.
 */
export function inspectModelFile(file) {
	let info;
	try {
		info = statSync(file);
	} catch {
		return { ok: false, reason: "missing" };
	}
	if (!info.isFile()) return { ok: false, reason: "missing" };
	if (info.size <= MIN_MODEL_BYTES) return { ok: false, reason: "too-small", size: info.size };
	let fd = null;
	try {
		fd = openSync(file, "r");
		const head = Buffer.alloc(4);
		if (readSync(fd, head, 0, 4, 0) !== 4) return { ok: false, reason: "invalid-format" };
		const magic = head.toString("latin1");
		if (LEGACY_GGML_MAGICS.has(magic)) return { ok: true, container: "ggml", magic };
		if (magic === "GGUF") {
			const meta = readGgufSummary(fd, info.size);
			if (meta.architecture === "whisper") {
				return { ok: true, container: "gguf", architecture: "whisper", name: meta.name || undefined };
			}
			return {
				ok: false,
				reason: "unsupported-architecture",
				container: "gguf",
				architecture: meta.architecture || null,
				name: meta.name || undefined
			};
		}
		return { ok: false, reason: "invalid-format", magic };
	} catch (error) {
		return { ok: false, reason: "invalid-format", detail: error?.message || String(error) };
	} finally {
		if (fd !== null) {
			try { closeSync(fd); } catch { /* ignore */ }
		}
	}
}

export function describeModelIssue(file, result) {
	const name = path.basename(String(file || ""));
	const reason = result && result.reason;
	if (reason === "unsupported-architecture") {
		return "模型“" + name + "”不是 whisper.cpp 可用的 Whisper 语音模型"
			+ (result.architecture ? "（检测到架构：" + result.architecture + "）" : "")
			+ "。";
	}
	if (reason === "runtime-rejected") {
		return "模型“" + name + "”无法被当前 whisper.cpp 运行时加载"
			+ (result.detail ? "：" + result.detail : "")
			+ "。";
	}
	if (reason === "runtime-missing") return "本地 whisper.cpp 运行时尚未准备，无法验证模型“" + name + "”。";
	if (reason === "too-small") return "模型“" + name + "”文件过小，不是有效的 whisper.cpp 模型。";
	if (reason === "invalid-format") return "模型“" + name + "”不是 whisper.cpp 支持的 Whisper 模型文件。";
	if (reason === "missing") return "模型文件不存在：" + name;
	return "模型“" + name + "”未通过本地语音运行时校验" + (result?.detail ? "：" + result.detail : "") + "。";
}

export async function removeModelFile(rawName) {
	const name = typeof rawName === "string" ? rawName.trim() : "";
	if (!isModelFileName(name)) {
		throw new ModelError("bad-model-name", "模型文件名无效", 400);
	}
	if (name === DEFAULT_MODEL_FILE) {
		throw new ModelError("protected-model", "默认模型不能删除", 400);
	}
	const file = path.join(modelsDir(), name);
	let info;
	try {
		info = statSync(file);
	} catch (error) {
		if (error?.code === "ENOENT") throw new ModelError("model-not-found", "模型不存在或已被删除：" + name, 404);
		throw new ModelError("delete-failed", "删除模型失败：" + (error?.message || String(error)), 500);
	}
	if (!info.isFile()) throw new ModelError("model-not-found", "模型不存在或已被删除：" + name, 404);
	try {
		await rm(file, { force: false });
	} catch (error) {
		throw new ModelError("delete-failed", "删除模型失败：" + (error?.message || String(error)), 500);
	}
	return { file: name };
}

export function resolveActiveModel() {
	const settings = readSettings();
	const envPath = process.env.DSH_VOICE_LOCAL_MODEL;
	if (typeof envPath === "string" && envPath.length > 0) {
		const info = inspectFile(envPath);
		const file = path.basename(envPath) || DEFAULT_MODEL_FILE;
		return {
			file,
			displayName: displayNameForFile(file),
			path: envPath,
			present: Boolean(info && info.size > MIN_MODEL_BYTES),
			size: info ? info.size : 0,
			envOverride: true,
			selected: settings.model,
			fallbackFrom: null,
			isDefault: false
		};
	}

	const selected = settings.model;
	const selectedPath = path.join(modelsDir(), selected);
	let chosen = selected;
	let info = inspectFile(selectedPath);
	let fallbackFrom = null;
	if (!(info && info.size > MIN_MODEL_BYTES) && selected !== DEFAULT_MODEL_FILE) {
		// A missing/deleted selection must not leave the plugin stuck: fall back
		// to the built-in default path (and let "Download & prepare" fill it).
		fallbackFrom = selected;
		chosen = DEFAULT_MODEL_FILE;
		info = inspectFile(defaultModelPath());
	}
	return {
		file: chosen,
		displayName: displayNameForFile(chosen),
		path: path.join(modelsDir(), chosen),
		present: Boolean(info && info.size > MIN_MODEL_BYTES),
		size: info ? info.size : 0,
		envOverride: false,
		selected,
		fallbackFrom,
		isDefault: chosen === DEFAULT_MODEL_FILE
	};
}

export function listModels() {
	const settings = readSettings();
	const dir = modelsDir();
	const models = [];
	try {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !isModelFileName(entry.name)) continue;
			const info = inspectFile(path.join(dir, entry.name));
			if (!info || info.size <= MIN_MODEL_BYTES) continue;
			models.push({
				file: entry.name,
				displayName: displayNameForFile(entry.name),
				size: info.size,
				isDefault: entry.name === DEFAULT_MODEL_FILE
			});
		}
	} catch (error) {
		// A missing models directory is simply an empty fresh install. Any
		// other filesystem failure must reach the UI instead of masquerading
		// as "no models".
		if (!error || error.code !== "ENOENT") {
			throw new ModelError("model-list-failed", "读取模型目录失败：" + (error?.message || String(error)), 500);
		}
	}
	models.sort((a, b) => Number(b.isDefault) - Number(a.isDefault)
		|| a.displayName.localeCompare(b.displayName, undefined, { numeric: true, sensitivity: "base" }));
	const active = resolveActiveModel();
	return {
		models,
		selected: settings.model,
		selectedPresent: models.some((model) => model.file === settings.model),
		effective: active.file,
		envOverride: active.envOverride,
		fallbackFrom: active.fallbackFrom
	};
}

function isModelHeader(header) {
	return header.length >= 4 && MODEL_MAGICS.has(header.toString("latin1"));
}

async function writeAll(handle, chunk) {
	let offset = 0;
	while (offset < chunk.length) {
		const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
		if (!bytesWritten) throw new Error("写入模型文件失败");
		offset += bytesWritten;
	}
}

/**
 * Stream an uploaded model into the managed models directory.
 * The request body is raw application/octet-stream; the file name comes from
 * ?name=. Nothing is published until size and header checks pass.
 */
export async function importModelFromRequest(req, rawName) {
	const name = typeof rawName === "string" ? rawName.trim() : "";
	if (!isModelFileName(name)) {
		throw new ModelError("bad-model-name", "模型文件名无效：只支持不带路径的 .bin 或 .gguf 文件名", 400);
	}
	const dir = modelsDir();
	await mkdir(dir, { recursive: true });
	const finalPath = path.join(dir, name);
	if (existsSync(finalPath)) {
		throw new ModelError("model-exists", "已有同名模型：" + name, 409);
	}

	const declared = Number(req.headers && req.headers["content-length"]);
	const hasLength = Number.isFinite(declared) && declared >= 0;
	if (hasLength && declared > MAX_MODEL_BYTES) {
		throw new ModelError("model-too-large", "模型文件超过 16 GB 上限", 413);
	}

	const tmp = path.join(dir, ".import-" + randomUUID() + ".part");
	let handle = null;
	let size = 0;
	let header = Buffer.alloc(0);
	let completed = false;
	try {
		handle = await open(tmp, "wx");
		for await (const rawChunk of req) {
			const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
			size += chunk.length;
			if (size > MAX_MODEL_BYTES) {
				throw new ModelError("model-too-large", "模型文件超过 16 GB 上限", 413);
			}
			if (header.length < 4) {
				header = Buffer.concat([header, chunk.subarray(0, 4 - header.length)]);
			}
			await writeAll(handle, chunk);
		}
		if (hasLength && size !== declared) {
			throw new ModelError("import-aborted", "模型导入中断：接收大小与文件大小不一致", 400);
		}
		if (size <= MIN_MODEL_BYTES) {
			throw new ModelError("model-too-small", "模型文件过小，不是有效的 whisper.cpp 模型", 400);
		}
		if (!isModelHeader(header)) {
			throw new ModelError("invalid-model", "模型文件无效：不是 whisper.cpp 支持的 GGML/GGUF 模型", 400);
		}
		await handle.sync();
		await handle.close();
		handle = null;
		if (req.aborted) throw new ModelError("import-aborted", "模型导入已中断", 400);
		if (existsSync(finalPath)) {
			throw new ModelError("model-exists", "已有同名模型：" + name, 409);
		}
		await rename(tmp, finalPath);
		completed = true;
		return { file: name, displayName: displayNameForFile(name), size };
	} catch (error) {
		if (handle) {
			try { await handle.close(); } catch { /* ignore */ }
		}
		if (error instanceof ModelError) throw error;
		if (req.aborted || error?.code === "ECONNRESET" || error?.code === "ERR_STREAM_PREMATURE_CLOSE") {
			throw new ModelError("import-aborted", "模型导入已中断", 400);
		}
		throw new ModelError("import-failed", "模型导入失败：" + (error?.message || String(error)), 500);
	} finally {
		if (!completed) {
			try { await rm(tmp, { force: true }); } catch { /* ignore */ }
		}
	}
}
