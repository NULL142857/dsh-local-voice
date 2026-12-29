import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientUrl = new URL("../lib/client.js", import.meta.url).href;
const officialLocales = ["zh", "en", "ja", "es", "fr", "de", "ru", "pt"];

async function loadClient() {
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
		await import(clientUrl + "?test=" + Date.now() + "-" + Math.random());
		assert.ok(exported, "client module loaded");
		return exported;
	} finally {
		delete globalThis.window;
	}
}

function placeholders(text) {
	return [...text.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)].map((match) => match[1]).sort();
}

test("client factory evaluates and normalizes the persisted model field", async () => {
	const exported = await loadClient();
	assert.deepEqual(Object.keys(exported._locales), officialLocales);
	assert.equal(exported._normalizeSettings(null).model, "ggml-large-v3-q5_0.bin");
	assert.equal(exported._normalizeSettings({ model: "ggml-small-q5_1.bin" }).model, "ggml-small-q5_1.bin");
	assert.equal(exported._normalizeSettings({ model: "custom.gguf" }).model, "custom.gguf");
	assert.equal(exported._normalizeSettings({ model: "../escape.bin" }).model, "ggml-large-v3-q5_0.bin");
	assert.equal(exported._normalizeSettings({ model: "bad.txt" }).model, "ggml-large-v3-q5_0.bin");
	assert.equal(exported._normalizeSettings({ model: ".hidden.bin" }).model, "ggml-large-v3-q5_0.bin");
	assert.equal(exported._composeDraft("hello", "world"), "hello world");
	assert.equal(exported._composeDraft("你好", "世界"), "你好世界");
});

test("every official DSH locale has a complete translation and the model UI is wired", async () => {
	const exported = await loadClient();
	const code = readFileSync(path.join(here, "../lib/client.js"), "utf8");
	const dictionaries = exported._locales;
	const baseKeys = Object.keys(dictionaries.zh);
	assert.equal(baseKeys.length, 139);
	for (const locale of officialLocales) {
		const dictionary = dictionaries[locale];
		assert.ok(dictionary, `dictionary ${locale} exists`);
		assert.deepEqual(Object.keys(dictionary), baseKeys, `${locale} covers the Chinese key set`);
		for (const key of baseKeys) {
			const value = dictionary[key];
			assert.equal(typeof value, "string", `${locale}: ${key} is a string`);
			assert.ok(value.trim().length > 0, `${locale}: ${key} is not empty`);
			assert.deepEqual(placeholders(value), placeholders(key), `${locale}: placeholders for ${key}`);
			if (locale !== "zh") assert.notEqual(value, key, `${locale}: ${key} is translated`);
		}
	}
	const used = new Set([...code.matchAll(/\bL\("((?:[^"\\]|\\.)+)"/g)].map((match) => match[1]));
	const missing = [...used].filter((key) => !(key in dictionaries.en));
	assert.deepEqual(missing, [], "all L() keys are defined in the dictionaries");
	assert.match(code, /ctx\.locale\.bind\(NS\)/);
	for (const locale of officialLocales) {
		assert.match(code, new RegExp(`${locale}: LOCALE_${locale.toUpperCase()}`));
	}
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

test("apply registers all eight dictionaries with DSH locale and follows the active locale", async () => {
	const exported = await loadClient();
	const state = { active: "ja", namespace: "", registered: null, translate: null };
	const cleanups = [];
	const oldDocument = globalThis.document;
	globalThis.window = {
		addEventListener: () => {},
		removeEventListener: () => {}
	};
	globalThis.document = {
		addEventListener: () => {},
		removeEventListener: () => {}
	};
	try {
		exported.apply({
			locale: {
				register(namespace, dictionaries) {
					state.namespace = namespace;
					state.registered = dictionaries;
					return () => {};
				},
				bind(namespace) {
					state.translate = (key, params) => {
						const template = state.registered[state.active][key];
						if (!params) return template;
						return template.replace(/\{([a-zA-Z0-9]+)\}/g, (match, name) => name in params ? String(params[name]) : match);
					};
					return state.translate;
				},
				getLocale() {
					return { active: state.active, locales: officialLocales };
				}
			},
			effect(effect) {
				const dispose = effect();
				if (typeof dispose === "function") cleanups.push(dispose);
			},
			slots: { inject: () => () => {} }
		});
		assert.equal(state.namespace, "dsh-local-voice");
		assert.deepEqual(Object.keys(state.registered), officialLocales);
		const expected = {
			zh: "语音输入",
			en: "Voice Input",
			ja: "音声入力",
			es: "Entrada de voz",
			fr: "Entrée vocale",
			de: "Spracheingabe",
			ru: "Голосовой ввод",
			pt: "Entrada de voz"
		};
		for (const locale of officialLocales) {
			state.active = locale;
			assert.equal(state.translate("语音输入"), expected[locale], `${locale} title`);
			assert.equal(
				state.translate("语音输入主机不可用：{error}", { error: "E42" }),
				state.registered[locale]["语音输入主机不可用：{error}"].replace("{error}", "E42"),
				`${locale} interpolates parameters`
			);
		}
	} finally {
		for (const dispose of cleanups.reverse()) dispose();
		delete globalThis.window;
		delete globalThis.document;
		if (oldDocument !== undefined) globalThis.document = oldDocument;
	}
});
