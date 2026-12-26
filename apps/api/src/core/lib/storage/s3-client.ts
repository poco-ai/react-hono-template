import { AwsClient } from "aws4fetch";
import type { StorageAdapter } from "../ports/platform";

export interface S3ClientOptions {
	accessKeyId: string;
	secretAccessKey: string;
	endpoint: string;
	signingEndpoint?: string;
	region: string;
	bucket: string;
	publicBaseUrl?: string;
}

const trimSlashes = (value: string) => value.replace(/\/+$/, "");

const INLINE_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif"]);

const isInlineImageKey = (key: string): boolean => {
	const ext = key.split(".").pop()?.toLowerCase() ?? "";
	return INLINE_IMAGE_EXTENSIONS.has(ext);
};

const encodeKey = (key: string) =>
	key.split("/").map(encodeURIComponent).join("/");

export const createS3Client = (options: S3ClientOptions): StorageAdapter => {
	let aws: AwsClient | null = null;
	let awsNoRetry: AwsClient | null = null;

	const client = (retries?: number) => {
		const { accessKeyId, secretAccessKey, endpoint, bucket } = options;
		if (!accessKeyId || !secretAccessKey || !endpoint || !bucket) {
			throw new Error(
				"S3 storage is not configured: set S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY",
			);
		}
		if (retries === 0) {
			if (!awsNoRetry) {
				awsNoRetry = new AwsClient({
					accessKeyId,
					secretAccessKey,
					service: "s3",
					region: options.region,
					retries: 0,
				});
			}
			return awsNoRetry;
		}
		if (!aws) {
			aws = new AwsClient({
				accessKeyId,
				secretAccessKey,
				service: "s3",
				region: options.region,
			});
		}
		return aws;
	};

	const objectUrl = (key: string, endpoint = options.endpoint) =>
		`${trimSlashes(endpoint)}/${options.bucket}/${encodeKey(key)}`;
	const presignUrl = (key: string) =>
		new URL(objectUrl(key, options.signingEndpoint));

	return {
		presignPut: async (key, contentType, expiresIn, size) => {
			const url = presignUrl(key);
			url.searchParams.set("X-Amz-Expires", String(expiresIn));
			// Signing Content-Length makes the bucket reject bodies that differ
			// from the reserved size instead of trusting the register-time HEAD.
			const signed = await client().sign(url.toString(), {
				method: "PUT",
				headers: {
					"Content-Type": contentType,
					"Content-Length": String(size),
				},
				aws: { signQuery: true, allHeaders: true },
			});
			return signed.url;
		},
		presignGet: async (key, expiresIn) => {
			const url = presignUrl(key);
			url.searchParams.set("X-Amz-Expires", String(expiresIn));
			if (!isInlineImageKey(key)) {
				url.searchParams.set("response-content-disposition", "attachment");
			}
			const signed = await client().sign(url.toString(), {
				method: "GET",
				aws: { signQuery: true },
			});
			return signed.url;
		},
		stat: async (key) => {
			const res = await client().fetch(objectUrl(key), { method: "HEAD" });
			if (res.status === 404) {
				await res.body?.cancel().catch(() => {});
				return null;
			}
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`S3 HEAD ${key} failed with status ${res.status}`);
			}
			return {
				size: Number(res.headers.get("content-length") ?? 0),
				contentType: res.headers.get("content-type"),
			};
		},
		get: async (key) => {
			const res = await client().fetch(objectUrl(key), { method: "GET" });
			if (res.status === 404) {
				await res.body?.cancel().catch(() => {});
				return null;
			}
			if (!res.ok || !res.body) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`S3 GET ${key} failed with status ${res.status}`);
			}
			const lengthHeader = res.headers.get("content-length");
			const contentLength = lengthHeader === null ? null : Number(lengthHeader);
			return {
				body: res.body,
				contentType: res.headers.get("content-type"),
				contentLength: Number.isFinite(contentLength) ? contentLength : null,
				etag: res.headers.get("etag"),
			};
		},
		put: async (key, body, contentType) => {
			// ReadableStream bodies cannot be replayed across aws4fetch retries.
			const fetcher = body instanceof ReadableStream ? client(0) : client();
			const res = await fetcher.fetch(objectUrl(key), {
				method: "PUT",
				headers: { "Content-Type": contentType },
				body: body as BodyInit,
			});
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`S3 PUT ${key} failed with status ${res.status}`);
			}
		},
		remove: async (key) => {
			const res = await client().fetch(objectUrl(key), { method: "DELETE" });
			if (!res.ok && res.status !== 404) {
				await res.body?.cancel().catch(() => {});
				throw new Error(`S3 DELETE ${key} failed with status ${res.status}`);
			}
			await res.body?.cancel().catch(() => {});
		},
		publicUrl: (key) =>
			options.publicBaseUrl
				? `${trimSlashes(options.publicBaseUrl)}/${encodeKey(key)}`
				: null,
	};
};

export type S3EnvConfig = {
	S3_ACCESS_KEY_ID?: string;
	S3_SECRET_ACCESS_KEY?: string;
	S3_ENDPOINT?: string;
	S3_SIGNING_ENDPOINT?: string;
	S3_BUCKET?: string;
	S3_REGION?: string;
	S3_PUBLIC_BASE_URL?: string;
};

export const s3ClientFromConfig = (env: S3EnvConfig): StorageAdapter | null => {
	if (
		!env.S3_ACCESS_KEY_ID ||
		!env.S3_SECRET_ACCESS_KEY ||
		!env.S3_ENDPOINT ||
		!env.S3_BUCKET
	) {
		return null;
	}
	return createS3Client({
		accessKeyId: env.S3_ACCESS_KEY_ID,
		secretAccessKey: env.S3_SECRET_ACCESS_KEY,
		endpoint: env.S3_ENDPOINT,
		signingEndpoint: env.S3_SIGNING_ENDPOINT?.trim() || undefined,
		region: env.S3_REGION || "auto",
		bucket: env.S3_BUCKET,
		publicBaseUrl: env.S3_PUBLIC_BASE_URL,
	});
};
