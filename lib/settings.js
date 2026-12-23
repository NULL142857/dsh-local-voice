// SPDX-License-Identifier: MIT
// Host-side voice-local settings, persisted under DSH_HOME so the four
// choices survive DSH Desktop origin/port changes.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const DEFAULT_HOTKEY = Object.freeze({
	code: "F9",
	ctrl: false,
	alt: false,
	shift: false,
	meta: false,
	label: "F9"
});

export const DEFAULT_SETTINGS = Object.freeze({
	deviceId: "",
	deviceLabel: "",
	hotkey: DEFAULT_HOTKEY,
	mode: "hold",
	delivery: "insert"
});

export function dshHome() {
	const value = process.env.DSH_HOME;
	return value && value.length > 0 ? value : path.join(homedir(), ".dsh");
}

export function voiceLocalRoot() {
	return path.join(dshHome(), "voice-local");
}

export function settingsPath() {
	return path.join(voiceLocalRoot(), "settings.json");
}

function str(value, max) {
	return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function bool(value) {
	return value === true;
}

function normalizeHotkey(value) {
	const source = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
	const code = typeof source.code === "string" && /^[A-Za-z0-9]{1,32}$/.test(source.code)
		? source.code
		: DEFAULT_HOTKEY.code;
	const ctrl = bool(source.ctrl);
	const alt = bool(source.alt);
	const shift = bool(source.shift);
	const meta = bool(source.meta);
	const label = str(source.label, 64) || code;
	return { code, ctrl, alt, shift, meta, label };
}

export function normalizeSettings(input) {
	const source = input !== null && typeof input === "object" && !Array.isArray(input) ? input : {};
	return {
		deviceId: str(source.deviceId, 512),
		deviceLabel: str(source.deviceLabel, 200),
		hotkey: normalizeHotkey(source.hotkey),
		mode: source.mode === "toggle" ? "toggle" : "hold",
		delivery: source.delivery === "send" ? "send" : "insert"
	};
}

export function readSettings() {
	try {
		const parsed = JSON.parse(readFileSync(settingsPath(), "utf8"));
		return normalizeSettings(parsed);
	} catch {
		return normalizeSettings(DEFAULT_SETTINGS);
	}
}

export function writeSettings(input) {
	const next = normalizeSettings(input);
	const file = settingsPath();
	mkdirSync(path.dirname(file), { recursive: true });
	const temporary = file + "." + randomUUID() + ".tmp";
	try {
		writeFileSync(temporary, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
		renameSync(temporary, file);
	} finally {
		try {
			unlinkSync(temporary);
		} catch {
			/* renamed, or not created */
		}
	}
	return next;
}
