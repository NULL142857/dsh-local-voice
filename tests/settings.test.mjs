import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MODEL_FILE, isModelFileName, normalizeSettings } from "../lib/settings.js";

test("defaults select the bundled large-v3 Q5 model", () => {
	assert.equal(DEFAULT_MODEL_FILE, "ggml-large-v3-q5_0.bin");
	assert.equal(normalizeSettings(null).model, DEFAULT_MODEL_FILE);
	assert.equal(normalizeSettings({}).model, DEFAULT_MODEL_FILE);
});

test("accepts safe whisper.cpp model file names", () => {
	assert.equal(isModelFileName("ggml-large-v3-q5_0.bin"), true);
	assert.equal(isModelFileName("ggml-large-v3-turbo-q5_0.gguf"), true);
	assert.equal(isModelFileName("我的模型 2026.Q8_0.BIN"), true);
});

test("rejects path traversal, separators, hidden names, device names and wrong extensions", () => {
	for (const bad of [
		"",
		".",
		"..",
		"../model.bin",
		"..\\model.bin",
		"sub/model.bin",
		"sub\\model.bin",
		"/tmp/model.bin",
		"C:\\model.bin",
		".hidden.bin",
		"CON.bin",
		"nul.gguf",
		"model.exe",
		"model.txt",
		"model.bin ",
		" model.bin",
		"mo:del.bin",
		"mo*del.bin"
	]) {
		assert.equal(isModelFileName(bad), false, JSON.stringify(bad));
	}
});

test("normalizeSettings keeps a valid selection and falls back on invalid input", () => {
	assert.equal(normalizeSettings({ model: "ggml-small-q5_1.bin" }).model, "ggml-small-q5_1.bin");
	assert.equal(normalizeSettings({ model: "../../outside.bin" }).model, DEFAULT_MODEL_FILE);
	assert.equal(normalizeSettings({ model: "notes.txt" }).model, DEFAULT_MODEL_FILE);
	const settings = normalizeSettings({ mode: "toggle", delivery: "send", model: "custom.gguf" });
	assert.equal(settings.mode, "toggle");
	assert.equal(settings.delivery, "send");
	assert.equal(settings.model, "custom.gguf");
});
