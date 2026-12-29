import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientUrl = new URL("../lib/client.js", import.meta.url).href;

test("client factory evaluates and normalizes the persisted model field", async () => {
	let exported = null;
	globalThis.window = {
		__ModuleLoader__: {
			load(definition) {
				exported = definition.factory((name) => {
					if (name === "react") return {};
					return null;
				});
			}
		},
		localStorage: {
			getItem() { return null; },
			setItem() { /* ignore */ }
		}
	};
	try {
		await import(clientUrl + "?test=" + Date.now());
		assert.ok(exported);
		assert.equal(exported._normalizeSettings(null).model, "ggml-large-v3-q5_0.bin");
		assert.equal(exported._normalizeSettings({ model: "ggml-small-q5_1.bin" }).model, "ggml-small-q5_1.bin");
		assert.equal(exported._normalizeSettings({ model: "custom.gguf" }).model, "custom.gguf");
		assert.equal(exported._normalizeSettings({ model: "../escape.bin" }).model, "ggml-large-v3-q5_0.bin");
		assert.equal(exported._normalizeSettings({ model: "bad.txt" }).model, "ggml-large-v3-q5_0.bin");
		assert.equal(exported._normalizeSettings({ model: ".hidden.bin" }).model, "ggml-large-v3-q5_0.bin");
		assert.equal(exported._composeDraft("hello", "world"), "hello world");
		assert.equal(exported._composeDraft("你好", "世界"), "你好世界");
	} finally {
		delete globalThis.window;
	}
});

test("every static client locale key has an English translation and the model UI is wired", () => {
	const code = readFileSync(path.join(here, "../lib/client.js"), "utf8");
	const dictionary = code.match(/var LOCALE_EN = \{([\s\S]*?)\n\t\t\};/);
	assert.ok(dictionary, "LOCALE_EN object exists");
	const keys = new Set([...dictionary[1].matchAll(/^\t\t\t"((?:[^"\\]|\\.)+)"\s*:/gm)].map((match) => match[1]));
	const used = new Set([...code.matchAll(/\bL\("((?:[^"\\]|\\.)+)"/g)].map((match) => match[1]));
	const missing = [...used].filter((key) => !keys.has(key));
	assert.deepEqual(missing, [], "untranslated L() keys");
	for (const needle of [
		"refreshModels()",
		"uploadModelFile(file",
		"/models/import?name=",
		"已导入并选择：{name}",
		"Whisper {model}（本地）已就绪",
		"hostModel.displayName",
		"modelControlsLocked",
		"aria-valuenow",
		"saving: true",
		"await syncSettingsFromHost()",
		"modelsUnavailable",
		"model-list-failed",
		"handleDeleteModel",
		"删除当前模型",
		"invalidModels",
		"validationProblemText",
		"所选模型 {name} 无法用于语音输入：{reason}",
		"/models?name=",
		"switchedToDefault",
		"DELETE",
		"已删除 {name}，已切换到默认模型",
		"不兼容：{name} — {reason}",
		"modelValidating",
		"正在验证 {name}…",
		"正在验证本地模型…",
		"await refreshStatus()",
		"await refreshModels()"
	]) {
		assert.ok(code.includes(needle), "client includes " + needle);
	}
});
