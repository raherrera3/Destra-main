import type {
	ContactRequest,
	NeedValue,
} from "@/components/site/contactSchema";
import { deriveLandingId } from "@/lib/attribution";
import { siteUrl } from "@/lib/site";

/* El correo lo lee una persona: enviar las claves internas ("fde, private")
 * obliga a traducirlas mentalmente en cada lead. */
export const needLabels: Record<NeedValue, string> = {
	fde: "Forward Deployed Engineer",
	solution: "Plataformas y soluciones",
	architecture: "Arquitectura e infraestructura",
	private: "IA privada u on-premise",
	unclear: "Aún no lo tiene claro",
};

/**
 * Payload alineado con `leadWebhookSchema` y el modelo `Lead` de `leads-eres-v2-main`
 * (`POST /api/webhook`).
 */
export type CrmLeadPayload = {
	name: string;
	company: string;
	email: string;
	phone: string;
	inquiryText: string;
	captureDate: string;
	interestCountry: string;
	originCountry: string;
	contactType: "Privado" | "Corporativo";
	source: "SEO" | "SEM";
	evaluation: "Útil" | "Spam" | "Not interested" | "Pendiente";
	status: "NEW" | "CONTACTED" | "IN_PROGRESS" | "CONVERTED" | "LOST";
	delegation: "Eres Legal" | "Eres Relocation Services" | "Destra";
	leadOrigin: string;
	gclid: string;
	gbraid: string;
	wbraid: string;
	utmSource: string;
	utmMedium: string;
	utmCampaign: string;
	utmTerm: string;
	utmContent: string;
	pageUrl: string;
	pagePath: string;
	referrer: string;
	landingId: string;
	idempotencyKey: string;
};

export type NormalizedLead = {
	name: string;
	email: string;
	company: string;
	phone: string;
	phoneKey: string;
	need: NeedValue[];
	context: string;
	landing_id: string;
	landing_url: string;
	utm_source: string;
	utm_medium: string;
	utm_campaign: string;
	utm_term: string;
	utm_content: string;
	gclid: string;
	gbraid: string;
	wbraid: string;
	referrer: string;
	idempotency_key: string;
	submitted_at: string;
	source: string;
};

export function normalizePhone(phone: string): string {
	return phone.trim().replace(/\s+/g, " ");
}

export function normalizePhoneKey(phone: string): string {
	const trimmed = phone.trim();
	const prefix = trimmed.startsWith("+") ? "+" : "";
	const digits = trimmed.replace(/\D/g, "");
	return `${prefix}${digits}`;
}

export function generateIdempotencyKey(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `srv-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function normalizeLead(values: ContactRequest): NormalizedLead {
	const sourceUrl = new URL(values.source, siteUrl).toString();
	const landingId =
		values.landingId.trim() || deriveLandingId(values.source || "/");
	const landingUrl = values.landingUrl.trim() || sourceUrl;
	const phone = normalizePhone(values.phone);
	const email = values.email.trim().toLowerCase();
	const idempotencyKey =
		values.idempotencyKey.trim() || generateIdempotencyKey();

	return {
		name: values.name.trim(),
		email,
		company: values.company.trim(),
		phone,
		phoneKey: normalizePhoneKey(phone),
		need: values.need,
		context: values.context.trim(),
		landing_id: landingId,
		landing_url: landingUrl,
		utm_source: values.utmSource.trim(),
		utm_medium: values.utmMedium.trim(),
		utm_campaign: values.utmCampaign.trim(),
		utm_term: values.utmTerm.trim(),
		utm_content: values.utmContent.trim(),
		gclid: values.gclid.trim(),
		gbraid: values.gbraid.trim(),
		wbraid: values.wbraid.trim(),
		referrer: values.referrer.trim(),
		idempotency_key: idempotencyKey,
		submitted_at: new Date().toISOString(),
		source: sourceUrl,
	};
}

function isPaidTraffic(lead: NormalizedLead): boolean {
	const medium = lead.utm_medium.toLowerCase();
	return Boolean(
		lead.gclid ||
			lead.gbraid ||
			lead.wbraid ||
			medium === "cpc" ||
			medium === "ppc" ||
			medium === "paid" ||
			medium === "paid_social" ||
			medium === "paidsocial" ||
			medium === "display",
	);
}

function pagePathFromSource(sourceUrl: string): string {
	try {
		return new URL(sourceUrl).pathname;
	} catch {
		return "/";
	}
}

/**
 * Mapper centralizado para el CRM de Spreadit (`leads-eres-v2-main` → `POST /api/webhook`).
 */
export function buildCrmPayload(lead: NormalizedLead): CrmLeadPayload {
	const paid = isPaidTraffic(lead);
	const needsSummary = lead.need.map((value) => needLabels[value]).join(", ");

	return {
		name: lead.name,
		company: lead.company,
		email: lead.email,
		phone: lead.phone,
		inquiryText: `[Necesidades: ${needsSummary}]\n\n${lead.context}`,
		captureDate: lead.submitted_at,
		interestCountry: "España",
		originCountry: "España",
		contactType: "Corporativo",
		source: paid ? "SEM" : "SEO",
		evaluation: "Pendiente",
		status: "NEW",
		delegation: "Destra",
		leadOrigin: paid ? "Google Ads" : lead.utm_source || "SEO",
		gclid: lead.gclid,
		gbraid: lead.gbraid,
		wbraid: lead.wbraid,
		utmSource: lead.utm_source,
		utmMedium: lead.utm_medium,
		utmCampaign: lead.utm_campaign,
		utmTerm: lead.utm_term,
		utmContent: lead.utm_content,
		pageUrl: lead.landing_url,
		pagePath: pagePathFromSource(lead.source),
		referrer: lead.referrer,
		landingId: lead.landing_id,
		idempotencyKey: lead.idempotency_key,
	};
}

export type CrmDeliveryResult =
	| { ok: true; status: number }
	| { ok: false; status?: number; reason: string };

export async function sendToCrm(
	crmUrl: string,
	payload: CrmLeadPayload,
	timeoutMs: number,
): Promise<CrmDeliveryResult> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		"Idempotency-Key": payload.idempotencyKey,
	};
	const authToken = process.env.CRM_AUTH_TOKEN?.trim();
	const rawAuthHeader = process.env.CRM_AUTH_HEADER?.trim() || "Authorization";
	if (authToken) {
		if (/[\r\n:]/.test(rawAuthHeader)) {
			return { ok: false, reason: "invalid_crm_auth_header" };
		}
		headers[rawAuthHeader] = authToken;
	}

	const maxAttempts = 2; // 1 envío + 1 reintento ante error de red o 5xx
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			const response = await fetch(crmUrl, {
				method: "POST",
				headers,
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(timeoutMs),
				cache: "no-store",
				// workerd no admite "error"; con "manual" un 3xx llega con ok=false.
				redirect: "manual",
			});
			if (response.ok) {
				return { ok: true, status: response.status };
			}
			const retryable = response.status >= 500;
			if (!retryable || attempt === maxAttempts) {
				return {
					ok: false,
					status: response.status,
					reason: `http_${response.status}`,
				};
			}
		} catch (error) {
			if (attempt === maxAttempts) {
				return {
					ok: false,
					reason: error instanceof Error ? error.name : "network_error",
				};
			}
		}
	}
	return { ok: false, reason: "unknown_crm_error" };
}
