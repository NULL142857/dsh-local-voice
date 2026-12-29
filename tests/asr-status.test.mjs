import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getStatus, probeModelFile } from "../lib/asr.js";
import { writeSettings } from "../lib/settings.js";

const OLD_HOME = process.env.DSH_HOME;
const OLD_MODEL = process.env.DSH_VOICE_LOCAL_MODEL;

function fakeModel() {
	const buffer = Buffer.alloc(1024 * 1024 + 64);
	buffer.write("lmgg", 0, "latin1");
	return buffer;
}

function fakeGguf(architecture, name) {
	const u32 = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
	const u64 = (value) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; };
	const str = (value) => { const b = Buffer.from(value, "utf8"); return Buffer.concat([u64(b.length), b]); };
	const kv = (key, value) => Buffer.concat([str(key), u32(8), str(value)]);
	const metadata = Buffer.concat([Buffer.from("GGUF", "latin1"), u32(3), u64(0), u64(2), kv("general.architecture", architecture), kv("general.name", name)]);
	return Buffer.concat([metadata, Buffer.alloc(1024 * 1024 + 64 - metadata.length)]);
}

test("host status reports the actually selected model name and never a hard-coded label", () => {
	const home = mkdtempSync(path.join(os.tmpdir(), "dsh-voice-status-test-"));
	const oldCuda = process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
	try {
		process.env.DSH_HOME = home;
		delete process.env.DSH_VOICE_LOCAL_MODEL;
		delete process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
		const root = path.join(home, "voice-local");
		const models = path.join(root, "models");
		const runtime = path.join(root, "runtime", "cpu");
		mkdirSync(models, { recursive: true });
		mkdirSync(runtime, { recursive: true });
		writeFileSync(path.join(models, "ggml-large-v3-q5_0.bin"), fakeModel());
		writeFileSync(path.join(runtime, "whisper-cli.exe"), "");

		let status = getStatus();
		// A plausible header alone is not "ready"; only a successful runtime
		// probe (or an already running server for the file) may turn it green.
		assert.equal(status.ready, false);
		assert.equal(status.model.validated, false);
		assert.equal(status.model.invalid, false);
		assert.equal(status.model.name, "ggml-large-v3-q5_0.bin");
		assert.equal(status.model.displayName, "large-v3-q5_0");
		assert.equal(status.model.source, "default");
		assert.equal(status.model.fallbackFrom, null);

		writeFileSync(path.join(models, "ggml-small-q5_1.bin"), fakeModel());
		writeSettings({ model: "ggml-small-q5_1.bin" });
		status = getStatus();
		assert.equal(status.ready, false);
		assert.equal(status.model.validated, false);
		assert.equal(status.model.name, "ggml-small-q5_1.bin");
		assert.equal(status.model.displayName, "small-q5_1");
		assert.equal(status.model.source, "selected");
		assert.equal(status.model.isDefault, false);
		assert.equal(status.model.expectedSize, 0);

		writeSettings({ model: "ggml-gone.bin" });
		status = getStatus();
		assert.equal(status.ready, false);
		assert.equal(status.model.validated, false);
		assert.equal(status.model.name, "ggml-large-v3-q5_0.bin");
		assert.equal(status.model.source, "fallback");
		assert.equal(status.model.fallbackFrom, "ggml-gone.bin");
	} finally {
		if (OLD_HOME === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = OLD_HOME;
		if (OLD_MODEL === undefined) delete process.env.DSH_VOICE_LOCAL_MODEL;
		else process.env.DSH_VOICE_LOCAL_MODEL = OLD_MODEL;
		if (oldCuda === undefined) delete process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
		else process.env.DSH_VOICE_LOCAL_RUNTIME_DIR = oldCuda;
		rmSync(home, { recursive: true, force: true });
	}
});

test("status marks a non-Whisper GGUF as invalid before any transcription is attempted", async () => {
	const home = mkdtempSync(path.join(os.tmpdir(), "dsh-voice-status-invalid-test-"));
	try {
		process.env.DSH_HOME = home;
		delete process.env.DSH_VOICE_LOCAL_MODEL;
		delete process.env.DSH_VOICE_LOCAL_RUNTIME_DIR;
		const root = path.join(home, "voice-local");
		const models = path.join(root, "models");
		const runtime = path.join(root, "runtime", "cpu");
		mkdirSync(models, { recursive: true });
		mkdirSync(runtime, { recursive: true });
		writeFileSync(path.join(runtime, "whisper-cli.exe"), "");
		writeFileSync(path.join(models, "ggml-large-v3-q5_0.bin"), fakeModel());
		writeFileSync(path.join(models, "Qwen3-ASR-1.7B.Q6_K.gguf"), fakeGguf("qwen3vl", "Qwen3 ASR 1.7B"));
		writeSettings({ model: "Qwen3-ASR-1.7B.Q6_K.gguf" });

		const status = getStatus();
		assert.equal(status.ready, false);
		assert.equal(status.model.invalid, true);
		assert.equal(status.model.validated, false);
		assert.equal(status.model.validation.ok, false);
		assert.equal(status.model.validation.reason, "unsupported-architecture");
		assert.equal(status.model.validation.architecture, "qwen3vl");

		const probed = await probeModelFile(path.join(models, "Qwen3-ASR-1.7B.Q6_K.gguf"));
		assert.equal(probed.ok, false);
		assert.equal(probed.reason, "unsupported-architecture");
	} finally {
		if (OLD_HOME === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = OLD_HOME;
		if (OLD_MODEL === undefined) delete process.env.DSH_VOICE_LOCAL_MODEL;
		else process.env.DSH_VOICE_LOCAL_MODEL = OLD_MODEL;
		rmSync(home, { recursive: true, force: true });
	}
});
