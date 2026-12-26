import {
	compareLogLevel,
	getConsoleSink,
	type LogRecord,
	type Sink,
	type TextFormatter,
} from "@logtape/logtape";
import { redactByField, redactByPattern } from "@logtape/redaction";
import {
	CREDENTIAL_URL_PATTERN,
	SECRET_TEXT_PATTERN,
	SENSITIVE_KEY_PATTERN,
} from "@workspace/shared";
import { currentRequestMeta } from "./request-context";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export type Logger = {
	debug: (msg: string, fields?: LogFields) => void;
	info: (msg: string, fields?: LogFields) => void;
	warn: (msg: string, fields?: LogFields) => void;
	error: (msg: string, fields?: LogFields) => void;
	child: (bindings: LogFields) => Logger;
};

export type CreateLoggerOptions = {
	service?: string;
	level?: LogLevel;
	bindings?: LogFields;
	sink?: (level: LogLevel, line: string) => void;
};

const MAX_DEPTH = 6;
const MAX_PROPERTIES = 50;
const MAX_STACK_CHARS = 2000;

const LOG_LEVELS = new Set<string>(["debug", "info", "warn", "error"]);
const REDACTION_PATTERNS = [
	{ pattern: CREDENTIAL_URL_PATTERN, replacement: "$1[REDACTED]@" },
	{ pattern: SECRET_TEXT_PATTERN, replacement: "[redacted]" },
] as const;

type LogTapeLevel = "debug" | "info" | "warning" | "error";

const toLogTapeLevel = (level: LogLevel): LogTapeLevel =>
	level === "warn" ? "warning" : level;

const fromLogTapeLevel = (level: string): LogLevel =>
	level === "warning" ? "warn" : (level as LogLevel);

const parseLevel = (value: unknown): LogLevel | null => {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase();
	return LOG_LEVELS.has(normalized) ? (normalized as LogLevel) : null;
};

let overrideLevel: LogLevel | undefined;

export const setLogLevel = (level: LogLevel | undefined): void => {
	overrideLevel = level;
};

const activeLevel = (explicit?: LogLevel): LogLevel => {
	if (explicit) return explicit;
	if (overrideLevel) return overrideLevel;
	const proc = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process;
	return parseLevel(proc?.env?.LOG_LEVEL) ?? "info";
};

const serializeError = (err: Error, seen = new WeakSet<object>()): unknown => {
	if (seen.has(err)) return "[Circular]";
	seen.add(err);
	const record = err as Error & { code?: unknown; status?: unknown };
	return {
		name: err.name || "Error",
		message: err.message,
		...(typeof record.code === "string" || typeof record.code === "number"
			? { code: record.code }
			: {}),
		...(typeof record.status === "number" ? { status: record.status } : {}),
		...(typeof err.stack === "string"
			? {
					stack:
						err.stack.length > MAX_STACK_CHARS
							? `${err.stack.slice(0, MAX_STACK_CHARS)}…`
							: err.stack,
				}
			: {}),
		...(err.cause !== undefined
			? {
					cause:
						err.cause instanceof Error
							? serializeError(err.cause, seen)
							: err.cause,
				}
			: {}),
	};
};

const createJsonReplacer = () => {
	const stack: object[] = [];
	return function replacer(this: unknown, _key: string, value: unknown) {
		if (typeof value === "bigint") return value.toString();
		if (value instanceof Error) return serializeError(value);
		if (ArrayBuffer.isView(value)) {
			return {
				type: value.constructor?.name || "ArrayBufferView",
				byteLength: value.byteLength,
			};
		}
		if (typeof value !== "object" || value === null) return value;
		while (stack.length > 0 && stack[stack.length - 1] !== this) stack.pop();
		if (stack.includes(value)) return "[Circular]";
		stack.push(value);
		return value;
	};
};

const correlationFields = (): LogFields => {
	const meta = currentRequestMeta();
	if (!meta) return {};
	return {
		requestId: meta.requestId,
		...(meta.orgId ? { orgId: meta.orgId } : {}),
		...(meta.userId ? { userId: meta.userId } : {}),
		...(meta.authMethod ? { authMethod: meta.authMethod } : {}),
		...(meta.apiKeyId ? { apiKeyId: meta.apiKeyId } : {}),
	};
};

const normalizeErrors = (fields: LogFields): LogFields => {
	let copy: LogFields | undefined;
	for (const [key, value] of Object.entries(fields)) {
		if (value instanceof Error) {
			copy ??= { ...fields };
			copy[key] = serializeError(value);
		}
	}
	return copy ?? fields;
};

const createLogSink = (
	service: string,
	customSink?: (level: LogLevel, line: string) => void,
): Sink => {
	const formatter: TextFormatter = redactByPattern(
		(record) =>
			JSON.stringify(
				{
					...record.properties,
					...correlationFields(),
					timestamp: new Date(record.timestamp).toISOString(),
					level: fromLogTapeLevel(record.level),
					service,
					msg: String(record.message[0] ?? ""),
				},
				createJsonReplacer(),
			),
		REDACTION_PATTERNS,
	);
	const outputSink: Sink = customSink
		? (record) => customSink(fromLogTapeLevel(record.level), formatter(record))
		: getConsoleSink({ formatter });
	return redactByField(outputSink, {
		fieldPatterns: [SENSITIVE_KEY_PATTERN],
		action: () => "[redacted]",
		maxDepth: MAX_DEPTH,
		maxProperties: MAX_PROPERTIES,
	});
};

const makeLogger = (
	service: string,
	logSink: Sink,
	fixedLevel?: LogLevel,
	bindings?: LogFields,
): Logger => {
	const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
		const recordLevel = toLogTapeLevel(level);
		if (
			compareLogLevel(recordLevel, toLogTapeLevel(activeLevel(fixedLevel))) < 0
		) {
			return;
		}
		const timestamp = Date.now();
		const buildRecord = (properties: LogFields): LogRecord => ({
			category: [service],
			level: recordLevel,
			message: [msg],
			rawMessage: msg,
			timestamp,
			properties,
		});
		try {
			logSink(buildRecord(normalizeErrors({ ...bindings, ...fields })));
		} catch {
			logSink(buildRecord({ serializationError: true }));
		}
	};

	return {
		debug: (msg, fields) => emit("debug", msg, fields),
		info: (msg, fields) => emit("info", msg, fields),
		warn: (msg, fields) => emit("warn", msg, fields),
		error: (msg, fields) => emit("error", msg, fields),
		child: (extra) =>
			makeLogger(service, logSink, fixedLevel, { ...bindings, ...extra }),
	};
};

export const createLogger = ({
	service = "api",
	level: fixedLevel,
	bindings,
	sink,
}: CreateLoggerOptions = {}): Logger =>
	makeLogger(service, createLogSink(service, sink), fixedLevel, bindings);

export const logger: Logger = createLogger();
