import assert from "node:assert/strict";
import type { AiDaos } from "../src/features/ai/module";

export async function verifyAiDaos(
	{ aiConversationDao, aiUsageDao }: AiDaos,
	orgId: string,
	userId: string,
	id: string,
) {
	const createConversation = (suffix: string) =>
		aiConversationDao.create({
			id: `smoke-${id}-${suffix}`,
			orgId,
			userId,
			title: suffix,
			contextType: null,
			contextId: null,
		});
	const first = await createConversation("first");
	const second = await createConversation("second");
	await aiConversationDao.update(orgId, userId, first.id, { pinned: true });
	const pinned = await aiConversationDao.findById(orgId, userId, first.id);
	assert.ok(pinned);
	assert.equal(pinned.pinned, true);
	const page = await aiConversationDao.listByUser(orgId, userId, {
		limit: 1,
		cursor: {
			pinned: pinned.pinned,
			activityAt: Date.parse(pinned.createdAt),
			id: pinned.id,
		},
	});
	assert.deepEqual(
		page.items.map((item) => item.id),
		[second.id],
	);

	const day = new Date().toISOString().slice(0, 10);
	await aiUsageDao.record({
		orgId,
		userId,
		day,
		requests: 1,
		inputTokens: 2,
		outputTokens: 3,
		toolCalls: 4,
	});
	assert.deepEqual(await aiUsageDao.sumBetween(orgId, day, day), {
		requests: 1,
		inputTokens: 2,
		outputTokens: 3,
		toolCalls: 4,
	});
}
