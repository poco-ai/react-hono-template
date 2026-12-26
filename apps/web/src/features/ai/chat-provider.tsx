import { useChat } from "@ai-sdk/react";
import type {
	AiContextSnapshot,
	AiConversationDto,
	AiConversationListDto,
	AiUsageSummaryDto,
} from "@api/features/ai/dto/ai.dto";
import { useHotkey } from "@tanstack/react-hotkeys";
import {
	type UseQueryResult,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useMatchRoute } from "@tanstack/react-router";
import type { ChatStatus, UIMessage } from "ai";
import {
	getToolName,
	isDynamicToolUIPart,
	isToolUIPart,
	lastAssistantMessageIsCompleteWithApprovalResponses,
} from "ai";
import {
	createContext,
	type ReactNode,
	type Ref,
	useCallback,
	useContext,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type AiChatContextInput,
	aiConversationDetailQuery,
	aiConversationListQuery,
	aiErrorCode,
	aiSettingsQuery,
	aiTimezone,
	aiUsageQuery,
	createAiChatTransport,
	hasAiWriteTool,
	invalidateAiConversationQueries,
	invalidateAiWriteCaches,
	toUIMessage,
	useCreateAiConversation,
} from "@/features/ai/data";
import { issueQuery } from "@/features/issues/data";
import { projectsQuery } from "@/features/projects/data";
import { APP_HOTKEYS } from "@/lib/hotkeys";
import { safeLocalStorageGet, safeLocalStorageSet } from "@/lib/safe-storage";

const PANEL_STORAGE_PREFIX = "ai:panel:";

export type AiAvailability =
	| "loading"
	| "ready"
	| "deployment-disabled"
	| "disabled"
	| "unconfigured"
	| "unavailable";

type ChatRuntimeState = {
	conversationId: string | null;
	messages: UIMessage[];
	status: ChatStatus;
	error: Error | undefined;
};

const EMPTY_RUNTIME: ChatRuntimeState = {
	conversationId: null,
	messages: [],
	status: "ready",
	error: undefined,
};

export type AiPendingApproval = {
	toolCallId: string;
	approvalId: string;
	toolName: string;
	input: unknown;
};

export type AiAmbientContext = AiChatContextInput & { label?: string };

type ChatRuntimeHandle = {
	sendMessage: (text: string) => Promise<void>;
	stop: () => Promise<void>;
	addToolApprovalResponse: (args: {
		id: string;
		approved: boolean;
	}) => Promise<void>;
};

export type AiChatContextValue = {
	orgId: string;
	activeConversationId: string | null;
	activeConversation: AiConversationDto | null;
	conversationLoading: boolean;
	setActiveConversation: (id: string | null) => void;
	messages: UIMessage[];
	status: ChatStatus;
	streaming: boolean;
	error: Error | undefined;
	sendPrompt: (text: string) => Promise<string | null>;
	stop: () => void;
	addToolApprovalResponse: (args: { id: string; approved: boolean }) => void;
	pendingApprovals: AiPendingApproval[];
	conversations: UseQueryResult<AiConversationListDto>;
	usage: UseQueryResult<AiUsageSummaryDto>;
	usagePercent: number;
	availability: AiAvailability;
	panelOpen: boolean;
	setPanelOpen: (open: boolean) => void;
	togglePanel: () => void;
	newChat: () => void;
	/** Project/issue context of the current route (used by the side panel). */
	ambientContext: AiAmbientContext | null;
	/** Friendly label for the route context, even while its id still loads. */
	ambientContextLabel: string | null;
	/** Context stored on the active conversation (used by the `/ai` page). */
	conversationContext: AiContextSnapshot | null;
};

const AiChatContext = createContext<AiChatContextValue | null>(null);

function readPanelState(orgId: string): boolean {
	if (safeLocalStorageGet(`${PANEL_STORAGE_PREFIX}${orgId}`) !== "1") {
		return false;
	}
	try {
		// Restoring the panel over the mobile tab bar on load is jarring; keep
		// the flag persisted so desktop reloads still reopen the panel.
		return !window.matchMedia("(max-width: 767px)").matches;
	} catch {
		return false;
	}
}

function writePanelState(orgId: string, open: boolean): void {
	safeLocalStorageSet(`${PANEL_STORAGE_PREFIX}${orgId}`, open ? "1" : "0");
}

function pendingApprovalsOf(messages: UIMessage[]): AiPendingApproval[] {
	const approvals: AiPendingApproval[] = [];
	for (const message of messages) {
		for (const part of message.parts) {
			if (!isToolUIPart(part) && !isDynamicToolUIPart(part)) {
				continue;
			}
			if (part.state !== "approval-requested") {
				continue;
			}
			approvals.push({
				toolCallId: part.toolCallId,
				approvalId: part.approval.id,
				toolName: getToolName(part),
				input: "input" in part ? part.input : undefined,
			});
		}
	}
	return approvals;
}

function ChatRuntime({
	ref,
	conversationId,
	initialMessages,
	transport,
	pendingPrompt,
	onStateChange,
	onSettled,
}: {
	ref?: Ref<ChatRuntimeHandle>;
	conversationId: string | null;
	initialMessages: UIMessage[];
	transport: ReturnType<typeof createAiChatTransport>;
	pendingPrompt: (id: string | null) => string | null;
	onStateChange: (
		conversationId: string | null,
		state: ChatRuntimeState,
	) => void;
	onSettled: (messages: UIMessage[], forceWriteInvalidation: boolean) => void;
}) {
	const chat = useChat<UIMessage>({
		id: conversationId ?? "new",
		messages: initialMessages,
		transport,
		// Batch streaming token updates; the list re-renders at most every 50ms.
		throttle: 50,
		sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
		onFinish: ({ messages }) => onSettled(messages, false),
		// A stream error can happen after a write tool already ran, so refresh
		// business caches defensively.
		onError: () => onSettled(chat.messages, true),
	});

	useImperativeHandle(
		ref,
		() => ({
			sendMessage: (text: string) => chat.sendMessage({ text }),
			stop: () => chat.stop(),
			addToolApprovalResponse: async (args) => {
				await chat.addToolApprovalResponse(args);
			},
		}),
		[chat],
	);

	const { messages, status, error } = chat;
	useEffect(() => {
		onStateChange(conversationId, { conversationId, messages, status, error });
	}, [conversationId, messages, status, error, onStateChange]);

	// A prompt typed before the conversation existed is flushed once the
	// (re)keyed runtime has the empty conversation loaded. The timeout keeps
	// StrictMode's effect replay from sending twice, and refs keep streaming
	// updates from resetting the pending timer.
	const consumedRef = useRef(false);
	const chatRef = useRef(chat);
	const pendingPromptRef = useRef(pendingPrompt);
	chatRef.current = chat;
	pendingPromptRef.current = pendingPrompt;
	useEffect(() => {
		if (consumedRef.current) {
			return;
		}
		const timer = window.setTimeout(() => {
			consumedRef.current = true;
			const prompt = pendingPromptRef.current(conversationId);
			if (prompt) {
				void chatRef.current.sendMessage({ text: prompt });
			}
		}, 0);
		return () => window.clearTimeout(timer);
	}, [conversationId]);

	return null;
}

export function AiChatProvider({
	orgId,
	children,
}: {
	orgId: string;
	children: ReactNode;
}) {
	const queryClient = useQueryClient();
	const matchRoute = useMatchRoute();

	const [activeConversationId, setActiveConversationId] = useState<
		string | null
	>(null);
	const [runtimeState, setRuntimeState] =
		useState<ChatRuntimeState>(EMPTY_RUNTIME);
	const [panelOpen, setPanelOpenState] = useState(() => readPanelState(orgId));
	const runtimeRef = useRef<ChatRuntimeHandle>(null);
	const pendingPromptRef = useRef<{ id: string; text: string } | null>(null);
	const createRequest = useRef<object | null>(null);

	// ---------------------------------------------------------------------
	// Ambient context from the current route (panel); the `/ai` page relies on
	// the conversation's stored context instead.
	// ---------------------------------------------------------------------
	const projectMatch = matchRoute({
		to: "/orgs/$orgId/projects/$projectId",
		includeSearch: false,
	});
	const issueMatch = matchRoute({
		to: "/orgs/$orgId/projects/$projectId/$issueNumber",
		includeSearch: false,
	});
	const aiIndexMatch = matchRoute({ to: "/orgs/$orgId/ai" });
	const aiConversationMatch = matchRoute({
		to: "/orgs/$orgId/ai/$conversationId",
	});
	const onAiRoute = Boolean(aiIndexMatch) || Boolean(aiConversationMatch);

	const matchedProjectId =
		projectMatch !== false ? projectMatch.projectId : undefined;
	const matchedIssueProjectId =
		issueMatch !== false ? issueMatch.projectId : undefined;
	const matchedIssueNumberStr =
		issueMatch !== false ? issueMatch.issueNumber : undefined;
	const issueNumber = matchedIssueNumberStr ? Number(matchedIssueNumberStr) : 0;

	const aiSettings = useQuery(aiSettingsQuery(orgId));
	const aiOperational = Boolean(
		aiSettings.data?.provider.enabled && aiSettings.data?.settings.enabled,
	);
	const aiActive = aiOperational && (panelOpen || onAiRoute);
	const conversations = useQuery({
		...aiConversationListQuery(orgId),
		enabled: aiActive,
	});
	const usage = useQuery({
		...aiUsageQuery(orgId),
		enabled: aiActive,
	});
	const detailQuery = useQuery({
		...aiConversationDetailQuery(orgId, activeConversationId ?? ""),
		enabled: aiOperational && activeConversationId !== null,
	});
	const createConversation = useCreateAiConversation(orgId);

	const issue = useQuery({
		...issueQuery(orgId, matchedIssueProjectId ?? "", issueNumber),
		enabled:
			matchedIssueProjectId !== undefined &&
			Number.isInteger(issueNumber) &&
			issueNumber > 0,
	});
	const projects = useQuery({
		...projectsQuery(orgId),
		enabled:
			matchedProjectId !== undefined || matchedIssueProjectId !== undefined,
	});

	const ambientContext = useMemo<AiAmbientContext | null>(() => {
		if (matchedIssueProjectId) {
			if (!issue.data) {
				return null;
			}
			return {
				type: "issue",
				id: issue.data.id,
				label: `#${issue.data.number} ${issue.data.title}`,
			};
		}
		if (matchedProjectId) {
			const project = (projects.data ?? []).find(
				(entry) => entry.id === matchedProjectId,
			);
			return {
				type: "project",
				id: matchedProjectId,
				label: project ? `${project.key} ${project.name}` : undefined,
			};
		}
		return null;
	}, [matchedIssueProjectId, matchedProjectId, issue.data, projects.data]);

	// The chip should show something while the route context is still resolving.
	const ambientContextLabel = useMemo(() => {
		if (matchedIssueProjectId) {
			return issue.data
				? `#${issue.data.number} ${issue.data.title}`
				: `#${matchedIssueNumberStr ?? ""}`;
		}
		if (matchedProjectId) {
			return (
				(projects.data ?? []).find((entry) => entry.id === matchedProjectId)
					?.name ?? null
			);
		}
		return null;
	}, [
		matchedIssueProjectId,
		matchedIssueNumberStr,
		matchedProjectId,
		issue.data,
		projects.data,
	]);

	// ---------------------------------------------------------------------
	// Conversation detail / context
	// ---------------------------------------------------------------------
	const detail = detailQuery.data;
	const detailReady = activeConversationId === null || detail !== undefined;
	const initialMessages = useMemo(
		() => detail?.messages.map(toUIMessage) ?? [],
		[detail],
	);

	const conversationContext = useMemo<AiContextSnapshot | null>(() => {
		if (!detail) {
			return null;
		}
		for (let index = detail.messages.length - 1; index >= 0; index -= 1) {
			const context = detail.messages[index].context;
			if (context) {
				return context;
			}
		}
		const { conversation } = detail;
		if (conversation.contextType && conversation.contextId) {
			return {
				type: conversation.contextType as AiContextSnapshot["type"],
				id: conversation.contextId,
			};
		}
		return null;
	}, [detail]);

	// ---------------------------------------------------------------------
	// Transport (rebuilt when the conversation or ambient context changes)
	// ---------------------------------------------------------------------
	const ambientType = ambientContext?.type;
	const ambientId = ambientContext?.id;
	const transport = useMemo(
		() =>
			createAiChatTransport({
				orgId,
				conversationId: activeConversationId ?? "",
				context:
					ambientType && ambientId
						? { type: ambientType, id: ambientId }
						: null,
				timezone: aiTimezone(),
			}),
		[orgId, activeConversationId, ambientType, ambientId],
	);

	const onSettled = useCallback(
		(messages: UIMessage[], forceWriteInvalidation: boolean) => {
			void invalidateAiConversationQueries(
				queryClient,
				orgId,
				activeConversationId ?? undefined,
			);
			if (forceWriteInvalidation || hasAiWriteTool(messages)) {
				void invalidateAiWriteCaches(queryClient, orgId);
			}
		},
		[queryClient, orgId, activeConversationId],
	);

	const onRuntimeState = useCallback(
		(_conversationId: string | null, state: ChatRuntimeState) => {
			setRuntimeState(state);
		},
		[],
	);

	const consumePendingPrompt = useCallback((id: string | null) => {
		const prompt = pendingPromptRef.current;
		if (!prompt || prompt.id !== id) return null;
		pendingPromptRef.current = null;
		return prompt.text;
	}, []);

	// A failed detail fetch leaves the pending prompt unsent; discard it.
	useEffect(() => {
		if (detailQuery.isError) {
			pendingPromptRef.current = null;
		}
	}, [detailQuery.isError]);

	const setActiveConversation = useCallback((id: string | null) => {
		pendingPromptRef.current = null;
		createRequest.current = null;
		setActiveConversationId(id);
	}, []);

	const newChat = useCallback(() => {
		pendingPromptRef.current = null;
		createRequest.current = null;
		setActiveConversationId(null);
	}, []);

	// ---------------------------------------------------------------------
	// Panel state (per-org, persisted; Cmd/Ctrl+J toggles). OrgLayout keys
	// this provider by `orgId`, so org switches remount cleanly.
	// ---------------------------------------------------------------------
	const setPanelOpen = useCallback(
		(open: boolean) => {
			setPanelOpenState(open);
			writePanelState(orgId, open);
		},
		[orgId],
	);

	const togglePanel = useCallback(() => {
		setPanelOpenState((previous) => {
			const next = !previous;
			writePanelState(orgId, next);
			return next;
		});
	}, [orgId]);

	useHotkey(APP_HOTKEYS.toggleAiPanel.hotkey, togglePanel, {
		// Keep the browser default suppressed on /ai too, where the panel is
		// already visible and there is nothing to toggle.
		enabled: !onAiRoute,
		preventDefault: "always",
	});

	// ---------------------------------------------------------------------
	// Availability / usage
	// ---------------------------------------------------------------------
	const availability = useMemo<AiAvailability>(() => {
		if (aiSettings.isPending) {
			return "loading";
		}
		if (aiSettings.data) {
			if (!aiSettings.data.provider.enabled) {
				return "deployment-disabled";
			}
			if (!aiSettings.data.settings.enabled) {
				return "disabled";
			}
			return aiSettings.data.provider.configured ? "ready" : "unconfigured";
		}
		if (usage.data) {
			if (!usage.data.provider.enabled) {
				return "deployment-disabled";
			}
			if (!usage.data.enabled) {
				return "disabled";
			}
			return usage.data.provider.configured ? "ready" : "unconfigured";
		}
		if (
			aiErrorCode(aiSettings.error) === "AI_DISABLED" ||
			aiErrorCode(usage.error) === "AI_DISABLED"
		) {
			return "disabled";
		}
		return "unavailable";
	}, [
		aiSettings.isPending,
		aiSettings.data,
		aiSettings.error,
		usage.data,
		usage.error,
	]);

	const usagePercent = useMemo(() => {
		if (!usage.data || usage.data.limits.monthlyTokens <= 0) {
			return 0;
		}
		return Math.min(
			100,
			Math.round(
				(usage.data.totalTokens / usage.data.limits.monthlyTokens) * 100,
			),
		);
	}, [usage.data]);

	// ---------------------------------------------------------------------
	// Runtime bridge
	// ---------------------------------------------------------------------
	const sendPrompt = useCallback(
		async (text: string): Promise<string | null> => {
			const prompt = text.trim();
			if (!prompt || availability !== "ready") {
				return null;
			}

			if (activeConversationId) {
				const runtime = runtimeRef.current;
				if (!runtime) {
					return null;
				}
				await runtime.sendMessage(prompt);
				return activeConversationId;
			}

			if (createRequest.current || createConversation.isPending) {
				return null;
			}

			const request = {};
			createRequest.current = request;
			try {
				const conversation = await createConversation.mutateAsync(
					ambientContext
						? { contextType: ambientContext.type, contextId: ambientContext.id }
						: {},
				);
				if (createRequest.current !== request) return null;
				pendingPromptRef.current = { id: conversation.id, text: prompt };
				setActiveConversationId(conversation.id);
				return conversation.id;
			} catch {
				return null;
			} finally {
				if (createRequest.current === request) createRequest.current = null;
			}
		},
		[activeConversationId, ambientContext, availability, createConversation],
	);

	const stop = useCallback(() => {
		void runtimeRef.current?.stop();
	}, []);

	const addToolApprovalResponse = useCallback(
		(args: { id: string; approved: boolean }) => {
			void runtimeRef.current?.addToolApprovalResponse(args);
		},
		[],
	);

	const activeRuntime = runtimeState.conversationId === activeConversationId;
	const messages = detailReady
		? activeRuntime
			? runtimeState.messages
			: initialMessages
		: [];
	const status = activeRuntime ? runtimeState.status : "ready";
	const error =
		(activeRuntime ? runtimeState.error : undefined) ??
		createConversation.error ??
		(activeConversationId && detailQuery.isError
			? (detailQuery.error as Error)
			: undefined) ??
		undefined;

	const pendingApprovals = useMemo(
		() => pendingApprovalsOf(messages),
		[messages],
	);

	const value = useMemo<AiChatContextValue>(
		() => ({
			orgId,
			activeConversationId,
			activeConversation: detail?.conversation ?? null,
			conversationLoading:
				activeConversationId !== null && detailQuery.isPending,
			setActiveConversation,
			messages,
			status,
			streaming: status === "submitted" || status === "streaming",
			error,
			sendPrompt,
			stop,
			addToolApprovalResponse,
			pendingApprovals,
			conversations,
			usage,
			usagePercent,
			availability,
			panelOpen,
			setPanelOpen,
			togglePanel,
			newChat,
			ambientContext,
			ambientContextLabel,
			conversationContext,
		}),
		[
			orgId,
			activeConversationId,
			detail,
			detailQuery.isPending,
			setActiveConversation,
			messages,
			status,
			error,
			sendPrompt,
			stop,
			addToolApprovalResponse,
			pendingApprovals,
			conversations,
			usage,
			usagePercent,
			availability,
			panelOpen,
			setPanelOpen,
			togglePanel,
			newChat,
			ambientContext,
			ambientContextLabel,
			conversationContext,
		],
	);

	return (
		<AiChatContext.Provider value={value}>
			{detailReady ? (
				<ChatRuntime
					key={activeConversationId ?? "new"}
					ref={runtimeRef}
					conversationId={activeConversationId}
					initialMessages={initialMessages}
					transport={transport}
					pendingPrompt={consumePendingPrompt}
					onStateChange={onRuntimeState}
					onSettled={onSettled}
				/>
			) : null}
			{children}
		</AiChatContext.Provider>
	);
}

export function useAiChat(): AiChatContextValue {
	const value = useContext(AiChatContext);
	if (!value) {
		throw new Error("useAiChat must be used within AiChatProvider");
	}
	return value;
}
