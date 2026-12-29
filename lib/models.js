// SPDX-License-Identifier: MIT
// Model discovery, selection and local import.
//
// Managed models live in %DSH_HOME%/voice-local/models. Settings only store a
// bare file name; DSH_VOICE_LOCAL_MODEL still wins as an explicit override.

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MODEL_FILE, isModelFileName, readSettings, voiceLocalRoot } from "./settings.js";

export const MIN_MODEL_BYTES = 1024 * 1024;
export const MAX_MODEL_BYTES = 16 * 1024 * 1024 * 1024;

// GGML ("ggml" stored little-endian as "lmgg"), GGUF, and legacy ggml magic
// values used by older whisper.cpp conversions.
const MODEL_MAGICS = new Set(["lmgg", "ggml", "ggjt", "ggmf", "GGUF"]);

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
