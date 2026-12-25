import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { s3ClientFromConfig } from "../src/core/lib/storage/s3-client";
import { featurePlatform } from "../src/core/platform/shared";

test("S3 signs the browser endpoint but uses the internal endpoint for HEAD", async () => {
	const requests: { method?: string; url?: string }[] = [];
	const server = createServer((req, res) => {
		requests.push({ method: req.method, url: req.url });
		res.writeHead(200, { "content-length": 4, "content-type": "text/plain" });
		res.end();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const env = {
			S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
			S3_BUCKET: "files",
			S3_REGION: "us-east-1",
			S3_ACCESS_KEY_ID: "test-key",
			S3_SECRET_ACCESS_KEY: "test-secret",
		};
		const storage = s3ClientFromConfig({
			...env,
			S3_SIGNING_ENDPOINT: "https://storage.example.test/",
		});
		assert.ok(storage);
		const key = "org/a b.txt";
		const put = new URL(await storage.presignPut(key, "text/plain", 60, 4));
		const get = new URL(await storage.presignGet(key, 60));
		for (const url of [put, get]) {
			assert.equal(url.origin, "https://storage.example.test");
			assert.equal(url.pathname, "/files/org/a%20b.txt");
			assert.ok(url.searchParams.has("X-Amz-Signature"));
		}
		assert.equal(
			put.searchParams.get("X-Amz-SignedHeaders"),
			"content-length;content-type;host",
		);
		assert.deepEqual(await storage.stat(key), {
			size: 4,
			contentType: "text/plain",
		});
		assert.deepEqual(requests, [
			{ method: "HEAD", url: "/files/org/a%20b.txt" },
		]);

		const singleEndpoint = s3ClientFromConfig(env);
		assert.ok(singleEndpoint);
		assert.equal(
			new URL(await singleEndpoint.presignGet(key, 60)).origin,
			env.S3_ENDPOINT,
		);
	} finally {
		server.close();
	}
});

test("S3 put sends encoded PUT with Content-Type and throws on non-2xx", async () => {
	const requests: {
		method?: string;
		url?: string;
		contentType?: string;
		body: string;
	}[] = [];
	let statusToReturn = 200;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			requests.push({
				method: req.method,
				url: req.url,
				contentType: req.headers["content-type"],
				body: Buffer.concat(chunks).toString("utf8"),
			});
			res.writeHead(statusToReturn);
			res.end();
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const storage = s3ClientFromConfig({
			S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
			S3_BUCKET: "files",
			S3_REGION: "us-east-1",
			S3_ACCESS_KEY_ID: "test-key",
			S3_SECRET_ACCESS_KEY: "test-secret",
		});
		assert.ok(storage);

		const key = "org/my folder/hello world.txt";
		await storage.put(
			key,
			new TextEncoder().encode("hello"),
			"text/plain; charset=utf-8",
		);
		assert.deepEqual(requests, [
			{
				method: "PUT",
				url: "/files/org/my%20folder/hello%20world.txt",
				contentType: "text/plain; charset=utf-8",
				body: "hello",
			},
		]);

		// Use 403 (not 5xx) because aws4fetch retries 5xx/429 with exponential backoff.
		statusToReturn = 403;
		await assert.rejects(
			() => storage.put(key, "boom", "text/plain"),
			/S3 PUT .* failed with status 403/,
		);
	} finally {
		server.close();
	}
});

test("s3ClientFromConfig returns null when required config is missing", () => {
	const full = {
		S3_ENDPOINT: "http://127.0.0.1:9000",
		S3_BUCKET: "files",
		S3_REGION: "us-east-1",
		S3_ACCESS_KEY_ID: "test-key",
		S3_SECRET_ACCESS_KEY: "test-secret",
	};
	for (const key of [
		"S3_ACCESS_KEY_ID",
		"S3_SECRET_ACCESS_KEY",
		"S3_ENDPOINT",
		"S3_BUCKET",
	] as const) {
		assert.equal(s3ClientFromConfig({ ...full, [key]: undefined }), null);
		assert.equal(s3ClientFromConfig({ ...full, [key]: "" }), null);
	}
});

test("core featurePlatform initializes S3 storage even without feature modules", () => {
	const env = {
		S3_ENDPOINT: "http://127.0.0.1:9000",
		S3_BUCKET: "files",
		S3_REGION: "us-east-1",
		S3_ACCESS_KEY_ID: "test-key",
		S3_SECRET_ACCESS_KEY: "test-secret",
	};
	const resolved = featurePlatform(env, []);
	assert.ok(resolved.storage);
	assert.equal(
		featurePlatform(env, [
			{ id: "override", platform: () => ({ storage: null }) },
		]).storage,
		null,
	);
	assert.equal(featurePlatform({}, []).storage, null);
});
