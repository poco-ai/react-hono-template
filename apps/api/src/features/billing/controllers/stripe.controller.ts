import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { Context } from "hono";
import type Stripe from "stripe";
import { logger } from "../../../core/lib/logger";
import { fail, ok } from "../../../core/lib/response";
import {
	isStripeConfigured,
	type StripeSetup,
	stripeUnavailableMessage,
} from "../lib/stripe";
import type { BillingService } from "../services/billing.service";

export const createStripeController = ({
	service,
	stripeSetup,
}: {
	service: BillingService;
	stripeSetup: StripeSetup;
}) => ({
	webhook: async (c: Context) => {
		if (!isStripeConfigured(stripeSetup)) {
			return fail(
				c,
				ApiErrorCode.SERVICE_UNAVAILABLE,
				stripeUnavailableMessage(stripeSetup),
				503,
			);
		}
		const payload = await c.req.text();
		const signature = c.req.header("stripe-signature") ?? "";
		let event: Stripe.Event;
		try {
			event = await stripeSetup.context.client.webhooks.constructEventAsync(
				payload,
				signature,
				stripeSetup.context.webhookSecret,
			);
		} catch (err) {
			logger.error("stripe webhook signature verification failed", {
				component: "stripe",
				err,
			});
			// Signature failures are malformed webhook input, not billing errors.
			throw new ApiError(
				ApiErrorCode.VALIDATION,
				"Invalid Stripe webhook signature",
			);
		}
		await service.handleWebhookEvent(event);
		return ok(c, { received: true });
	},
});
