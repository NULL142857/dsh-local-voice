import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getStatus } from "../lib/asr.js";
import { writeSettings } from "../lib/settings.js";

const OLD_HOME = process.env.DSH_HOME;
const OLD_MODEL = process.env.DSH_VOICE_LOCAL_MODEL;

function fakeModel() {
	const buffer = Buffer.alloc(1024 * 1024 + 64);
	buffer.write("lmgg", 0, "latin1");
	return buffer;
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
		assert.equal(status.ready, true);
		assert.equal(status.model.name, "ggml-large-v3-q5_0.bin");
		assert.equal(status.model.displayName, "large-v3-q5_0");
		assert.equal(status.model.source, "default");
		assert.equal(status.model.fallbackFrom, null);

		writeFileSync(path.join(models, "ggml-small-q5_1.bin"), fakeModel());
		writeSettings({ model: "ggml-small-q5_1.bin" });
		status = getStatus();
		assert.equal(status.ready, true);
		assert.equal(status.model.name, "ggml-small-q5_1.bin");
		assert.equal(status.model.displayName, "small-q5_1");
		assert.equal(status.model.source, "selected");
		assert.equal(status.model.isDefault, false);
		assert.equal(status.model.expectedSize, 0);

		writeSettings({ model: "ggml-gone.bin" });
		status = getStatus();
		assert.equal(status.ready, true);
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
