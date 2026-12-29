// SPDX-License-Identifier: MIT
// dsh-local-voice — host half.
//
// Routes under /voice-local (all fenced to same-origin / loopback):
//   GET  /voice-local/status      model/runtime readiness + prepare progress
//   GET  /voice-local/settings    persisted voice preferences + selected model
//   PUT  /voice-local/settings    replace the persisted settings
//   GET  /voice-local/models      managed whisper.cpp models + current selection
//   POST /voice-local/models/import?name=...  stream a local model file into models/
//   DELETE /voice-local/models?name=...       remove an imported model
//   POST /voice-local/prepare     download the model/runtime once
//   POST /voice-local/transcribe  { audio: base64 WAV } -> { text, ... }
//
// Audio is written to a temp file, transcribed by a local whisper.cpp process,
// and immediately deleted. Nothing is uploaded to any remote service.

import { rm } from "node:fs/promises";
import nodePath from "node:path";
import {
	MAX_BODY_BYTES,
	PAYLOAD_TOO_LARGE,
	buildTrustedHosts,
	isTrustedApiRequest,
	readJsonBody,
	safeMessage,
	writeJson
} from "./host-utils.js";
import {
	VoiceError,
	forgetModelProbe,
	getStatus,
	isTranscribing,
	probeModelFile,
	startPrepare,
	stopServerForModel,
	stopServer,
	transcribeWav
} from "./asr.js";
import { describeModelIssue, importModelFromRequest, listModels, modelsDir, ModelError, removeModelFile } from "./models.js";
import { DEFAULT_MODEL_FILE, isModelFileName, normalizeSettings, readSettings, writeSettings } from "./settings.js";

export const name = "dsh-local-voice";
export const inject = ["webServer", "webStartup"];

const API_PREFIX = "/voice-local";

function pathOf(req) {
	try {
		return new URL(req.url || "/", "http://127.0.0.1").pathname;
	} catch {
		return "/";
	}
}

function errorPayload(error) {
	if (error instanceof ModelError) {
		return { status: Number.isInteger(error.status) ? error.status : 500, body: { ok: false, error: { code: error.code, message: error.message } } };
	}
	if (error instanceof VoiceError) {
		const status = error.code === "not-ready" || error.code === "model-missing" || error.code === "runtime-missing"
			? 409
			: error.code === "invalid-model"
				? 422
			: error.code === "busy"
				? 429
				: error.code === "bad-audio"
					? 400
					: 500;
		return { status, body: { ok: false, error: { code: error.code, message: error.message } } };
	}
	const message = safeMessage(error?.message || "内部错误");
	return { status: 500, body: { ok: false, error: { code: "internal", message } } };
}

async function handleApi(req, res) {
	const path = pathOf(req);
	const method = (req.method || "GET").toUpperCase();

	if (path === API_PREFIX + "/status" && method === "GET") {
		writeJson(res, 200, { ok: true, status: getStatus() });
		return;
	}

	if (path === API_PREFIX + "/models" && method === "GET") {
		const listing = listModels();
		const models = [];
		for (const model of listing.models) {
			const check = await probeModelFile(nodePath.join(modelsDir(), model.file));
			models.push({
				...model,
				valid: check.ok ? true : check.reason === "runtime-missing" ? null : false,
				reason: check.ok ? null : check.reason || "invalid",
				architecture: check.architecture || null,
				detail: check.ok ? null : check.detail || null
			});
		}
		writeJson(res, 200, { ok: true, ...listing, models });
		return;
	}

	if (path === API_PREFIX + "/models/import" && method === "POST") {
		const name = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("name") || "";
		const model = await importModelFromRequest(req, name);
		const filePath = nodePath.join(modelsDir(), model.file);
		const check = await probeModelFile(filePath);
		if (!check.ok && check.reason !== "runtime-missing") {
			// Do not leave a freshly imported non-Whisper file in the list.
			try { await rm(filePath, { force: true }); } catch { /* ignore */ }
			forgetModelProbe(filePath);
			throw new ModelError("invalid-model", describeModelIssue(model.file, check), 400);
		}
		writeJson(res, 201, {
			ok: true,
			model: {
				...model,
				valid: check.ok ? true : null,
				reason: check.ok ? null : check.reason || null,
				architecture: check.architecture || null
			}
		});
		return;
	}

	if (path === API_PREFIX + "/models" && method === "DELETE") {
		const name = new URL(req.url || "/", "http://127.0.0.1").searchParams.get("name") || "";
		const targetPath = isModelFileName(name) ? nodePath.join(modelsDir(), name) : null;
		if (targetPath && name !== DEFAULT_MODEL_FILE) {
			if (isTranscribing()) {
				throw new ModelError("busy", "正在进行语音识别，请稍后再删除模型", 409);
			}
			await stopServerForModel(targetPath);
		}
		const removed = await removeModelFile(name);
		if (targetPath) forgetModelProbe(targetPath);
		let settings = readSettings();
		let switchedToDefault = false;
		if (settings.model === name) {
			settings = writeSettings(normalizeSettings({ ...settings, model: DEFAULT_MODEL_FILE }));
			switchedToDefault = true;
		}
		writeJson(res, 200, { ok: true, deleted: removed.file, switchedToDefault, settings });
		return;
	}

	if (path === API_PREFIX + "/settings" && method === "GET") {
		writeJson(res, 200, { ok: true, settings: readSettings() });
		return;
	}

	if (path === API_PREFIX + "/settings" && (method === "PUT" || method === "POST")) {
		const payload = await readJsonBody(req, 64 * 1024);
		if (payload === PAYLOAD_TOO_LARGE) {
			writeJson(res, 413, { ok: false, error: { code: "payload-too-large", message: "请求过大" } });
			return;
		}
		if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
			writeJson(res, 400, { ok: false, error: { code: "bad-request", message: "无效的设置数据" } });
			return;
		}
		const saved = writeSettings(normalizeSettings(payload.settings ?? payload));
		writeJson(res, 200, { ok: true, settings: saved });
		return;
	}

	if (path === API_PREFIX + "/prepare" && method === "POST") {
		const state = startPrepare();
		writeJson(res, 202, { ok: true, status: getStatus(), prepare: state });
		return;
	}

	if (path === API_PREFIX + "/transcribe" && method === "POST") {
		const payload = await readJsonBody(req, MAX_BODY_BYTES);
		if (payload === PAYLOAD_TOO_LARGE) {
			writeJson(res, 413, { ok: false, error: { code: "payload-too-large", message: "音频过大" } });
			return;
		}
		if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
			writeJson(res, 400, { ok: false, error: { code: "bad-request", message: "无效的请求数据" } });
			return;
		}
		const audio = typeof payload.audio === "string" ? payload.audio : "";
		if (audio.length === 0) {
			writeJson(res, 400, { ok: false, error: { code: "bad-audio", message: "缺少音频数据" } });
			return;
		}
		let buffer;
		try {
			buffer = Buffer.from(audio, "base64");
		} catch {
			writeJson(res, 400, { ok: false, error: { code: "bad-audio", message: "音频编码无效" } });
			return;
		}
		if (buffer.length < 44) {
			writeJson(res, 400, { ok: false, error: { code: "bad-audio", message: "音频过短" } });
			return;
		}
		try {
			const result = await transcribeWav(buffer, {
				language: typeof payload.language === "string" ? payload.language : "auto"
			});
			writeJson(res, 200, { ok: true, ...result });
		} catch (error) {
			const mapped = errorPayload(error);
			writeJson(res, mapped.status, mapped.body);
		}
		return;
	}

	writeJson(res, 404, { ok: false, error: { code: "not-found", message: "未知接口" } });
}

export function apply(ctx) {
	const trustedHosts = buildTrustedHosts(ctx.webStartup.trustedHosts, (message) => {
		console.warn("[dsh-local-voice] ignoring invalid trustedHosts entry:", message);
	});
	const bindHost = ctx.webStartup.host;
	const protocol = ctx.webStartup.tls ? "https:" : "http:";

	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: API_PREFIX,
		handler: async (req, res) => {
			if (!isTrustedApiRequest(req, trustedHosts, bindHost, protocol)) {
				writeJson(res, 403, { ok: false, error: { code: "forbidden", message: "forbidden" } });
				return;
			}
			try {
				await handleApi(req, res);
			} catch (error) {
				const mapped = errorPayload(error);
				console.error("[dsh-local-voice] API request failed:", safeMessage(error?.message || String(error), 300));
				writeJson(res, mapped.status, mapped.body);
			}
		}
	}), "dsh-local-voice: API routes");

	ctx.effect(() => () => stopServer(), "dsh-local-voice: whisper server");
}
