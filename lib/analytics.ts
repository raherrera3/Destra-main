import type { AttributionData } from "./attribution";

// Contenedores de Google cargados en app/[lang]/layout.tsx, con un solo dataLayer:
// - GTM-K6MZDLPT: Google Analytics 4 (G-H4GHGCQZTE).
// - GTM-PCFLL3MK: Google Ads (AW-18520959477), del media buyer de las campañas.
export const gtmIds = ["GTM-K6MZDLPT", "GTM-PCFLL3MK"] as const;

// v2: el consentimiento pasó a cubrir también publicidad (Google Ads), así que
// quien aceptó solo la analítica con la v1 vuelve a ver el banner.
export const consentStorageKey = "destra-cookie-consent-v2";

const adsId = "AW-18520959477";
// Etiqueta de la conversión "lead" en Google Ads (la da el media buyer).
// Por defecto GTM-PCFLL3MK gestiona la conversión escuchando `generate_lead`;
// solo se dispara conversión directa por gtag si se habilita explícitamente.
const leadLabel = process.env.NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL?.trim();
const directAdsConversionEnabled =
	process.env.NEXT_PUBLIC_ENABLE_DIRECT_ADS_CONVERSION === "true";

const FORM_START_PREFIX = "destra-form-started:";
const startedFormsMemory = new Set<string>();

type ParamValue = string | number | boolean | undefined;
type Params = Record<string, ParamValue>;

declare global {
	interface Window {
		dataLayer?: Array<Record<string, unknown> | IArguments>;
		gtag?: (...args: unknown[]) => void;
	}
}

function cleanParams(
	params: Params,
): Record<string, string | number | boolean> {
	const cleaned: Record<string, string | number | boolean> = {};
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== "") cleaned[key] = value;
	}
	return cleaned;
}

export function pushDataLayer(event: string, params: Params = {}) {
	try {
		if (typeof window === "undefined") return;
		window.dataLayer = window.dataLayer || [];
		window.dataLayer.push({
			event,
			...cleanParams(params),
		});
	} catch {
		// La analítica nunca debe romper la página.
	}
}

function gtag(...args: unknown[]) {
	try {
		window.gtag?.(...args);
	} catch {
		// La analítica nunca debe romper la página.
	}
}

export function trackEvent(name: string, params: Params = {}) {
	pushDataLayer(name, params);
}

function attributionEventParams(
	attribution?: Partial<AttributionData>,
): Params {
	if (!attribution) return {};
	return {
		utm_source: attribution.utm_source,
		utm_medium: attribution.utm_medium,
		utm_campaign: attribution.utm_campaign,
		utm_term: attribution.utm_term,
		utm_content: attribution.utm_content,
		gclid: attribution.gclid,
		gbraid: attribution.gbraid,
		wbraid: attribution.wbraid,
	};
}

/**
 * Dispara `form_start` como máximo una vez por sesión y formulario.
 */
export function trackFormStart(params: {
	form_id: string;
	landing_id: string;
	form_location: string;
	attribution?: Partial<AttributionData>;
}): boolean {
	const key = `${FORM_START_PREFIX}${params.form_id}`;
	if (startedFormsMemory.has(key)) return false;
	try {
		if (typeof window !== "undefined" && window.sessionStorage.getItem(key)) {
			startedFormsMemory.add(key);
			return false;
		}
		if (typeof window !== "undefined") {
			window.sessionStorage.setItem(key, "1");
		}
	} catch {
		// Fallback al Set en memoria cuando sessionStorage está restringido.
	}
	startedFormsMemory.add(key);
	pushDataLayer("form_start", {
		form_id: params.form_id,
		landing_id: params.landing_id,
		form_location: params.form_location,
		...attributionEventParams(params.attribution),
	});
	return true;
}

/**
 * Lead enviado y aceptado por el servidor (200/201). Sin PII.
 * `GTM-PCFLL3MK` escucha `generate_lead`; la conversión directa solo corre si
 * `NEXT_PUBLIC_ENABLE_DIRECT_ADS_CONVERSION === "true"` para evitar doble conteo.
 */
export function trackLead(params: {
	form_location: string;
	landing_id: string;
	form_id: string;
	crm_synced: boolean;
	lead_need: string;
	language: string;
	attribution?: Partial<AttributionData>;
}) {
	pushDataLayer("generate_lead", {
		form_location: params.form_location,
		landing_id: params.landing_id,
		form_id: params.form_id,
		crm_synced: params.crm_synced,
		lead_need: params.lead_need,
		language: params.language,
		...attributionEventParams(params.attribution),
	});
	if (directAdsConversionEnabled && leadLabel) {
		gtag("event", "conversion", { send_to: `${adsId}/${leadLabel}` });
	}
}

export function trackEmailClick(params: {
	link_location: string;
	landing_id: string;
	email?: string;
}) {
	pushDataLayer("click_email", {
		link_location: params.link_location,
		landing_id: params.landing_id,
		destination: params.email ?? "contacto@destra.es",
	});
}

export function trackPhoneClick(params: {
	link_location: string;
	landing_id: string;
	phone?: string;
}) {
	pushDataLayer("click_phone", {
		link_location: params.link_location,
		landing_id: params.landing_id,
		destination: params.phone ?? "+34936940165",
	});
}

export function trackWhatsappClick(params: {
	cta_location: string;
	landing_id: string;
	destination?: string;
	attribution?: Partial<AttributionData>;
}) {
	pushDataLayer("click_whatsapp", {
		cta_location: params.cta_location,
		landing_id: params.landing_id,
		destination: params.destination,
		...attributionEventParams(params.attribution),
	});
}

export function trackMeetingBooked(params: {
	booking_source: string;
	landing_id: string;
	confirmed?: boolean;
	destination?: string;
	attribution?: Partial<AttributionData>;
}) {
	pushDataLayer("book_meeting", {
		booking_source: params.booking_source,
		landing_id: params.landing_id,
		confirmed: params.confirmed ?? false,
		destination: params.destination,
		...attributionEventParams(params.attribution),
	});
}

/** Consent Mode v2: el valor por defecto lo fija el script del layout. */
export function updateConsent(granted: boolean) {
	const value = granted ? "granted" : "denied";
	gtag("consent", "update", {
		analytics_storage: value,
		ad_storage: value,
		ad_user_data: value,
		ad_personalization: value,
	});
}
