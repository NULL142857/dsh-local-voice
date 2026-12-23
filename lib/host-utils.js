// SPDX-License-Identifier: MIT
// Trust fence and JSON body helpers adapted from dsh-voice-scribe
// (Copyright (c) PensiveFei, MIT License), trimmed for dsh-local-voice.

import { isIP } from "node:net";

/** Max accepted request body (base64 WAV; 120 s of 16 kHz PCM16 is ~5 MB). */
export const MAX_BODY_BYTES = 20 * 1024 * 1024;

export const PAYLOAD_TOO_LARGE = Symbol("payload-too-large");

export function parseAuthority(authority, protocol = "http:") {
	if (typeof authority !== "string" || authority === "" || /[\s\\/@?#]/.test(authority)) return undefined;
	try {
		return new URL(protocol + "//" + authority);
	} catch {
		return undefined;
	}
}

export function isLoopbackHostname(hostname) {
	if (hostname === "localhost" || hostname === "[::1]") return true;
	const parts = hostname.split(".");
	return parts.length === 4
		&& parts[0] === "127"
		&& parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function canonicalAuthority(entry, entryUrl) {
	const otherProtocol = entryUrl.protocol === "http:" ? "https:" : "http:";
	const port = entryUrl.port !== "" ? entryUrl.port : new URL(otherProtocol + "//" + entry).port;
	return port === "" ? entryUrl.hostname : entryUrl.hostname + ":" + port;
}

export function assertTrustedAuthority(entry) {
	const entryUrl = parseAuthority(entry);
	if (entryUrl !== undefined && canonicalAuthority(entry, entryUrl) === entry.toLowerCase()) return;
	throw new Error("dsh-local-voice: trustedHosts entry " + JSON.stringify(entry) + " is not a bare host[:port] authority");
}

export function isTrustedAuthority(hostUrl, trustedHosts) {
	return trustedHosts.some((entry) => {
		const entryUrl = parseAuthority(entry, hostUrl.protocol);
		if (entryUrl === undefined) return false;
		return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
			? entryUrl.hostname === hostUrl.hostname
			: entryUrl.host === hostUrl.host;
	});
}

function isBindAddressAuthority(hostUrl, bindHost) {
	if (typeof bindHost !== "string") return false;
	const address = bindHost.split("%", 1)[0];
	const family = isIP(address);
	if (family === 0) return false;
	const hostname = parseAuthority(family === 6 ? "[" + address + "]" : address)?.hostname;
	return hostname !== "0.0.0.0" && hostname !== "[::]" && hostname === hostUrl.hostname;
}

export function isTrustedApiRequest(req, trustedHosts, bindHost, protocol = "http:") {
	const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
	if (host === undefined) return false;
	const hostUrl = parseAuthority(host, protocol);
	if (hostUrl === undefined) return false;
	if (!isLoopbackHostname(hostUrl.hostname) && !isBindAddressAuthority(hostUrl, bindHost)
		&& !isTrustedAuthority(hostUrl, trustedHosts)) return false;
	if (req.headers["sec-fetch-site"] === "cross-site") return false;
	const origin = req.headers.origin;
	if (origin === undefined) return true;
	try {
		const originUrl = new URL(origin);
		if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
		return originUrl.host === parseAuthority(host, originUrl.protocol)?.host;
	} catch {
		return false;
	}
}

export function buildTrustedHosts(entries, warn) {
	const out = [];
	for (const entry of Array.isArray(entries) ? entries : []) {
		try {
			assertTrustedAuthority(entry);
			out.push(entry);
		} catch (error) {
			if (warn) warn(error && error.message ? error.message : String(error));
		}
	}
	return out;
}

export function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
	return new Promise((resolve) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			chunks.length = 0;
			resolve(value);
		};
		req.on("data", (chunk) => {
			if (settled) return;
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
			size += buf.length;
			if (size > maxBytes) {
				req.pause();
				finish(PAYLOAD_TOO_LARGE);
				return;
			}
			chunks.push(buf);
		});
		req.on("end", () => {
			if (settled) return;
			try {
				const raw = Buffer.concat(chunks).toString("utf8").trim();
				finish(raw === "" ? null : JSON.parse(raw));
			} catch {
				finish(null);
			}
		});
		req.on("error", () => finish(null));
		req.on("aborted", () => finish(null));
		req.on("close", () => finish(null));
		if (req.aborted || req.destroyed) finish(null);
	});
}

export function writeJson(res, status, value) {
	if (res.writableEnded || res.destroyed) return;
	const body = JSON.stringify(value);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(body);
}

export function safeMessage(value, limit = 400) {
	if (typeof value !== "string") return "unknown error";
	const trimmed = value.trim();
	return trimmed.length > limit ? trimmed.slice(0, limit) + "…" : trimmed;
}
