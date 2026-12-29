import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { DEFAULT_MODEL_FILE, readSettings, writeSettings } from "../lib/settings.js";
import {
	MIN_MODEL_BYTES,
	displayNameForFile,
	importModelFromRequest,
	listModels,
	modelsDir,
	resolveActiveModel
} from "../lib/models.js";

const OLD_HOME = process.env.DSH_HOME;
const OLD_MODEL = process.env.DSH_VOICE_LOCAL_MODEL;

function makeHome() {
	const home = mkdtempSync(path.join(os.tmpdir(), "dsh-voice-models-test-"));
	process.env.DSH_HOME = home;
	delete process.env.DSH_VOICE_LOCAL_MODEL;
	return home;
}

function fakeModel(size = MIN_MODEL_BYTES + 64, magic = "lmgg") {
	const buffer = Buffer.alloc(size);
	buffer.write(magic, 0, "latin1");
	return buffer;
}

function putModel(home, name, buffer = fakeModel()) {
	const dir = path.join(home, "voice-local", "models");
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, name);
	writeFileSync(file, buffer);
	return file;
}

function fakeRequest(chunks, declared) {
	const req = Readable.from(chunks);
	req.headers = {};
	if (declared !== undefined) req.headers["content-length"] = String(declared);
	req.aborted = false;
	return req;
}

function tempParts() {
	try {
		return readdirSync(modelsDir()).filter((name) => name.startsWith(".import-"));
	} catch {
		return [];
	}
}

test.afterEach(() => {
	if (OLD_HOME === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = OLD_HOME;
	if (OLD_MODEL === undefined) delete process.env.DSH_VOICE_LOCAL_MODEL;
	else process.env.DSH_VOICE_LOCAL_MODEL = OLD_MODEL;
});

test("lists managed models with the default first and persists a selected model across reloads", () => {
	const home = makeHome();
	try {
		putModel(home, DEFAULT_MODEL_FILE);
		putModel(home, "ggml-small-q5_1.bin");
		putModel(home, "ignored.txt");
		putModel(home, ".hidden.bin");
		putModel(home, "too-small.bin", Buffer.alloc(100));

		let listing = listModels();
		assert.deepEqual(listing.models.map((model) => model.file), [DEFAULT_MODEL_FILE, "ggml-small-q5_1.bin"]);
		assert.equal(listing.models[0].isDefault, true);
		assert.equal(listing.selected, DEFAULT_MODEL_FILE);
		assert.equal(listing.effective, DEFAULT_MODEL_FILE);
		assert.equal(listing.selectedPresent, true);

		writeSettings({ model: "ggml-small-q5_1.bin" });
		assert.equal(readSettings().model, "ggml-small-q5_1.bin");
		let active = resolveActiveModel();
		assert.equal(active.file, "ggml-small-q5_1.bin");
		assert.equal(active.displayName, "small-q5_1");
		assert.equal(active.present, true);
		assert.equal(active.isDefault, false);
		assert.equal(active.envOverride, false);
		assert.equal(active.fallbackFrom, null);

		// A fresh lookup is what a restarted host performs: the file-name
		// selection is read back from settings.json.
		listing = listModels();
		assert.equal(listing.selected, "ggml-small-q5_1.bin");
		assert.equal(listing.effective, "ggml-small-q5_1.bin");
		active = resolveActiveModel();
		assert.equal(active.file, "ggml-small-q5_1.bin");
		assert.equal(active.displayName, "small-q5_1");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("falls back to the default model if the saved selection disappears", () => {
	const home = makeHome();
	try {
		putModel(home, DEFAULT_MODEL_FILE);
		writeSettings({ model: "ggml-deleted-model.bin" });
		const active = resolveActiveModel();
		assert.equal(active.file, DEFAULT_MODEL_FILE);
		assert.equal(active.present, true);
		assert.equal(active.fallbackFrom, "ggml-deleted-model.bin");
		const listing = listModels();
		assert.equal(listing.selected, "ggml-deleted-model.bin");
		assert.equal(listing.selectedPresent, false);
		assert.equal(listing.fallbackFrom, "ggml-deleted-model.bin");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("DSH_VOICE_LOCAL_MODEL remains an explicit override", () => {
	const home = makeHome();
	try {
		putModel(home, DEFAULT_MODEL_FILE);
		const externalDir = mkdtempSync(path.join(os.tmpdir(), "dsh-voice-external-"));
		try {
			const external = path.join(externalDir, "custom-external.gguf");
			writeFileSync(external, fakeModel(undefined, "GGUF"));
			process.env.DSH_VOICE_LOCAL_MODEL = external;
			const active = resolveActiveModel();
			assert.equal(active.envOverride, true);
			assert.equal(active.path, external);
			assert.equal(active.file, "custom-external.gguf");
			assert.equal(active.displayName, "custom-external");
			assert.equal(active.present, true);
			assert.equal(listModels().envOverride, true);
		} finally {
			rmSync(externalDir, { recursive: true, force: true });
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("reports a broken models directory as an error rather than an empty list", () => {
	const home = makeHome();
	try {
		const root = path.join(home, "voice-local");
		mkdirSync(root, { recursive: true });
		writeFileSync(path.join(root, "models"), "not a directory");
		assert.throws(() => listModels(), (error) => error.code === "model-list-failed" && error.status === 500);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("display names are derived from the actual model file", () => {
	assert.equal(displayNameForFile("ggml-large-v3-q5_0.bin"), "large-v3-q5_0");
	assert.equal(displayNameForFile("ggml-large-v3-turbo-q5_0.gguf"), "large-v3-turbo-q5_0");
	assert.equal(displayNameForFile("my-finetune-q8.bin"), "my-finetune-q8");
});

test("imports a valid GGML model by streaming it into the managed directory", async () => {
	const home = makeHome();
	try {
		const bytes = fakeModel();
		const req = fakeRequest([bytes.subarray(0, 7), bytes.subarray(7, 500_000), bytes.subarray(500_000)], bytes.length);
		const model = await importModelFromRequest(req, "my-imported-model.bin");
		assert.equal(model.file, "my-imported-model.bin");
		assert.equal(model.displayName, "my-imported-model");
		assert.equal(model.size, bytes.length);
		const finalFile = path.join(modelsDir(), "my-imported-model.bin");
		assert.equal(statSync(finalFile).size, bytes.length);
		assert.deepEqual(tempParts(), []);
		assert.equal(listModels().models.some((entry) => entry.file === "my-imported-model.bin"), true);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("imports a GGUF model without a Content-Length header", async () => {
	const home = makeHome();
	try {
		const bytes = fakeModel(undefined, "GGUF");
		await importModelFromRequest(fakeRequest([bytes]), "ggml-turbo.gguf");
		assert.equal(statSync(path.join(modelsDir(), "ggml-turbo.gguf")).size, bytes.length);
		assert.equal(resolveActiveModel().present, false); // imported but not selected yet
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("rejects bad names, duplicates, small files, invalid headers and truncated uploads", async () => {
	const home = makeHome();
	try {
		const good = fakeModel();
		writeFileSync(path.join(home, "marker"), "keep");

		await assert.rejects(importModelFromRequest(fakeRequest([good]), "../escape.bin"), (error) => error.code === "bad-model-name" && error.status === 400);
		assert.equal(statSync(path.join(home, "marker"), { throwIfNoEntry: false }).isFile(), true);

		await assert.rejects(importModelFromRequest(fakeRequest([Buffer.from("lmgg")]), "tiny.bin"), (error) => error.code === "model-too-small");
		await assert.rejects(importModelFromRequest(fakeRequest([fakeModel(undefined, "nope")]), "wrong.bin"), (error) => error.code === "invalid-model");
		await assert.rejects(importModelFromRequest(fakeRequest([good], good.length + 10), "short.bin"), (error) => error.code === "import-aborted");

		await importModelFromRequest(fakeRequest([good]), "same.bin");
		await assert.rejects(importModelFromRequest(fakeRequest([good]), "same.bin"), (error) => error.code === "model-exists" && error.status === 409);
		assert.deepEqual(tempParts(), []);
		for (const name of ["escape.bin", "tiny.bin", "wrong.bin", "short.bin"]) {
			assert.equal(statSync(path.join(modelsDir(), name), { throwIfNoEntry: false }), undefined);
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
