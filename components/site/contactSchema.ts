import { z } from "zod";
export const needValues = [
	"fde",
	"solution",
	"architecture",
	"private",
	"unclear",
] as const;
export type NeedValue = (typeof needValues)[number];
type Validation = {
	name: string;
	email: string;
	company: string;
	phone: string;
	need: string;
	context: string;
};
export function createContactRequestSchema(
	messages: Validation,
	locale: "es" | "en" = "es",
) {
	const maximum = (length: number) =>
		locale === "es"
			? `Usa como máximo ${length} caracteres`
			: `Use no more than ${length} characters`;
	return z.object({
		name: z.string().trim().min(2, messages.name).max(120, maximum(120)),
		email: z.string().trim().email(messages.email).max(180, maximum(180)),
		company: z.string().trim().min(2, messages.company).max(180, maximum(180)),
		phone: z
			.string()
			.trim()
			.regex(/^\+?[\d\s().-]{6,25}$/, messages.phone),
		need: z
			.array(z.enum(needValues))
			.min(1, messages.need)
			.max(needValues.length, messages.need),
		context: z
			.string()
			.trim()
			.min(20, messages.context)
			.max(3000, maximum(3000)),
		website: z.string().trim().max(500).optional().default(""),
		startedAt: z.number().int().positive(),
		source: z
			.string()
			.max(500)
			.regex(/^\/(?!\/)[^\r\n?#\\]*$/)
			.optional()
			.default("/"),
		turnstileToken: z.string().max(2048).optional().default(""),
		landingId: z.string().trim().max(100).optional().default(""),
		landingUrl: z.string().trim().max(2000).optional().default(""),
		utmSource: z.string().trim().max(255).optional().default(""),
		utmMedium: z.string().trim().max(255).optional().default(""),
		utmCampaign: z.string().trim().max(255).optional().default(""),
		utmTerm: z.string().trim().max(255).optional().default(""),
		utmContent: z.string().trim().max(255).optional().default(""),
		gclid: z.string().trim().max(255).optional().default(""),
		gbraid: z.string().trim().max(255).optional().default(""),
		wbraid: z.string().trim().max(255).optional().default(""),
		referrer: z.string().trim().max(2000).optional().default(""),
		idempotencyKey: z.string().trim().max(128).optional().default(""),
	});
}
export const contactAcknowledgmentSchema = z
	.object({
		success: z.literal(true),
		id: z.string().uuid(),
		crmSynced: z.boolean().optional(),
		deduplicated: z.boolean().optional(),
	})
	.strict();
export const contactRequestSchema = createContactRequestSchema({
	name: "Invalid name",
	email: "Invalid email",
	company: "Invalid organisation",
	phone: "Invalid phone",
	need: "Invalid need",
	context: "Invalid context",
});
export type ContactRequest = z.infer<typeof contactRequestSchema>;
