export const ATTRIBUTION_COOKIE_NAME = "destra_attribution";
export const ATTRIBUTION_STORAGE_KEY = "destra-attribution-v1";
export const ATTRIBUTION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export const ATTRIBUTION_QUERY_PARAMS = [
	"utm_source",
	"utm_medium",
	"utm_campaign",
	"utm_term",
	"utm_content",
	"gclid",
	"gbraid",
	"wbraid",
] as const;

export type AttributionData = {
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
	captured_at: string;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type AttributionRuntime = {
	location?: {
		href: string;
		pathname: string;
		search: string;
		protocol?: string;
	};
	referrer?: string;
	sessionStorage?: StorageLike;
	localStorage?: StorageLike;
	getCookie?: () => string;
	setCookie?: (cookieString: string) => void;
	consentStorageKey?: string;
};

const KNOWN_CAMPAIGN_SLUGS = new Set([
	"diagnostico-gratuito",
	"partner-ia",
	"plataformas-sistemas-a-medida",
]);

function cleanValue(value: string | null | undefined, max = 500): string {
	return (value ?? "").trim().slice(0, max);
}

export function deriveLandingId(pathname: string, explicit?: string): string {
	const cleaned = cleanValue(explicit, 100);
	if (cleaned) return cleaned;
	const segments = pathname
		.split("?")[0]
		.split("#")[0]
		.split("/")
		.filter(Boolean);
	const withoutLocale =
		segments[0] === "es" || segments[0] === "en" ? segments.slice(1) : segments;
	if (withoutLocale.length === 0) return "home";
	if (
		withoutLocale.length === 1 &&
		KNOWN_CAMPAIGN_SLUGS.has(withoutLocale[0])
	) {
		return withoutLocale[0];
	}
	return withoutLocale.join("/").slice(0, 100) || "home";
}

export function hasCampaignAttribution(
	data: Partial<AttributionData>,
): boolean {
	return Boolean(
		data.gclid ||
			data.gbraid ||
			data.wbraid ||
			data.utm_source ||
			data.utm_medium ||
			data.utm_campaign ||
			data.utm_term ||
			data.utm_content,
	);
}

export function hasPaidAttribution(data: Partial<AttributionData>): boolean {
	const medium = (data.utm_medium ?? "").toLowerCase();
	return Boolean(
		data.gclid ||
			data.gbraid ||
			data.wbraid ||
			medium === "cpc" ||
			medium === "ppc" ||
			medium === "paid" ||
			medium === "paid_social" ||
			medium === "paidsocial" ||
			medium === "display" ||
			hasCampaignAttribution(data),
	);
}

function emptyAttribution(
	landingId: string,
	landingUrl: string,
	referrer: string,
): AttributionData {
	return {
		landing_id: landingId,
		landing_url: cleanValue(landingUrl, 2000),
		utm_source: "",
		utm_medium: "",
		utm_campaign: "",
		utm_term: "",
		utm_content: "",
		gclid: "",
		gbraid: "",
		wbraid: "",
		referrer: cleanValue(referrer, 2000),
		captured_at: new Date().toISOString(),
	};
}

function parseFromSearch(search: string) {
	const params = new URLSearchParams(search);
	return {
		utm_source: cleanValue(params.get("utm_source"), 255),
		utm_medium: cleanValue(params.get("utm_medium"), 255),
		utm_campaign: cleanValue(params.get("utm_campaign"), 255),
		utm_term: cleanValue(params.get("utm_term"), 255),
		utm_content: cleanValue(params.get("utm_content"), 255),
		gclid: cleanValue(params.get("gclid"), 255),
		gbraid: cleanValue(params.get("gbraid"), 255),
		wbraid: cleanValue(params.get("wbraid"), 255),
	};
}

function normalizeStored(raw: unknown): AttributionData | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	const asString = (key: string, max = 500) =>
		typeof record[key] === "string" ? record[key].trim().slice(0, max) : "";
	const landingUrl = asString("landing_url", 2000);
	const landingId = asString("landing_id", 100);
	if (
		!landingUrl &&
		!landingId &&
		!hasCampaignAttribution(record as Partial<AttributionData>)
	) {
		return null;
	}
	return {
		landing_id: landingId || "home",
		landing_url: landingUrl,
		utm_source: asString("utm_source", 255),
		utm_medium: asString("utm_medium", 255),
		utm_campaign: asString("utm_campaign", 255),
		utm_term: asString("utm_term", 255),
		utm_content: asString("utm_content", 255),
		gclid: asString("gclid", 255),
		gbraid: asString("gbraid", 255),
		wbraid: asString("wbraid", 255),
		referrer: asString("referrer", 2000),
		captured_at: asString("captured_at", 64) || new Date().toISOString(),
	};
}

function readCookieValue(cookieHeader: string, name: string): string | null {
	for (const part of cookieHeader.split(";")) {
		const [rawKey, ...rest] = part.trim().split("=");
		if (rawKey === name) {
			try {
				return decodeURIComponent(rest.join("="));
			} catch {
				return null;
			}
		}
	}
	return null;
}

function defaultRuntime(): AttributionRuntime {
	if (typeof window === "undefined") return {};
	return {
		location: window.location,
		referrer: document.referrer,
		sessionStorage: window.sessionStorage,
		localStorage: window.localStorage,
		getCookie: () => document.cookie,
		setCookie: (value: string) => {
			document.cookie = value;
		},
		consentStorageKey: "destra-cookie-consent-v2",
	};
}

function isCookieConsentAccepted(runtime: AttributionRuntime): boolean {
	try {
		const key = runtime.consentStorageKey ?? "destra-cookie-consent-v2";
		return runtime.localStorage?.getItem(key) === "accepted";
	} catch {
		return false;
	}
}

function readStoredAttribution(
	runtime: AttributionRuntime,
): AttributionData | null {
	try {
		const sessionRaw = runtime.sessionStorage?.getItem(ATTRIBUTION_STORAGE_KEY);
		if (sessionRaw) {
			const parsed = normalizeStored(JSON.parse(sessionRaw));
			if (parsed) return parsed;
		}
	} catch {
		// Ignore blocked or malformed sessionStorage.
	}

	if (isCookieConsentAccepted(runtime)) {
		try {
			const cookieRaw = readCookieValue(
				runtime.getCookie?.() ?? "",
				ATTRIBUTION_COOKIE_NAME,
			);
			if (cookieRaw) {
				const parsed = normalizeStored(JSON.parse(cookieRaw));
				if (parsed) return parsed;
			}
		} catch {
			// Ignore malformed cookie.
		}
	}
	return null;
}

function writeCookie(runtime: AttributionRuntime, data: AttributionData) {
	if (!runtime.setCookie) return;
	const secure = runtime.location?.protocol === "https:" ? "; Secure" : "";
	const encoded = encodeURIComponent(JSON.stringify(data));
	runtime.setCookie(
		`${ATTRIBUTION_COOKIE_NAME}=${encoded}; Max-Age=${ATTRIBUTION_COOKIE_MAX_AGE_SECONDS}; Path=/; SameSite=Lax${secure}`,
	);
}

function clearCookie(runtime: AttributionRuntime) {
	if (!runtime.setCookie) return;
	const secure = runtime.location?.protocol === "https:" ? "; Secure" : "";
	runtime.setCookie(
		`${ATTRIBUTION_COOKIE_NAME}=; Max-Age=0; Path=/; SameSite=Lax${secure}`,
	);
}

function persistAttribution(
	runtime: AttributionRuntime,
	data: AttributionData,
) {
	try {
		runtime.sessionStorage?.setItem(
			ATTRIBUTION_STORAGE_KEY,
			JSON.stringify(data),
		);
	} catch {
		// Ignore storage quota / private mode failures.
	}
	if (isCookieConsentAccepted(runtime)) {
		writeCookie(runtime, data);
	}
}

/**
 * Captura UTM, GCLID/GBRAID/WBRAID, referrer y landing inicial al cargar cualquier
 * página. Persiste siempre en sessionStorage y escribe la cookie de 30 días solo
 * si el consentimiento está aceptado. Nunca sobrescribe una atribución previa con
 * una visita directa posterior sin parámetros de campaña.
 */
export function captureAttribution(
	explicitLandingId?: string,
	runtime: AttributionRuntime = defaultRuntime(),
): AttributionData {
	const pathname = runtime.location?.pathname ?? "/";
	const href = runtime.location?.href ?? "";
	const search = runtime.location?.search ?? "";
	const referrer = cleanValue(runtime.referrer, 2000);
	const currentLandingId = deriveLandingId(pathname, explicitLandingId);

	const incomingParams = parseFromSearch(search);
	const existing = readStoredAttribution(runtime);
	const incomingHasCampaign = hasCampaignAttribution(incomingParams);

	let resolved: AttributionData;
	if (!existing) {
		resolved = {
			...emptyAttribution(currentLandingId, href, referrer),
			...incomingParams,
		};
	} else if (incomingHasCampaign) {
		resolved = {
			...existing,
			...incomingParams,
			landing_id: currentLandingId,
			landing_url: cleanValue(href, 2000) || existing.landing_url,
			referrer: referrer || existing.referrer,
			captured_at: new Date().toISOString(),
		};
	} else {
		// Visita directa o recarga posterior: conservar la atribución existente
		// (especialmente tráfico de pago) y actualizar landing_id actual si procede.
		resolved = {
			...existing,
			landing_id:
				hasPaidAttribution(existing) && explicitLandingId
					? currentLandingId
					: explicitLandingId
						? currentLandingId
						: existing.landing_id || currentLandingId,
			landing_url: existing.landing_url || cleanValue(href, 2000),
			referrer: existing.referrer || referrer,
		};
	}

	persistAttribution(runtime, resolved);
	return resolved;
}

export function getAttribution(
	explicitLandingId?: string,
	runtime: AttributionRuntime = defaultRuntime(),
): AttributionData {
	return captureAttribution(explicitLandingId, runtime);
}

/**
 * Sincroniza la cookie first-party de 30 días cuando el visitante acepta o
 * rechaza las cookies en CookieConsent.
 */
export function syncAttributionCookie(
	consentGranted: boolean,
	runtime: AttributionRuntime = defaultRuntime(),
): void {
	if (!consentGranted) {
		clearCookie(runtime);
		return;
	}
	const existing =
		readStoredAttribution(runtime) ?? captureAttribution(undefined, runtime);
	writeCookie(runtime, existing);
}

/**
 * Propaga los parámetros UTM y de clic de Google Ads hacia enlaces externos
 * (p. ej. Calendly / Cal.com) sin pisar parámetros ya existentes en la URL destino.
 */
export function appendAttributionToUrl(
	targetUrl: string,
	attribution: Partial<AttributionData> = getAttribution(),
): string {
	try {
		const url = new URL(targetUrl);
		for (const key of ATTRIBUTION_QUERY_PARAMS) {
			const value = attribution[key];
			if (value && !url.searchParams.has(key)) {
				url.searchParams.set(key, value);
			}
		}
		if (attribution.landing_id && !url.searchParams.has("landing_id")) {
			url.searchParams.set("landing_id", attribution.landing_id);
		}
		return url.toString();
	} catch {
		return targetUrl;
	}
}
