import { redactSecretText } from "@workspace/shared";
import { currentRequestMeta } from "./request-context";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVEL_RANK: Record<LogLevel, number> = {
	debug: 10,
	info: 20,
	warn: 30,
	error: 40,
};

const SENSITIVE_KEY_PATTERN =
	/(authorization|cookie|secret|password|signature|x-api-key|api[_-]?key|prompt|otp|credential|content|tokenHash|token_hash|\btoken\b|[_-]token$|Token$)/i;

const MAX_SERIALIZE_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 50;
const MAX_STACK_LINES = 20;
const MAX_STACK_CHARS = 2000;

export type LogFields = Record<string, unknown>;

export type Logger = {
	debug: (msg: string, fields?: LogFields) => void;
	info: (msg: string, fields?: LogFields) => void;
	warn: (msg: string, fields?: LogFields) => void;
	error: (msg: string, fields?: LogFields) => void;
	child: (bindings: LogFields) => Logger;
};

const parseLogLevel = (value: unknown): LogLevel | null => {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase();
	if (
		normalized === "debug" ||
		normalized === "info" ||
		normalized === "warn" ||
		normalized === "error"
	) {
		return normalized;
	}
	return null;
};

let overrideLevel: LogLevel | undefined;

export const setLogLevel = (level: LogLevel | undefined): void => {
	overrideLevel = level;
};

const readProcessLogLevel = (): LogLevel | null => {
	const proc = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process;
	return parseLogLevel(proc?.env?.LOG_LEVEL);
};

const activeLogLevel = (explicit?: LogLevel): LogLevel =>
	explicit ?? overrideLevel ?? readProcessLogLevel() ?? "info";

const truncateStack = (stack: string | undefined): string | undefined => {
	if (!stack) return undefined;
	const clipped = stack.split("\n").slice(0, MAX_STACK_LINES).join("\n");
	const redacted = redactSecretText(clipped);
	return redacted.length > MAX_STACK_CHARS
		? `${redacted.slice(0, MAX_STACK_CHARS)}…`
		: redacted;
};

const safeRead = (
	obj: object,
	key: string,
): { ok: true; value: unknown } | { ok: false } => {
	try {
		return { ok: true, value: (obj as Record<string, unknown>)[key] };
	} catch {
		return { ok: false };
	}
};

const serializeError = (err: Error, seen: WeakSet<object>, depth: number) => {
	const nameRes = safeRead(err, "name");
	const msgRes = safeRead(err, "message");
	const out: Record<string, unknown> = {
		name:
			nameRes.ok && typeof nameRes.value === "string" ? nameRes.value : "Error",
		message:
			msgRes.ok && typeof msgRes.value === "string"
				? redactSecretText(msgRes.value)
				: "[Unserializable]",
	};
	const codeRes = safeRead(err, "code");
	if (
		codeRes.ok &&
		(typeof codeRes.value === "string" || typeof codeRes.value === "number")
	) {
		out.code = codeRes.value;
	}
	const statusRes = safeRead(err, "status");
	if (statusRes.ok && typeof statusRes.value === "number") {
		out.status = statusRes.value;
	}
	const stackRes = safeRead(err, "stack");
	const stack =
		stackRes.ok && typeof stackRes.value === "string"
			? truncateStack(stackRes.value)
			: undefined;
	if (stack) out.stack = stack;
	const causeRes = safeRead(err, "cause");
	if (
		causeRes.ok &&
		causeRes.value !== undefined &&
		depth < MAX_SERIALIZE_DEPTH
	) {
		out.cause = sanitizeValue(causeRes.value, seen, depth + 1);
	}
	return out;
};

const sanitizeValue = (
	value: unknown,
	seen: WeakSet<object>,
	depth: number,
): unknown => {
	if (value === null || value === undefined) return value;
	if (typeof value === "string") return redactSecretText(value);
	if (
		typeof value === "number" ||
		typeof value === "boolean" ||
		typeof value === "bigint"
	) {
		return typeof value === "bigint" ? value.toString() : value;
	}
	if (value instanceof Date) return value.toISOString();
	if (typeof value !== "object") return String(value);
	if (ArrayBuffer.isView(value)) {
		return {
			type: value.constructor?.name || "ArrayBufferView",
			byteLength: value.byteLength,
		};
	}
	if (seen.has(value)) return "[Circular]";
	if (depth >= MAX_SERIALIZE_DEPTH) return "[Truncated]";

	seen.add(value);
	try {
		if (value instanceof Error) return serializeError(value, seen, depth);
		if (Array.isArray(value)) {
			const sliceLen = Math.min(value.length, MAX_ARRAY_ITEMS);
			const out: unknown[] = [];
			for (let i = 0; i < sliceLen; i++) {
				const item = safeRead(value, String(i));
				out.push(
					item.ok
						? sanitizeValue(item.value, seen, depth + 1)
						: "[Unserializable]",
				);
			}
			if (value.length > MAX_ARRAY_ITEMS) {
				out.push(`[Truncated ${value.length - MAX_ARRAY_ITEMS} items]`);
			}
			return out;
		}
		let keys: string[];
		try {
			keys = Object.keys(value);
		} catch {
			return "[Unserializable]";
		}
		const out: Record<string, unknown> = {};
		const limit = Math.min(keys.length, MAX_OBJECT_KEYS);
		for (let i = 0; i < limit; i++) {
			const key = keys[i];
			if (SENSITIVE_KEY_PATTERN.test(key)) {
				out[key] = "[redacted]";
				continue;
			}
			const item = safeRead(value, key);
			if (!item.ok) {
				out[key] = "[Unserializable]";
				continue;
			}
			if (item.value === undefined) continue;
			out[key] = sanitizeValue(item.value, seen, depth + 1);
		}
		if (keys.length > MAX_OBJECT_KEYS) {
			out["[truncated]"] = `${keys.length - MAX_OBJECT_KEYS} more keys`;
		}
		return out;
	} catch {
		return "[Unserializable]";
	} finally {
		seen.delete(value);
	}
};

const defaultSink = (level: LogLevel, line: string): void => {
	switch (level) {
		case "debug":
			console.debug(line);
			break;
		case "info":
			console.info(line);
			break;
		case "warn":
			console.warn(line);
			break;
		case "error":
			console.error(line);
			break;
	}
};

const correlationFields = (): LogFields => {
	const meta = currentRequestMeta();
	if (!meta) return {};
	const fields: LogFields = { requestId: meta.requestId };
	if (meta.orgId) fields.orgId = meta.orgId;
	if (meta.userId) fields.userId = meta.userId;
	if (meta.authMethod) fields.authMethod = meta.authMethod;
	if (meta.apiKeyId) fields.apiKeyId = meta.apiKeyId;
	return fields;
};

export type CreateLoggerOptions = {
	service?: string;
	level?: LogLevel;
	bindings?: LogFields;
	sink?: (level: LogLevel, line: string) => void;
};

export const createLogger = ({
	service = "api",
	level: fixedLevel,
	bindings,
	sink = defaultSink,
}: CreateLoggerOptions = {}): Logger => {
	const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
		if (LOG_LEVEL_RANK[level] < LOG_LEVEL_RANK[activeLogLevel(fixedLevel)]) {
			return;
		}
		const seen = new WeakSet<object>();
		const safeBindings = bindings
			? (sanitizeValue(bindings, seen, 0) as LogFields)
			: undefined;
		const safeFields = fields
			? (sanitizeValue(fields, seen, 0) as LogFields)
			: undefined;
		const entry: LogFields = {
			...safeBindings,
			...safeFields,
			...correlationFields(),
			timestamp: new Date().toISOString(),
			level,
			service,
			msg: redactSecretText(msg),
		};
		sink(level, JSON.stringify(entry));
	};

	return {
		debug: (msg, fields) => emit("debug", msg, fields),
		info: (msg, fields) => emit("info", msg, fields),
		warn: (msg, fields) => emit("warn", msg, fields),
		error: (msg, fields) => emit("error", msg, fields),
		child: (extra) =>
			createLogger({
				service,
				level: fixedLevel,
				bindings: { ...bindings, ...extra },
				sink,
			}),
	};
};

export const logger: Logger = createLogger();
