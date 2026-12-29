import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply } from "../lib/index.js";
import { DEFAULT_MODEL_FILE } from "../lib/settings.js";

const OLD_HOME = process.env.DSH_HOME;
const OLD_MODEL = process.env.DSH_VOICE_LOCAL_MODEL;

function fakeGguf(architecture, name) {
	const u32 = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
	const u64 = (value) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; };
	const str = (value) => { const b = Buffer.from(value, "utf8"); return Buffer.concat([u64(b.length), b]); };
	const kv = (key, value) => Buffer.concat([str(key), u32(8), str(value)]);
	const metadata = Buffer.concat([Buffer.from("GGUF", "latin1"), u32(3), u64(0), u64(2), kv("general.architecture", architecture), kv("general.name", name)]);
	return Buffer.concat([metadata, Buffer.alloc(1024 * 1024 + 64 - metadata.length)]);
}

test("host routes list, import and persist model selection over real HTTP", async () => {
	const home = mkdtempSync(path.join(os.tmpdir(), "dsh-voice-http-test-"));
	process.env.DSH_HOME = home;
	delete process.env.DSH_VOICE_LOCAL_MODEL;
	const models = path.join(home, "voice-local", "models");
	mkdirSync(models, { recursive: true });
	const modelBytes = Buffer.alloc(1024 * 1024 + 64);
	modelBytes.write("lmgg", 0, "latin1");
	writeFileSync(path.join(models, DEFAULT_MODEL_FILE), modelBytes);

	let handler = null;
	const cleanups = [];
	const ctx = {
		webStartup: { trustedHosts: [], host: "127.0.0.1", tls: false },
		webServer: {
			register(route) {
				assert.equal(route.kind, "prefix");
				assert.equal(route.path, "/voice-local");
				handler = route.handler;
				return () => { handler = null; };
			}
		},
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === "function") cleanups.push(dispose);
		}
	};
	apply(ctx);
	assert.equal(typeof handler, "function");
	const server = http.createServer((req, res) => {
		Promise.resolve(handler(req, res)).catch((error) => {
			res.statusCode = 500;
			res.end(String(error));
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const base = "http://127.0.0.1:" + server.address().port + "/voice-local";
	try {
		let response = await fetch(base + "/models");
		assert.equal(response.status, 200);
		let body = await response.json();
		assert.equal(body.ok, true);
		assert.deepEqual(body.models.map((model) => model.file), [DEFAULT_MODEL_FILE]);
		assert.equal(body.models[0].valid, null); // no fake runtime installed in this HTTP fixture
		assert.equal(body.models[0].reason, "runtime-missing");
		assert.equal(body.envOverride, false);

		response = await fetch(base + "/models/import?name=" + encodeURIComponent("ggml-turbo.gguf"), {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: modelBytes
		});
		assert.equal(response.status, 201);
		body = await response.json();
		assert.equal(body.ok, true);
		assert.equal(body.model.file, "ggml-turbo.gguf");
		assert.equal(body.model.displayName, "turbo");
		assert.equal(readdirSync(models).includes("ggml-turbo.gguf"), true);

		response = await fetch(base + "/models/import?name=" + encodeURIComponent("new-translator.gguf"), {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: fakeGguf("hunyuan-dense", "Hy-MT3")
		});
		assert.equal(response.status, 400);
		body = await response.json();
		assert.equal(body.error.code, "invalid-model");
		assert.match(body.error.message, /hunyuan-dense/);
		assert.equal(readdirSync(models).includes("new-translator.gguf"), false);

		response = await fetch(base + "/models/import?name=" + encodeURIComponent("ggml-turbo.gguf"), {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: modelBytes
		});
		assert.equal(response.status, 409);
		body = await response.json();
		assert.equal(body.error.code, "model-exists");

		response = await fetch(base + "/models/import?name=" + encodeURIComponent("../escape.bin"), {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: modelBytes
		});
		assert.equal(response.status, 400);
		body = await response.json();
		assert.equal(body.error.code, "bad-model-name");

		const invalidName = "Qwen3-ASR-1.7B.Q6_K.gguf";
		writeFileSync(path.join(models, invalidName), fakeGguf("qwen3vl", "Qwen3 ASR 1.7B"));
		response = await fetch(base + "/models");
		body = await response.json();
		const invalidEntry = body.models.find((model) => model.file === invalidName);
		assert.equal(invalidEntry.valid, false);
		assert.equal(invalidEntry.reason, "unsupported-architecture");
		assert.equal(invalidEntry.architecture, "qwen3vl");

		response = await fetch(base + "/settings", { method: "GET" });
		const settings = (await response.json()).settings;
		assert.equal(settings.model, DEFAULT_MODEL_FILE);
		settings.model = "ggml-turbo.gguf";
		response = await fetch(base + "/settings", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ settings })
		});
		assert.equal(response.status, 200);
		body = await response.json();
		assert.equal(body.settings.model, "ggml-turbo.gguf");

		response = await fetch(base + "/models");
		body = await response.json();
		assert.equal(body.selected, "ggml-turbo.gguf");
		assert.equal(body.effective, "ggml-turbo.gguf");
		assert.equal(body.models.length, 3);

		response = await fetch(base + "/models?name=" + encodeURIComponent(invalidName), { method: "DELETE" });
		assert.equal(response.status, 200);
		body = await response.json();
		assert.equal(body.deleted, invalidName);
		assert.equal(body.switchedToDefault, false);
		assert.equal(readdirSync(models).includes(invalidName), false);

		response = await fetch(base + "/models?name=" + encodeURIComponent("ggml-turbo.gguf"), { method: "DELETE" });
		assert.equal(response.status, 200);
		body = await response.json();
		assert.equal(body.deleted, "ggml-turbo.gguf");
		assert.equal(body.switchedToDefault, true);
		assert.equal(body.settings.model, DEFAULT_MODEL_FILE);
		assert.equal(readdirSync(models).includes("ggml-turbo.gguf"), false);

		response = await fetch(base + "/models?name=" + encodeURIComponent(DEFAULT_MODEL_FILE), { method: "DELETE" });
		assert.equal(response.status, 400);
		body = await response.json();
		assert.equal(body.error.code, "protected-model");

		response = await fetch(base + "/models?name=" + encodeURIComponent("not-there.bin"), { method: "DELETE" });
		assert.equal(response.status, 404);
		body = await response.json();
		assert.equal(body.error.code, "model-not-found");

		response = await fetch(base + "/settings");
		body = await response.json();
		assert.equal(body.settings.model, DEFAULT_MODEL_FILE);
	} finally {
		await new Promise((resolve) => server.close(resolve));
		for (const dispose of cleanups.reverse()) {
			try { dispose(); } catch { /* ignore */ }
		}
		if (OLD_HOME === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = OLD_HOME;
		if (OLD_MODEL === undefined) delete process.env.DSH_VOICE_LOCAL_MODEL;
		else process.env.DSH_VOICE_LOCAL_MODEL = OLD_MODEL;
		rmSync(home, { recursive: true, force: true });
	}
});
