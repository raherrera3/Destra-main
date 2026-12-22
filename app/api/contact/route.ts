import { contactRequestSchema } from "@/components/site/contactSchema";
import type { ContactErrorCode } from "@/components/site/siteCopy";
import {
	type NormalizedLead,
	buildCrmPayload,
	needLabels,
	normalizeLead,
	sendToCrm,
} from "@/lib/crm";
import { siteUrl } from "@/lib/site";
import { NextResponse } from "next/server";
import { z } from "zod";

const windowMs = 10 * 60 * 1000;
const maxRequests = 5;
const dedupTtlMs = 10 * 60 * 1000;
const maxStoreEntries = 10_000;
const resendAcknowledgment = z.object({ id: z.string().uuid() }).strict();
type ResendAcknowledgment = z.infer<typeof resendAcknowledgment>;
const turnstileAcknowledgment = z.object({
	success: z.literal(true),
	hostname: z.string(),
	action: z.literal("contact"),
});

const hostname = new URL(siteUrl).hostname;
const allowedHostnames = new Set([hostname, hostname.replace(/^www\./, "")]);

type RateState = { count: number; resetAt: number };
type DedupState = { id: string; crmSynced: boolean; expiresAt: number };

const globalStores = globalThis as typeof globalThis & {
	__destraContactRateStore?: Map<string, RateState>;
	__destraContactDedupStore?: Map<string, DedupState>;
};
const rateStore =
	globalStores.__destraContactRateStore ?? new Map<string, RateState>();
globalStores.__destraContactRateStore = rateStore;

const dedupStore =
	globalStores.__destraContactDedupStore ?? new Map<string, DedupState>();
globalStores.__destraContactDedupStore = dedupStore;

function failure(
	code: ContactErrorCode,
	status: number,
	headers: Record<string, string> = {},
) {
	return NextResponse.json(
		{ code },
		{ status, headers: { ...headers, "Cache-Control": "no-store" } },
	);
}

function httpsUrl(value: string | undefined) {
	try {
		const url = new URL(value?.trim() ?? "");
		return url.protocol === "https:" && !url.username && !url.password
			? url.toString()
			: null;
	} catch {
		return null;
	}
}

function senderIsValid(value: string) {
	if (/[\r\n]/.test(value)) return false;
	const address = value.match(/^[^<>]+<([^<>]+)>$/)?.[1] ?? value;
	return z.string().email().safeParse(address.trim()).success;
}

function parseTimeoutMs(value: string | undefined, fallback = 5000): number {
	const parsed = Number(value?.trim());
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return Math.min(15_000, Math.max(1000, Math.round(parsed)));
}

// ponytail: per-process limit capped at 10k IPs; use a shared store if scaled to multiple replicas.
function isRateLimited(key: string) {
	const now = Date.now();
	for (const [ip, state] of rateStore)
		if (state.resetAt <= now) rateStore.delete(ip);
	const current = rateStore.get(key);
	if (!current) {
		if (rateStore.size >= maxStoreEntries) return true;
		rateStore.set(key, { count: 1, resetAt: now + windowMs });
		return false;
	}
	current.count += 1;
	return current.count > maxRequests;
}

function pruneDedupStore(now: number) {
	for (const [key, state] of dedupStore) {
		if (state.expiresAt <= now) dedupStore.delete(key);
	}
}

function findDuplicateSubmission(
	rawIdempotencyKey: string,
	email: string,
	phoneKey: string,
): DedupState | null {
	const now = Date.now();
	pruneDedupStore(now);
	if (rawIdempotencyKey) {
		const byIdem = dedupStore.get(`idem:${rawIdempotencyKey}`);
		if (byIdem && byIdem.expiresAt > now) return byIdem;
	}
	const byContact = dedupStore.get(`contact:${email}|${phoneKey}`);
	if (byContact && byContact.expiresAt > now) return byContact;
	return null;
}

function recordSubmission(
	rawIdempotencyKey: string,
	email: string,
	phoneKey: string,
	state: Omit<DedupState, "expiresAt">,
) {
	const now = Date.now();
	pruneDedupStore(now);
	if (dedupStore.size >= maxStoreEntries) {
		const oldestKey = dedupStore.keys().next().value;
		if (oldestKey) dedupStore.delete(oldestKey);
	}
	const entry: DedupState = { ...state, expiresAt: now + dedupTtlMs };
	if (rawIdempotencyKey) {
		dedupStore.set(`idem:${rawIdempotencyKey}`, entry);
	}
	dedupStore.set(`contact:${email}|${phoneKey}`, entry);
}

function buildEmailText(
	lead: NormalizedLead,
	crmStatusLabel: string,
	crmWarning: boolean,
): string {
	const lines = [
		...(crmWarning
			? [
					"!!! AVISO CRÍTICO: Fallo al sincronizar este lead con el CRM de Spreadit. Revisar e importar manualmente. !!!",
					"",
				]
			: []),
		`Nombre: ${lead.name}`,
		`Correo: ${lead.email}`,
		`Empresa: ${lead.company}`,
		`Teléfono: ${lead.phone}`,
		`Necesidades: ${lead.need.map((value) => needLabels[value]).join(", ")}`,
		`Contexto: ${lead.context}`,
		"",
		"--- Atribución y trazabilidad ---",
		`Landing ID: ${lead.landing_id}`,
		`Página de origen: ${lead.source}`,
		`Landing URL inicial: ${lead.landing_url}`,
		`UTM Source: ${lead.utm_source || "(no definido)"}`,
		`UTM Medium: ${lead.utm_medium || "(no definido)"}`,
		`UTM Campaign: ${lead.utm_campaign || "(no definido)"}`,
		`UTM Term: ${lead.utm_term || "(no definido)"}`,
		`UTM Content: ${lead.utm_content || "(no definido)"}`,
		`GCLID: ${lead.gclid || "(no definido)"}`,
		`GBRAID: ${lead.gbraid || "(no definido)"}`,
		`WBRAID: ${lead.wbraid || "(no definido)"}`,
		`Referrer: ${lead.referrer || "(directo / vacío)"}`,
		`Idempotency Key: ${lead.idempotency_key}`,
		`Fecha (UTC): ${lead.submitted_at}`,
		`Estado CRM: ${crmStatusLabel}`,
	];
	return lines.join("\n");
}

export async function POST(request: Request) {
	// The trusted reverse proxy must overwrite these headers, not forward arbitrary client values.
	const clientKey =
		request.headers.get("cf-connecting-ip")?.trim() ||
		request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
		"local";
	if (isRateLimited(clientKey))
		return failure("rate_limited", 429, { "Retry-After": "600" });

	if (
		!(request.headers.get("content-type") ?? "")
			.toLowerCase()
			.startsWith("application/json")
	) {
		return failure("invalid_content_type", 415);
	}
	let body: unknown;
	try {
		const reader = request.body?.getReader();
		if (!reader) return failure("invalid_request", 400);
		const bytes = new Uint8Array(16 * 1024);
		let length = 0;
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			if (length + chunk.value.byteLength > bytes.byteLength) {
				await reader.cancel();
				return failure("request_too_large", 413);
			}
			bytes.set(chunk.value, length);
			length += chunk.value.byteLength;
		}
		body = await new Response(bytes.slice(0, length)).json();
	} catch {
		return failure("invalid_request", 400);
	}
	const parsed = contactRequestSchema.safeParse(body);
	if (!parsed.success) return failure("invalid_request", 400);
	const values = parsed.data;
	if (values.website) return failure("invalid_request", 400);
	const elapsed = Date.now() - values.startedAt;
	if (elapsed < 1200 || elapsed > 2 * 60 * 60 * 1000)
		return failure("invalid_session", 400);

	const key = process.env.RESEND_API_KEY?.trim();
	const from = process.env.CONTACT_FROM_EMAIL?.trim();
	const to = process.env.CONTACT_TO_EMAIL?.trim();
	const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
	if (
		!key ||
		!from ||
		!senderIsValid(from) ||
		!to ||
		!z.string().email().safeParse(to).success ||
		!secret ||
		!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()
	) {
		return failure("not_configured", 503);
	}
	if (!values.turnstileToken) return failure("verification_failed", 400);

	try {
		const response = await fetch(
			"https://challenges.cloudflare.com/turnstile/v0/siteverify",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ secret, response: values.turnstileToken }),
				signal: AbortSignal.timeout(10_000),
				cache: "no-store",
				// workerd no admite "error"; con "manual" un 3xx llega con ok=false.
				redirect: "manual",
			},
		);
		if (!response.ok) return failure("verification_unavailable", 502);
		const verification = turnstileAcknowledgment.safeParse(
			await response.json(),
		);
		if (
			!verification.success ||
			!allowedHostnames.has(verification.data.hostname)
		) {
			return failure("verification_failed", 400);
		}
	} catch {
		return failure("verification_unavailable", 502);
	}

	const lead = normalizeLead(values);
	const rawIdempotencyKey = values.idempotencyKey.trim();
	const duplicate = findDuplicateSubmission(
		rawIdempotencyKey,
		lead.email,
		lead.phoneKey,
	);
	if (duplicate) {
		return NextResponse.json(
			{
				success: true,
				id: duplicate.id,
				crmSynced: duplicate.crmSynced,
				deduplicated: true,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	const crmUrl = httpsUrl(process.env.CRM_WEBHOOK_URL);
	if (!crmUrl && process.env.CRM_WEBHOOK_URL) {
		console.error(
			"Optional contact CRM URL must use HTTPS without credentials",
		);
	}

	const crmPayload = buildCrmPayload(lead);
	let crmSynced = false;
	let crmFailed = false;

	if (crmUrl) {
		const timeoutMs = parseTimeoutMs(process.env.CRM_TIMEOUT_MS, 5000);
		const crmResult = await sendToCrm(crmUrl, crmPayload, timeoutMs);
		if (crmResult.ok) {
			crmSynced = true;
		} else {
			crmFailed = true;
			console.error(
				JSON.stringify({
					level: "critical",
					event: "crm_delivery_failed",
					reason: crmResult.reason,
					status: crmResult.status ?? null,
					payload: crmPayload,
				}),
			);
		}
	}

	const crmStatusLabel = crmUrl
		? crmSynced
			? "Sincronizado"
			: "FALLO DE SINCRONIZACIÓN — REVISAR MANUALMENTE"
		: "No configurado";
	const subjectPrefix = crmFailed ? "[REVISAR CRM] " : "";
	const text = buildEmailText(lead, crmStatusLabel, crmFailed);

	let acknowledgment: ResendAcknowledgment;
	try {
		const response = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				from,
				to: [to],
				reply_to: lead.email,
				subject: `${subjectPrefix}Estudio sin compromiso — ${lead.company.replace(/[\r\n]+/g, " ")} — ${lead.need.map((value) => needLabels[value]).join(", ")}`,
				text,
			}),
			signal: AbortSignal.timeout(12_000),
			cache: "no-store",
			// workerd no admite "error"; con "manual" un 3xx llega con ok=false.
			redirect: "manual",
		});
		if (!response.ok) {
			console.error("Contact email provider HTTP error", response.status);
			return failure("delivery_failed", crmFailed ? 500 : 502);
		}
		const result = resendAcknowledgment.safeParse(await response.json());
		if (!result.success)
			return failure("delivery_failed", crmFailed ? 500 : 502);
		acknowledgment = result.data;
	} catch {
		return failure("delivery_failed", crmFailed ? 500 : 502);
	}

	recordSubmission(rawIdempotencyKey, lead.email, lead.phoneKey, {
		id: acknowledgment.id,
		crmSynced,
	});

	// Provider acceptance is not proof of inbox delivery.
	return NextResponse.json(
		{ success: true, id: acknowledgment.id, crmSynced },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
