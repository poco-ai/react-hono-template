import {
	ApiError,
	ApiErrorCode,
	type AvatarPresignInput,
	MEDIA_IMAGE_TYPES,
	MEDIA_MAX_SIZE,
	type MediaRegisterInput,
} from "@workspace/shared";
import { logger } from "../../../core/lib/logger";
import type { StorageAdapter } from "../../../core/lib/ports/platform";
import {
	assertStoredContentType,
	assertUploadedObject,
	loadPendingUpload,
	reserveUpload,
	uploadNotPendingError,
} from "../../../core/lib/storage/upload-flow";
import type { MediaAssetDao } from "../dao/media-asset.dao";
import type { PendingUploadDao } from "../dao/pending-upload.dao";
import { MEDIA_KINDS } from "../lib/uploads";

const PUBLIC_MEDIA_KINDS = new Set<string>(MEDIA_KINDS);
const IMAGE_TYPES = new Set<string>(MEDIA_IMAGE_TYPES);

export type MediaObject = {
	body: ReadableStream;
	contentType: string;
	contentLength: number | null;
	etag: string | null;
};

export type RegisteredMedia = {
	assetId: string;
	url: string;
};

export type PresignedMedia = {
	key: string;
	uploadUrl: string;
	expiresIn: number;
};

const UPLOAD_URL_EXPIRES_IN = 600;

const trimSlash = (value: string) => value.replace(/\/+$/, "");

const extensionFor = (contentType: string) => {
	if (contentType === "image/jpeg") return "jpg";
	if (contentType === "image/png") return "png";
	if (contentType === "image/webp") return "webp";
	throw new ApiError(
		ApiErrorCode.UNSUPPORTED_MEDIA_TYPE,
		`Content type "${contentType}" is not allowed`,
	);
};

const assetIdFromUrl = (url: string) => {
	const match = url.match(/\/api\/media\/([A-Za-z0-9_-]{8,80})(?:[/?#]|$)/);
	return match?.[1] ?? null;
};

const requireStorage = (storage: StorageAdapter | null): StorageAdapter => {
	if (!storage) {
		throw new ApiError(
			ApiErrorCode.SERVICE_UNAVAILABLE,
			"Storage is not configured",
		);
	}
	return storage;
};

const assertImage = (contentType: string, size: number) => {
	if (!IMAGE_TYPES.has(contentType)) {
		throw new ApiError(
			ApiErrorCode.UNSUPPORTED_MEDIA_TYPE,
			`Content type "${contentType}" is not allowed`,
		);
	}
	if (!Number.isSafeInteger(size) || size < 1 || size > MEDIA_MAX_SIZE) {
		throw new ApiError(
			ApiErrorCode.FILE_TOO_LARGE,
			`Image size must be between 1 byte and ${MEDIA_MAX_SIZE} bytes`,
		);
	}
};

export const createMediaService = ({
	mediaAssetDao,
	pendingUploadDao,
	storage,
	resolvePublicApiUrl,
}: {
	mediaAssetDao: MediaAssetDao;
	pendingUploadDao: PendingUploadDao;
	storage: StorageAdapter | null;
	resolvePublicApiUrl: (requestUrl: string) => string;
}) => {
	const mediaUrl = (assetId: string, requestUrl: string) =>
		`${trimSlash(resolvePublicApiUrl(requestUrl))}/api/media/${assetId}`;

	const reserve = async ({
		kind,
		orgId,
		userId,
		key,
		assetId,
		input,
	}: {
		kind: "avatar" | "org_logo";
		orgId: string | null;
		userId: string;
		key: string;
		assetId: string;
		input: AvatarPresignInput;
	}): Promise<PresignedMedia> => {
		const s3 = requireStorage(storage);
		assertImage(input.contentType, input.size);
		return reserveUpload({
			pendingUploadDao,
			storage: s3,
			logLabel: "media",
			kind,
			orgId,
			userId,
			key,
			targetId: assetId,
			declaredSize: input.size,
			contentType: input.contentType,
			expiresIn: UPLOAD_URL_EXPIRES_IN,
		});
	};

	const registerReserved = async ({
		kind,
		orgId,
		userId,
		expectedPrefix,
		input,
		requestUrl,
	}: {
		kind: "avatar" | "org_logo";
		orgId: string | null;
		userId: string;
		expectedPrefix: string;
		input: MediaRegisterInput;
		requestUrl: string;
	}): Promise<RegisteredMedia> => {
		const pending = await loadPendingUpload({
			pendingUploadDao,
			key: input.key,
			orgId,
			userId,
			kind,
		});
		if (!pending.targetId || !input.key.startsWith(expectedPrefix)) {
			throw uploadNotPendingError();
		}
		assertImage(pending.contentType, pending.declaredSize);
		const stat = await assertUploadedObject({
			storage: requireStorage(storage),
			key: input.key,
			declaredSize: pending.declaredSize,
			maxSize: MEDIA_MAX_SIZE,
			missingCode: ApiErrorCode.STORAGE_ERROR,
			missingMessage: "No uploaded object found for this key",
			tooLargeMessage: (size) =>
				`Uploaded object is ${size} bytes, exceeding the reserved limit`,
		});
		assertStoredContentType({
			stat,
			declaredContentType: pending.contentType,
			code: ApiErrorCode.UNSUPPORTED_MEDIA_TYPE,
			message:
				"Uploaded object content type does not match the reserved upload",
		});
		const existing = await mediaAssetDao.findByKey(input.key);
		if (existing) {
			throw new ApiError(
				ApiErrorCode.CONFLICT,
				"This object has already been registered",
			);
		}
		const now = new Date();
		const asset = await mediaAssetDao.register({
			asset: {
				id: pending.targetId,
				orgId,
				ownerUserId: userId,
				kind,
				key: input.key,
				filename: null,
				contentType: pending.contentType,
				size: stat.size,
			},
			supersede: kind === "avatar" ? { userId } : { orgId: orgId ?? "" },
			pendingKey: input.key,
			now,
		});
		return { assetId: asset.id, url: mediaUrl(asset.id, requestUrl) };
	};

	return {
		presignAvatar: async (
			userId: string,
			input: AvatarPresignInput,
		): Promise<PresignedMedia> => {
			assertImage(input.contentType, input.size);
			const assetId = crypto.randomUUID();
			const key = `users/${userId}/avatars/${assetId}.${extensionFor(input.contentType)}`;
			return reserve({
				kind: "avatar",
				orgId: null,
				userId,
				key,
				assetId,
				input,
			});
		},

		registerAvatar: async (
			userId: string,
			input: MediaRegisterInput,
			requestUrl: string,
		): Promise<RegisteredMedia> =>
			registerReserved({
				kind: "avatar",
				orgId: null,
				userId,
				expectedPrefix: `users/${userId}/avatars/`,
				input,
				requestUrl,
			}),

		deleteAvatar: async (userId: string, url: string) => {
			const assetId = assetIdFromUrl(url);
			if (!assetId) {
				throw new ApiError(
					ApiErrorCode.VALIDATION,
					"Avatar URL does not reference a media asset",
				);
			}
			const asset = await mediaAssetDao.findById(assetId);
			if (asset?.kind !== "avatar" || asset.ownerUserId !== userId) {
				throw new ApiError(ApiErrorCode.ASSET_NOT_FOUND, "Avatar not found");
			}
			const deleted = await mediaAssetDao.deleteById(asset.id);
			if (deleted && storage) {
				try {
					await storage.remove(asset.key);
				} catch (error) {
					logger.error("avatar delete failed", {
						component: "media",
						key: asset.key,
						err: error,
					});
				}
			}
			return { deleted };
		},

		presignOrgLogo: async (
			orgId: string,
			userId: string,
			input: AvatarPresignInput,
		): Promise<PresignedMedia> => {
			assertImage(input.contentType, input.size);
			const assetId = crypto.randomUUID();
			const key = `orgs/${orgId}/logo/${assetId}.${extensionFor(input.contentType)}`;
			return reserve({
				kind: "org_logo",
				orgId,
				userId,
				key,
				assetId,
				input,
			});
		},

		registerOrgLogo: async (
			orgId: string,
			userId: string,
			input: MediaRegisterInput,
			requestUrl: string,
		): Promise<RegisteredMedia> =>
			registerReserved({
				kind: "org_logo",
				orgId,
				userId,
				expectedPrefix: `orgs/${orgId}/logo/`,
				input,
				requestUrl,
			}),

		deleteOrgLogo: async (orgId: string, url: string) => {
			const assetId = assetIdFromUrl(url);
			if (!assetId) {
				throw new ApiError(
					ApiErrorCode.VALIDATION,
					"Logo URL does not reference a media asset",
				);
			}
			const asset = await mediaAssetDao.findById(assetId);
			if (asset?.kind !== "org_logo" || asset.orgId !== orgId) {
				throw new ApiError(
					ApiErrorCode.ASSET_NOT_FOUND,
					"Organization logo not found",
				);
			}
			const deleted = await mediaAssetDao.deleteById(asset.id);
			if (deleted && storage) {
				try {
					await storage.remove(asset.key);
				} catch (error) {
					logger.error("logo delete failed", {
						component: "media",
						key: asset.key,
						err: error,
					});
				}
			}
			return { deleted };
		},

		getMedia: async (assetId: string): Promise<MediaObject> => {
			const asset = await mediaAssetDao.findById(assetId);
			if (!asset || !PUBLIC_MEDIA_KINDS.has(asset.kind)) {
				throw new ApiError(ApiErrorCode.ASSET_NOT_FOUND, "Media not found");
			}
			const s3 = requireStorage(storage);
			const object = await s3.get(asset.key);
			if (!object) {
				throw new ApiError(ApiErrorCode.ASSET_NOT_FOUND, "Media not found");
			}
			return {
				body: object.body,
				contentType: asset.contentType,
				contentLength: object.contentLength ?? asset.size,
				etag: object.etag,
			};
		},
	};
};

export type MediaService = ReturnType<typeof createMediaService>;
