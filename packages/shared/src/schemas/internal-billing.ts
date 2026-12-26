import { z } from "zod";
import { AUDIT_ACTOR_TYPES } from "../audit";
import type { PlanLimits, PlanName } from "../plans";
import { METER_IDS, type MeterId, type QuotaMode } from "../quota";

/**
 * Internal service-to-service billing & quota protocol schemas shared between
 * the central hub (`/internal/billing/*`) and remote child apps (`BILLING_MODE=remote`).
 */

export const internalQuotaActorSchema = z.object({
	actorType: z.enum(AUDIT_ACTOR_TYPES),
	actorId: z.string().min(1).max(200).nullable().optional(),
});

export type InternalQuotaActor = z.infer<typeof internalQuotaActorSchema>;

export const internalQuotaDimensionsSchema = z.record(
	z.string().min(1).max(100),
	z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
);

export type InternalQuotaDimensions = z.infer<
	typeof internalQuotaDimensionsSchema
>;

export const internalQuotaAuthorizeSchema = z.object({
	orgId: z.string().min(1).max(200),
	meter: z.enum(METER_IDS),
	quantity: z.number().int().min(0),
	idempotencyKey: z.string().min(1).max(255),
	actor: internalQuotaActorSchema.optional(),
	dimensions: internalQuotaDimensionsSchema.optional(),
});

export type InternalQuotaAuthorizeInput = z.infer<
	typeof internalQuotaAuthorizeSchema
>;

export const internalQuotaAuthorizeStorageSchema = z.object({
	orgId: z.string().min(1).max(200),
	currentBytes: z.number().int().min(0),
	incomingBytes: z.number().int().min(0),
	idempotencyKey: z.string().min(1).max(255),
	actor: internalQuotaActorSchema.optional(),
});

export type InternalQuotaAuthorizeStorageInput = z.infer<
	typeof internalQuotaAuthorizeStorageSchema
>;

export const internalQuotaSettleSchema = z.object({
	orgId: z.string().min(1).max(200),
	idempotencyKey: z.string().min(1).max(255),
	actualQuantity: z.number().int().min(0),
	consumeAll: z.boolean().optional(),
	aiUsage: z
		.object({
			userId: z.string().min(1).max(200),
			inputTokens: z.number().int().min(0),
			outputTokens: z.number().int().min(0),
			toolCalls: z.number().int().min(0),
		})
		.optional(),
});

export type InternalQuotaSettleInput = z.infer<
	typeof internalQuotaSettleSchema
>;

export const internalQuotaReleaseSchema = z.object({
	orgId: z.string().min(1).max(200),
	idempotencyKey: z.string().min(1).max(255),
});

export type InternalQuotaReleaseInput = z.infer<
	typeof internalQuotaReleaseSchema
>;

export const internalQuotaReconcileGaugeSchema = z.object({
	orgId: z.string().min(1).max(200),
	previousBytes: z.number().int().min(0),
	nextBytes: z.number().int().min(0),
	sourceId: z.string().min(1).max(255),
	actor: internalQuotaActorSchema.optional(),
});

export type InternalQuotaReconcileGaugeInput = z.infer<
	typeof internalQuotaReconcileGaugeSchema
>;

export type InternalQuotaMeterDto = {
	meter: MeterId;
	mode: QuotaMode;
	unit: "tokens" | "bytes";
	included: number;
	used: number;
	reserved: number;
	creditRate: number;
};

export type InternalCreditPoolDto = {
	balance: number;
	reserved: number;
	available: number;
};

export type InternalQuotaOverviewDto = {
	meters: InternalQuotaMeterDto[];
	credits: InternalCreditPoolDto;
};

export type InternalEntitlementsDto = {
	orgId: string;
	plan: PlanName;
	limits: PlanLimits;
	quota: InternalQuotaOverviewDto;
};

export type InternalQuotaAuthorizeResultDto = {
	reserved: true;
	id: string;
	status: string;
};

export type InternalQuotaAuthorizeStorageResultDto = {
	reserved: boolean;
};

export type InternalQuotaSettleResultDto = {
	settled: true;
	won: boolean;
};

export type InternalQuotaReleaseResultDto = {
	released: true;
};

export type InternalQuotaReconcileGaugeResultDto = {
	reconciled: true;
};
