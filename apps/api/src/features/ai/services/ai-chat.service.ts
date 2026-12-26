import {
	ApiError,
	ApiErrorCode,
	PLANS,
	redactAuditValue,
} from "@workspace/shared";
import {
	convertToModelMessages,
	isTextUIPart,
	type LanguageModelUsage,
	stepCountIs,
	streamText,
	type UIMessage,
} from "ai";
import type { OrganizationDao } from "../../../core/dao/organization.dao";
import type { BackgroundFn } from "../../../core/lib/background";
import { sha256Hex } from "../../../core/lib/crypto";
import { logger } from "../../../core/lib/logger";
import type { AiQuotaGuard } from "../../../core/lib/ports/quota";
import type { PlanService } from "../../../core/services/plan.service";
import type { CapabilityExecutor } from "../../capabilities/executor";
import type { CapabilityContext } from "../../capabilities/types";
import { dropUnverifiedToolParts, verifyApprovalResponses } from "../approvals";
import type { AiContextDaos, AiContextRequest } from "../context";
import { resolveAiContext } from "../context";
import type { AiMessageDao } from "../dao/ai-message.dao";
import type { AiToolCallDao } from "../dao/ai-tool-call.dao";
import type { AiContextType, AiToolCallStatus } from "../dto/ai.dto";
import { buildSystemPrompt } from "../prompt";
import type { AiProvider, AiProviderInfo } from "../provider";
import { buildChatTools } from "../tools";
import type { AiConversationService } from "./ai-conversation.service";
import { type AiUsageService, estimateTokens } from "./ai-usage.service";
import type { OrgAiSettingsService } from "./org-ai-settings.service";

const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const INPUT_SUMMARY_LENGTH = 300;

type EmittedToolCall = {
	toolName: string;
	input: unknown;
	status: AiToolCallStatus;
};

const textOfParts = (parts: UIMessage["parts"]): string =>
	parts
		.map((part) => (isTextUIPart(part) ? part.text : ""))
		.join("\n")
		.trim();

const utf8Encoder = new TextEncoder();

const weightedTextSize = (text: string): number =>
	utf8Encoder.encode(text).byteLength;

const estimateMessageChars = (messages: UIMessage[]): number =>
	messages.reduce((total, message) => {
		for (const part of message.parts) {
			if (isTextUIPart(part)) {
				total += weightedTextSize(part.text);
			} else {
				if ("input" in part && part.input !== undefined) {
					try {
						total += weightedTextSize(JSON.stringify(part.input));
					} catch {
						// ignore non-serializable inputs in the estimate
					}
				}
				if ("output" in part && part.output !== undefined) {
					try {
						total += weightedTextSize(JSON.stringify(part.output));
					} catch {
						// ignore non-serializable outputs in the estimate
					}
				}
			}
		}
		return total;
	}, 0);

const idempotencyKeyOf = (input: unknown): string | null => {
	if (input && typeof input === "object" && "idempotencyKey" in input) {
		const value = (input as { idempotencyKey?: unknown }).idempotencyKey;
		if (typeof value === "string" && value.trim().length > 0) {
			return value.trim();
		}
	}
	return null;
};

const summarizeInput = (input: unknown): string | null => {
	if (input === undefined) return null;
	try {
		const json = JSON.stringify(input);
		return json.length > INPUT_SUMMARY_LENGTH
			? `${json.slice(0, INPUT_SUMMARY_LENGTH)}…`
			: json;
	} catch {
		return null;
	}
};

export type AiChatInput = {
	orgId: string;
	userId: string;
	orgRole: string;
	conversationId: string;
	messages: UIMessage[];
	context?: AiContextRequest;
	timezone?: string;
	locale: "en" | "zh";
	background: BackgroundFn;
	abortSignal?: AbortSignal;
};

export const createAiChatService = ({
	conversationService,
	messageDao,
	toolCallDao,
	usageService,
	quota,
	settingsService,
	capabilityLayer,
	plans,
	organizationDao,
	contextDaos,
	provider,
	webBaseUrl,
}: {
	conversationService: AiConversationService;
	messageDao: AiMessageDao;
	toolCallDao: AiToolCallDao;
	usageService: AiUsageService;
	quota?: AiQuotaGuard;
	settingsService: OrgAiSettingsService;
	capabilityLayer: CapabilityExecutor;
	plans: PlanService;
	organizationDao: Pick<OrganizationDao, "findById">;
	contextDaos: AiContextDaos;
	provider: { info: AiProviderInfo; create: () => AiProvider };
	webBaseUrl: string;
}) => {
	const loadOverview = async (orgId: string) => {
		const [plan, settings] = await Promise.all([
			plans.getPlanForOrg(orgId),
			settingsService.get(orgId),
		]);
		const summary = await usageService.monthSummary(orgId, plan);
		return { summary, settings };
	};

	const prepareChatRequest = async (input: AiChatInput) => {
		const { orgId, userId, conversationId } = input;
		const conversation = await conversationService.requireConversation(
			orgId,
			userId,
			conversationId,
		);

		// The system prompt is server-owned; ignore any client system messages.
		const clientMessages = input.messages.filter(
			(message) => message.role === "user" || message.role === "assistant",
		);
		if (clientMessages.length === 0) {
			throw new ApiError(
				ApiErrorCode.AI_MESSAGE_INVALID,
				"Chat messages are not valid UI messages.",
			);
		}

		const settings = await settingsService.get(orgId);
		const providerInfo = provider.info;
		if (!providerInfo.enabled || !settings.enabled) {
			throw new ApiError(
				ApiErrorCode.AI_DISABLED,
				"AI is disabled for this organization.",
			);
		}
		if (!providerInfo.configured) {
			throw new ApiError(
				ApiErrorCode.AI_NOT_CONFIGURED,
				"AI provider is not configured.",
			);
		}
		const providerInstance = provider.create();

		const requestContext: AiContextRequest | undefined =
			input.context?.type && input.context.id
				? input.context
				: conversation.contextType && conversation.contextId
					? {
							type: conversation.contextType as AiContextType,
							id: conversation.contextId,
						}
					: undefined;
		const context = await resolveAiContext(orgId, requestContext, contextDaos);

		const messages = await dropUnverifiedToolParts(
			clientMessages,
			toolCallDao,
			orgId,
			conversationId,
		);

		const plan = await plans.getPlanForOrg(orgId);
		const maxOutputTokens =
			providerInfo.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
		const estimatedInputTokens = Math.ceil(estimateMessageChars(messages) / 4);
		const assistantId = crypto.randomUUID();
		const reservationKey = `ai:${assistantId}`;
		if (quota) {
			await quota.authorize({
				orgId,
				meter: "ai.tokens",
				quantity: estimatedInputTokens + maxOutputTokens,
				idempotencyKey: reservationKey,
				actor: { actorType: "user", actorId: userId },
				dimensions: { surface: "chat", conversationId },
			});
		} else {
			await usageService.assertWithinQuota(
				orgId,
				plan,
				estimatedInputTokens + maxOutputTokens,
			);
		}

		return {
			conversation,
			clientMessages,
			settings,
			providerInfo,
			providerInstance,
			context,
			messages,
			plan,
			estimatedInputTokens,
			assistantId,
			reservation: { orgId, idempotencyKey: reservationKey },
		};
	};

	const createReservationFinalizer = (reservation: {
		orgId: string;
		idempotencyKey: string;
	}) => {
		let finalizationStarted = false;
		const finalizeOnce = async (finalize: () => Promise<void>) => {
			if (finalizationStarted) return;
			finalizationStarted = true;
			await finalize();
		};
		const release = async () => {
			if (!quota) return;
			try {
				await finalizeOnce(() => quota.release(reservation));
			} catch (error) {
				// Do not replace the original chat error with a cleanup failure.
				logger.error("failed to release token reservation", {
					component: "ai",
					err: error,
				});
			}
		};
		return { finalizeOnce, release };
	};

	const persistUserTurn = async ({
		input,
		messages,
		context,
		now,
	}: {
		input: AiChatInput;
		messages: UIMessage[];
		context: Awaited<ReturnType<typeof resolveAiContext>>;
		now: Date;
	}) => {
		const { orgId, userId, conversationId } = input;
		const userMessages = messages.filter((message) => message.role === "user");
		const latestUserMessage = userMessages[userMessages.length - 1];
		await messageDao.insertManyIfAbsent(
			userMessages.map((message, index) => ({
				id: message.id,
				conversationId,
				orgId,
				userId,
				role: "user",
				parts: message.parts,
				status: "complete",
				model: null,
				context: message === latestUserMessage ? context : null,
				createdAt: new Date(now.getTime() - (userMessages.length - 1 - index)),
			})),
		);
		if (latestUserMessage) {
			await conversationService.setTitleIfEmpty(
				orgId,
				userId,
				conversationId,
				textOfParts(latestUserMessage.parts),
			);
		}
		await conversationService.touch(orgId, userId, conversationId, {
			lastMessageAt: now,
		});
	};

	const persistToolCalls = async ({
		input,
		emittedToolCalls,
	}: {
		input: AiChatInput;
		emittedToolCalls: Map<string, EmittedToolCall>;
	}): Promise<void> => {
		const { orgId, userId, conversationId } = input;
		for (const [
			id,
			{ toolName, input: toolInput, status },
		] of emittedToolCalls) {
			const capability = capabilityLayer.get(toolName);
			if (!capability) continue;
			try {
				await toolCallDao.upsert({
					id,
					orgId,
					userId,
					conversationId,
					surface: "chat",
					toolName: capability.name,
					effect: capability.effect,
					status,
					inputHash: await sha256Hex(JSON.stringify(toolInput ?? null)),
					inputSummary: summarizeInput(redactAuditValue(toolInput)),
					idempotencyKey: idempotencyKeyOf(toolInput),
					errorCode: status === "failed" ? ApiErrorCode.AI_TOOL_FAILED : null,
				});
			} catch (err) {
				// A duplicate idempotency key must not break the response stream.
				logger.error("failed to persist tool call", {
					component: "ai",
					toolName: capability.name,
					err,
				});
			}
		}
	};

	const settleAndPersistTurn = async ({
		input,
		assistantId,
		modelId,
		estimatedInputTokens,
		finalUsage,
		emittedToolCalls,
		responseMessage,
		isAborted,
		outcomeStatus,
		finalizeOnce,
		release,
	}: {
		input: AiChatInput;
		assistantId: string;
		modelId: string | null;
		estimatedInputTokens: number;
		finalUsage: LanguageModelUsage | undefined;
		emittedToolCalls: Map<string, EmittedToolCall>;
		responseMessage: UIMessage;
		isAborted: boolean;
		outcomeStatus: string;
		finalizeOnce: (finalize: () => Promise<void>) => Promise<void>;
		release: () => Promise<void>;
	}) => {
		const { orgId, userId, conversationId } = input;
		const messageText = textOfParts(responseMessage.parts);
		const observedInput = finalUsage?.inputTokens ?? 0;
		const observedOutput = finalUsage?.outputTokens ?? 0;
		const streamedOutputTokens = estimateTokens(messageText);
		const inputTokens =
			observedInput > 0 ? observedInput : estimatedInputTokens;
		const outputTokens =
			observedOutput > 0 ? observedOutput : streamedOutputTokens;
		const status =
			outcomeStatus === "completed"
				? "complete"
				: isAborted || outcomeStatus === "aborted"
					? "aborted"
					: "error";

		const toolCalls = [...emittedToolCalls.values()].filter(
			({ toolName, status: toolStatus }) =>
				(toolStatus === "succeeded" || toolStatus === "failed") &&
				capabilityLayer.get(toolName),
		).length;
		const didSpend =
			observedInput > 0 ||
			observedOutput > 0 ||
			streamedOutputTokens > 0 ||
			toolCalls > 0;
		const shouldSettle = status === "complete" || didSpend;

		if (quota) {
			if (shouldSettle) {
				try {
					await finalizeOnce(() =>
						quota.settle({
							orgId,
							idempotencyKey: `ai:${assistantId}`,
							actualQuantity: inputTokens + outputTokens,
							aiUsage: { userId, inputTokens, outputTokens, toolCalls },
						}),
					);
				} catch (error) {
					// Settlement can commit before its usage record fails. Do not
					// release on an ambiguous failure or skip message persistence.
					logger.error("failed to settle token reservation", {
						component: "ai",
						err: error,
					});
				}
			} else {
				await release();
			}
		}

		try {
			await messageDao.upsertAssistant({
				id: responseMessage.id || assistantId,
				conversationId,
				orgId,
				userId,
				parts: responseMessage.parts,
				status,
				model: modelId,
				inputTokens,
				outputTokens,
			});

			await persistToolCalls({ input, emittedToolCalls });

			if (!quota && shouldSettle) {
				await usageService.record({
					orgId,
					userId,
					inputTokens,
					outputTokens,
					toolCalls,
				});
			}
			await conversationService.touch(orgId, userId, conversationId, {
				lastMessageAt: new Date(),
				model: modelId,
			});
		} catch (err) {
			logger.error("failed to persist chat result", {
				component: "ai",
				err,
			});
		}
	};

	const chat = async (input: AiChatInput): Promise<Response> => {
		const prepared = await prepareChatRequest(input);
		const reservationControl = createReservationFinalizer(prepared.reservation);

		const startStream = async () => {
			// Claim approvals only after the request is known to be serviceable.
			const approvals = await verifyApprovalResponses(
				prepared.clientMessages,
				toolCallDao,
				input.orgId,
				input.conversationId,
			);

			const now = new Date();
			await persistUserTurn({
				input,
				messages: prepared.messages,
				context: prepared.context,
				now,
			});

			const modelId =
				prepared.settings.defaultModel ??
				prepared.conversation.model ??
				prepared.providerInfo.modelId ??
				null;
			const model = prepared.providerInstance.resolveModel(modelId);

			const org = await organizationDao.findById(input.orgId);
			if (!org) {
				throw new ApiError(ApiErrorCode.NOT_FOUND, "Organization not found.");
			}

			const capabilityContext: CapabilityContext = {
				orgId: input.orgId,
				actor: {
					userId: input.userId,
					surface: "chat",
					scopes: ["read", "write", "admin"],
					role: input.orgRole as CapabilityContext["actor"]["role"],
				},
				canWrite: true,
				locale: input.locale,
				webBaseUrl,
				background: (task) => {
					input.background(async () => {
						await task();
					});
				},
			};
			const tools = buildChatTools({
				capabilities: capabilityLayer.list(),
				layer: capabilityLayer,
				ctx: capabilityContext,
				approvals,
			});

			let modelMessages: Awaited<ReturnType<typeof convertToModelMessages>>;
			try {
				modelMessages = await convertToModelMessages(prepared.messages, {
					tools,
					ignoreIncompleteToolCalls: true,
				});
			} catch {
				throw new ApiError(
					ApiErrorCode.AI_MESSAGE_INVALID,
					"Chat messages are not valid UI messages.",
				);
			}

			const planMaxSteps = PLANS[prepared.plan].aiMaxSteps;
			const maxSteps = prepared.providerInfo.maxSteps
				? Math.min(planMaxSteps, prepared.providerInfo.maxSteps)
				: planMaxSteps;
			let finalUsage: LanguageModelUsage | undefined;
			// Continuation UI messages include parts from the submitted history.
			// Only a fresh server-side tool event may create or update an audit row.
			const emittedToolCalls = new Map<string, EmittedToolCall>();

			const result = streamText({
				model,
				system: buildSystemPrompt({
					orgName: org.name,
					role: input.orgRole,
					locale: input.locale,
					timezone: input.timezone,
					context: prepared.context,
					now,
				}),
				messages: modelMessages,
				tools,
				stopWhen: stepCountIs(maxSteps),
				maxOutputTokens: prepared.providerInfo.maxOutputTokens ?? undefined,
				abortSignal: input.abortSignal,
				onChunk: ({ chunk }) => {
					if (chunk.type === "tool-approval-request") {
						const { toolCallId, toolName, input: toolInput } = chunk.toolCall;
						emittedToolCalls.set(toolCallId, {
							toolName,
							input: toolInput,
							status: "proposed",
						});
					} else if (
						chunk.type === "tool-error" ||
						(chunk.type === "tool-result" && !chunk.preliminary)
					) {
						emittedToolCalls.set(chunk.toolCallId, {
							toolName: chunk.toolName,
							input: chunk.input,
							status: chunk.type === "tool-error" ? "failed" : "succeeded",
						});
					}
				},
				onEnd: (event) => {
					finalUsage = event.usage;
				},
			});

			return result.toUIMessageStreamResponse({
				originalMessages: prepared.messages,
				generateMessageId: () => prepared.assistantId,
				onError: (error) => {
					logger.error("AI stream error", { component: "ai", err: error });
					return "AI request failed.";
				},
				onEnd: async ({ responseMessage, isAborted, outcome }) => {
					const work = settleAndPersistTurn({
						input,
						assistantId: prepared.assistantId,
						modelId,
						estimatedInputTokens: prepared.estimatedInputTokens,
						finalUsage,
						emittedToolCalls,
						responseMessage,
						isAborted,
						outcomeStatus: outcome.status,
						finalizeOnce: reservationControl.finalizeOnce,
						release: reservationControl.release,
					});
					// Register with Workers waitUntil so abrupt disconnects still
					// finish settlement and persistence.
					input.background(() => work);
					await work;
				},
			});
		};

		try {
			return await startStream();
		} catch (error) {
			await reservationControl.release();
			throw error;
		}
	};

	return {
		chat,
		/**
		 * Aggregate view for the usage panel: the month summary, the plan
		 * limits, provider info and the organization enablement.
		 */
		usageOverview: async (orgId: string) => {
			const { summary, settings } = await loadOverview(orgId);
			return {
				...summary,
				provider: provider.info,
				enabled: settings.enabled,
			};
		},

		/** Aggregate view for the settings panel (settings + usage + provider). */
		settingsOverview: async (orgId: string) => {
			const { summary, settings } = await loadOverview(orgId);
			return {
				settings,
				provider: provider.info,
				usage: summary,
				enabled: settings.enabled,
			};
		},
	};
};

export type AiChatService = ReturnType<typeof createAiChatService>;
