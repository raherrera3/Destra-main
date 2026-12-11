// Run: node --test tests/contact.test.cjs (no network or real environment values).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const id = "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794";
const configured = {
	RESEND_API_KEY: "test-only-key",
	CONTACT_FROM_EMAIL: "DESTRA <sender@example.com>",
	CONTACT_TO_EMAIL: "recipient@example.com",
	TURNSTILE_SECRET_KEY: "test-only-secret",
	NEXT_PUBLIC_TURNSTILE_SITE_KEY: "test-only-site-key",
	// Lets the regression exercise the old webhook implementation before the fix.
	CONTACT_WEBHOOK_URL: "https://legacy.example.com/contact",
};
const values = () => ({
	name: "Persona de Prueba",
	email: "lead@example.com",
	company: "Empresa de Prueba",
	phone: "+34 600 123 456",
	need: ["fde", "architecture"],
	context: "Consulta de prueba con suficiente contexto.",
	website: "",
	startedAt: Date.now() - 5000,
	source: "/",
	turnstileToken: "test-only-token",
});
const json = (body, status = 200) => Response.json(body, { status });

function harness({
	env = configured,
	provider = () => json({ id }),
	verification = () =>
		json({ success: true, hostname: "www.destra.es", action: "contact" }),
	afterThrows = false,
} = {}) {
	const calls = [];
	const jobs = [];
	const logs = [];
	const modules = new Map();
	function load(file) {
		if (modules.has(file)) return modules.get(file).exports;
		const module = { exports: {} };
		modules.set(file, module);
		const source = ts.transpileModule(fs.readFileSync(file, "utf8"), {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
			},
		}).outputText;
		vm.runInNewContext(
			source,
			{
				module,
				exports: module.exports,
				URL,
				URLSearchParams,
				Request,
				Response,
				Headers,
				AbortController,
				AbortSignal,
				setTimeout,
				clearTimeout,
				Date,
				crypto: globalThis.crypto,
				process: { env: { ...env } },
				console: { error: (...args) => logs.push(args) },
				fetch: async (url, options) => {
					calls.push({ url: String(url), options });
					return String(url).includes("turnstile/v0/siteverify")
						? verification(url, options)
						: provider(url, options);
				},
				require(name) {
					if (name === "next/server")
						return {
							NextResponse: Response,
							after(job) {
								if (afterThrows) throw new Error("No request scope");
								jobs.push(job);
							},
						};
					if (name.startsWith("@/"))
						return load(`${path.join(root, name.slice(2))}.ts`);
					if (name.startsWith("."))
						return load(`${path.resolve(path.dirname(file), name)}.ts`);
					return require(name);
				},
			},
			{ filename: file },
		);
		return module.exports;
	}
	return {
		...load(path.join(root, "app/api/contact/route.ts")),
		calls,
		jobs,
		logs,
		schema: load(path.join(root, "components/site/contactSchema.ts")),
	};
}
const request = (body = values(), contentType = "application/json") =>
	new Request("https://www.destra.es/api/contact", {
		method: "POST",
		headers: { "Content-Type": contentType, "CF-Connecting-IP": "192.0.2.1" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
async function expectError(response, status, code) {
	assert.equal(response.status, status);
	assert.match(response.headers.get("cache-control") || "", /no-store/);
	const body = await response.json();
	assert.equal(body.code, code);
	assert.notEqual(body.success, true);
}

test("validates fields and malformed JSON BEFORE missing configuration; every error is no-store", async () => {
	const h = harness({ env: {} });
	await expectError(
		await h.POST(request({ ...values(), email: "not-an-email" })),
		400,
		"invalid_request",
	);
	await expectError(await h.POST(request("{broken")), 400, "invalid_request");
	await expectError(
		await h.POST(request("x", "text/plain")),
		415,
		"invalid_content_type",
	);
	await expectError(await h.POST(request()), 503, "not_configured");
	assert.equal(h.calls.length, 0);
});

for (const [name, payload] of Object.entries({
	false: { success: false },
	unsuccessful: "unsuccessful",
	successText: "success",
	null: null,
	array: [],
	emptyId: { id: "" },
	badId: { id: "not-an-id" },
	falseWithId: { id, success: false },
	errorWithId: { id, error: "unsuccessful" },
})) {
	test(`rejects provider HTTP 200 with ${name}, never false success`, async () => {
		const h = harness({ provider: () => json(payload) });
		await expectError(await h.POST(request()), 502, "delivery_failed");
		assert.equal(h.jobs.length, 0);
	});
}
test("rejects malformed provider JSON, HTTP errors, and network timeout", async () => {
	for (const provider of [
		() => new Response("not-json"),
		() => json({ id }, 500),
		() => {
			throw new DOMException("Timed out", "TimeoutError");
		},
	]) {
		await expectError(
			await harness({ provider }).POST(request()),
			502,
			"delivery_failed",
		);
	}
});
test("awaits provider acknowledgment and sends all lead fields, source/date and Reply-To", async () => {
	let release;
	const h = harness({
		provider: () =>
			new Promise((resolve) => {
				release = () => resolve(json({ id }));
			}),
	});
	let settled = false;
	const sending = h.POST(request()).then((response) => {
		settled = true;
		return response;
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(settled, false);
	assert.equal(typeof release, "function");
	release();
	const response = await sending;
	assert.equal(response.status, 200);
	assert.match(response.headers.get("cache-control"), /no-store/);
	assert.deepEqual(await response.json(), {
		success: true,
		id,
		crmSynced: false,
	});
	const mail = h.calls.find(
		(call) => call.url === "https://api.resend.com/emails",
	);
	assert.ok(mail);
	const payload = JSON.parse(mail.options.body);
	assert.equal(payload.from, configured.CONTACT_FROM_EMAIL);
	assert.deepEqual(payload.to, [configured.CONTACT_TO_EMAIL]);
	assert.equal(payload.reply_to, "lead@example.com");
	for (const text of [
		"Persona de Prueba",
		"Empresa de Prueba",
		"lead@example.com",
		"Forward Deployed Engineer",
		"Consulta de prueba",
		"Teléfono: +34 600 123 456",
		"https://www.destra.es/",
	])
		assert.ok(payload.text.includes(text), text);
	assert.match(payload.text, /\d{4}-\d{2}-\d{2}T/);
	assert.ok(!payload.text.includes("test-only-token"));
	assert.ok(mail.options.signal);
	assert.equal(mail.options.cache, "no-store");
	assert.equal(h.jobs.length, 0);
});
test("Turnstile requires literal success, contact action and an authorized hostname", async () => {
	for (const verification of [
		() => json({ success: false }),
		() =>
			json({ success: "true", hostname: "www.destra.es", action: "contact" }),
		() => json({ success: true, hostname: "evil.example", action: "contact" }),
		() => json({ success: true, hostname: "destra.es", action: "login" }),
	]) {
		const h = harness({ verification });
		await expectError(await h.POST(request()), 400, "verification_failed");
		assert.equal(
			h.calls.filter((call) => call.url.includes("resend.com")).length,
			0,
		);
	}
	for (const verification of [
		() => json({}, 500),
		() => new Response("invalid-json"),
		() => {
			throw new Error("offline");
		},
	]) {
		await expectError(
			await harness({ verification }).POST(request()),
			502,
			"verification_unavailable",
		);
	}
});
test("honeypot, timing and blank Turnstile token fail without sending", async () => {
	for (const patch of [
		{ website: "spam" },
		{ startedAt: Date.now() + 60_000 },
		{ startedAt: Date.now() - 3 * 60 * 60_000 },
	]) {
		const h = harness();
		const response = await h.POST(request({ ...values(), ...patch }));
		assert.equal(response.status, 400);
		assert.match(response.headers.get("cache-control"), /no-store/);
		assert.equal(h.calls.length, 0);
	}
	const h = harness();
	await expectError(
		await h.POST(request({ ...values(), turnstileToken: "" })),
		400,
		"verification_failed",
	);
	assert.equal(h.calls.length, 0);
});
test("sixth attempt from an IP is rate limited", async () => {
	const h = harness();
	for (let i = 0; i < 5; i++)
		assert.equal((await h.POST(request())).status, 200);
	const response = await h.POST(request());
	await expectError(response, 429, "rate_limited");
	assert.equal(response.headers.get("retry-after"), "600");
});

test("invalid requests consume the IP limit before JSON parsing", async () => {
	const h = harness();
	for (let i = 0; i < 5; i++) {
		await expectError(await h.POST(request("{broken")), 400, "invalid_request");
	}
	const blocked = request("{broken");
	blocked.json = () => {
		throw new Error("Rate-limited body must not be parsed");
	};
	await expectError(await h.POST(blocked), 429, "rate_limited");
	assert.equal(h.calls.length, 0);
});

test("body limit is 16KiB of actual streamed bytes even with a false Content-Length", async () => {
	const h = harness();
	let cancelled = false;
	const input = JSON.stringify({ ...values(), ignored: "x".repeat(40_000) });
	let offset = 0;
	const stream = new ReadableStream({
		pull(controller) {
			if (offset >= input.length) {
				controller.close();
				return;
			}
			controller.enqueue(
				new TextEncoder().encode(input.slice(offset, offset + 4096)),
			);
			offset += 4096;
		},
		cancel() {
			cancelled = true;
		},
	});
	const oversized = new Request("https://www.destra.es/api/contact", {
		method: "POST",
		duplex: "half",
		body: stream,
		headers: {
			"Content-Type": "application/json",
			"Content-Length": "1",
			"CF-Connecting-IP": "192.0.2.1",
		},
	});
	await expectError(await h.POST(oversized), 413, "request_too_large");
	assert.equal(cancelled, true);
	assert.equal(h.calls.length, 0);
	// Exact boundary passes; one more byte fails. Count bytes, not JS characters.
	const valid = JSON.stringify(values());
	assert.equal(
		(
			await h.POST(
				request(valid + " ".repeat(16384 - Buffer.byteLength(valid))),
			)
		).status,
		200,
	);
	await expectError(
		await h.POST(request(valid + " ".repeat(16385 - Buffer.byteLength(valid)))),
		413,
		"request_too_large",
	);
	await expectError(
		await h.POST(request({ ...values(), ignored: "漢".repeat(6000) })),
		413,
		"request_too_large",
	);
});
test("CRM runs controlled with retry and auth headers; CRM failure uses Resend backup or returns 500 if both fail", async () => {
	const env = {
		...configured,
		CRM_WEBHOOK_URL: "https://crm.example.com/hook",
		CRM_AUTH_HEADER: "X-API-Key",
		CRM_AUTH_TOKEN: "secret-crm-token-never-logged",
		CRM_TIMEOUT_MS: "2500",
	};

	// 1) CRM succeeds after 1 retry on 503 -> crmSynced: true
	let crmAttempts = 0;
	const okHarness = harness({
		env,
		provider: (url) => {
			if (String(url).includes("crm.example")) {
				crmAttempts += 1;
				return crmAttempts === 1 ? json({}, 503) : json({ ok: true }, 201);
			}
			return json({ id });
		},
	});
	const okResponse = await okHarness.POST(
		request({
			...values(),
			email: "  TEST.Destra.L1@Spreadit.es ",
			phone: "+34   600 123 456",
			source: "/es/diagnostico-gratuito",
			landingId: "diagnostico-gratuito",
			landingUrl:
				"https://www.destra.es/es/diagnostico-gratuito?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&gclid=TEST_GCLID_001",
			utmSource: "google",
			utmMedium: "cpc",
			utmCampaign: "TEST_DESTRA_L1",
			utmTerm: "test",
			gclid: "TEST_GCLID_001",
			idempotencyKey: "11111111-1111-4111-8111-111111111111",
		}),
	);
	assert.equal(okResponse.status, 200);
	assert.equal(crmAttempts, 2);
	assert.equal(okHarness.jobs.length, 0);
	assert.deepEqual(await okResponse.json(), {
		success: true,
		id,
		crmSynced: true,
	});
	const crmCall = okHarness.calls.find((c) => c.url === env.CRM_WEBHOOK_URL);
	assert.equal(crmCall.options.headers["X-API-Key"], env.CRM_AUTH_TOKEN);
	assert.equal(
		crmCall.options.headers["Idempotency-Key"],
		"11111111-1111-4111-8111-111111111111",
	);
	const crmBody = JSON.parse(crmCall.options.body);
	assert.equal(crmBody.email, "test.destra.l1@spreadit.es");
	assert.equal(crmBody.phone, "+34 600 123 456");
	assert.equal(crmBody.delegation, "Destra");
	assert.equal(crmBody.source, "SEM");
	assert.equal(crmBody.leadOrigin, "Google Ads");
	assert.equal(crmBody.landingId, "diagnostico-gratuito");
	assert.equal(crmBody.utmCampaign, "TEST_DESTRA_L1");
	assert.equal(crmBody.gclid, "TEST_GCLID_001");
	assert.equal(
		crmBody.idempotencyKey,
		"11111111-1111-4111-8111-111111111111",
	);
	assert.match(crmBody.inquiryText, /Forward Deployed Engineer/);
	assert.ok(!crmCall.options.body.includes("test-only-token"));

	// 2) CRM fails after retry, Resend succeeds -> 200 with crmSynced: false + [REVISAR CRM] + critical log without secrets
	const crmDown = harness({
		env,
		provider: (url) =>
			String(url).includes("crm.example")
				? Promise.reject(new Error("CRM offline"))
				: json({ id }),
	});
	const backupResponse = await crmDown.POST(request());
	assert.equal(backupResponse.status, 200);
	assert.deepEqual(await backupResponse.json(), {
		success: true,
		id,
		crmSynced: false,
	});
	const backupMail = JSON.parse(
		crmDown.calls.find((c) => c.url === "https://api.resend.com/emails").options
			.body,
	);
	assert.match(backupMail.subject, /^\[REVISAR CRM\] /);
	assert.match(backupMail.text, /AVISO CRÍTICO/);
	const loggedText = JSON.stringify(crmDown.logs);
	assert.match(loggedText, /crm_delivery_failed/);
	assert.ok(!loggedText.includes(env.CRM_AUTH_TOKEN));

	// 3) Both CRM and Resend fail -> 500
	const bothFail = harness({
		env,
		provider: (url) =>
			String(url).includes("crm.example")
				? json({}, 500)
				: json({ success: false }),
	});
	await expectError(await bothFail.POST(request()), 500, "delivery_failed");

	// 4) Invalid CRM URL (non-HTTPS) is ignored safely
	const invalid = harness({
		env: { ...env, CRM_WEBHOOK_URL: "http://crm.example.com/hook" },
	});
	const invalidRes = await invalid.POST(request());
	assert.equal(invalidRes.status, 200);
	assert.deepEqual(await invalidRes.json(), {
		success: true,
		id,
		crmSynced: false,
	});
});
test("client acknowledgment is typed, and multi-need/max-length validation stays localized", () => {
	const { schema } = harness();
	for (const locale of ["es", "en"]) {
		const messages = {
			name: `name-${locale}`,
			email: `email-${locale}`,
			company: `company-${locale}`,
			phone: `phone-${locale}`,
			need: `need-${locale}`,
			context: `context-${locale}`,
		};
		const result = schema
			.createContactRequestSchema(messages, locale)
			.safeParse({
				...values(),
				need: [],
				name: "x".repeat(121),
				company: "x".repeat(181),
				phone: "abc",
			});
		assert.equal(result.success, false);
		assert.equal(
			result.error.issues.find((issue) => issue.path[0] === "need").message,
			messages.need,
		);
		assert.equal(
			result.error.issues.find((issue) => issue.path[0] === "phone").message,
			messages.phone,
		);
		const limit = result.error.issues.find(
			(issue) => issue.path[0] === "company",
		).message;
		assert.match(limit, locale === "es" ? /caracteres/ : /characters/);
	}
	assert.equal(
		schema.contactRequestSchema.safeParse({ ...values(), need: "fde" })
			.success,
		false,
	);
	assert.equal(
		schema.contactRequestSchema.safeParse({ ...values(), need: ["unclear"] })
			.success,
		true,
	);
	assert.equal(
		schema.contactAcknowledgmentSchema.safeParse({ success: true, id }).success,
		true,
	);
	for (const payload of [
		{ data: "ok" },
		{ success: false, id },
		{ success: true, id: "" },
		{ success: true, id, error: "unsuccessful" },
	])
		assert.equal(
			schema.contactAcknowledgmentSchema.safeParse(payload).success,
			false,
		);
});

test("form associates every field error/hint, validates acknowledgments and exposes fallback/status", () => {
	const source = fs.readFileSync(
		path.join(root, "components/site/ContactExperience.tsx"),
		"utf8",
	);
	// Source contracts complement the real schema/handler tests; browser geometry is checked separately.
	for (const field of [
		"name",
		"email",
		"company",
		"phone",
		"need",
		"context",
	]) {
		assert.match(
			source,
			new RegExp(`aria-describedby=\\{describedBy\\("${field}"`),
			field,
		);
	}
	assert.match(source, /contactAcknowledgmentSchema\.safeParse/);
	assert.match(source, /mailto:contacto@destra\.es/);
	assert.match(source, /aria-busy=\{isSubmitting\}/);
	assert.match(source, /<output[^>]*aria-live="polite"/);
	assert.match(source, /turnstile\.reset/);
	assert.match(source, /new IntersectionObserver/);
	assert.match(
		fs.readFileSync(path.join(root, "app/globals.css"), "utf8"),
		/\.mobile-cta\[hidden\]\s*\{\s*display:\s*none/,
	);
});

test("contact opens as an accessible glass dialog with multi-select and resilient fallbacks", () => {
	const source = fs.readFileSync(
		path.join(root, "components/site/ContactExperience.tsx"),
		"utf8",
	);
	const shell = fs.readFileSync(
		path.join(root, "components/site/SiteShell.tsx"),
		"utf8",
	);
	const globals = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
	const copy = fs.readFileSync(
		path.join(root, "components/site/siteCopy.ts"),
		"utf8",
	);
	assert.match(source, /@radix-ui\/react-dialog/);
	assert.match(source, /a\[href=["']#contacto["']\]/);
	assert.match(source, /DialogPrimitive\.Content/);
	assert.match(source, /type="checkbox"/);
	assert.doesNotMatch(source, /next-step--drawer/);
	assert.match(shell, /id="button-glass"/);
	assert.match(shell, /feDisplacementMap/);
	assert.match(
		globals,
		/@media \(min-width: 861px\)[\s\S]*?@supports[\s\S]*?url\(["']?#button-glass["']?\)[\s\S]*?\.header-shell/,
	);
	assert.match(globals, /prefers-reduced-motion:\s*reduce[\s\S]*?transform:\s*none/);
	assert.match(globals, /\.contact-drawer/);
	assert.match(globals, /prefers-reduced-transparency:\s*reduce/);
	const chipInput = globals.match(/\.need-chip input\s*\{([^}]*)\}/)?.[1] || "";
	assert.match(chipInput, /width:\s*1px/);
	assert.doesNotMatch(chipInput, /inset:\s*0/);
	assert.match(copy, /cta:\s*"Contacto"/);
	assert.match(copy, /title:\s*"Hablemos"/);
});

test("homepage stays limited to the requested sections and footer contact details", () => {
	const home = fs.readFileSync(
		path.join(root, "components/site/EnterpriseHome.tsx"),
		"utf8",
	);
	const header = fs.readFileSync(
		path.join(root, "components/site/SiteHeader.tsx"),
		"utf8",
	);
	const footer = fs.readFileSync(
		path.join(root, "components/site/SiteFooter.tsx"),
		"utf8",
	);
	for (const id of ["servicios", "faq"])
		assert.match(home, new RegExp(`id="${id}"`));
	for (const obsolete of [
		"PrivateAISection",
		"MethodAndProof",
		"ArchitectureMap",
	])
		assert.doesNotMatch(home, new RegExp(obsolete));
	for (const href of ["#inicio", "#servicios", "#faq"])
		assert.match(header, new RegExp(href));
	for (const detail of [
		"contacto@destra.es",
		"+34 936 940 165",
		"Via Augusta 125, 2-2",
	])
		assert.match(footer, new RegExp(detail.replace("+", "\\+")));
	assert.match(footer, /trackEmailClick/);
	assert.match(footer, /trackPhoneClick/);
});

function loadClientModule(relPath, { windowObj = {}, env = {} } = {}) {
	const file = path.join(root, relPath);
	const modules = new Map();
	function load(targetFile) {
		if (modules.has(targetFile)) return modules.get(targetFile).exports;
		const mod = { exports: {} };
		modules.set(targetFile, mod);
		const source = ts.transpileModule(fs.readFileSync(targetFile, "utf8"), {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
			},
		}).outputText;
		vm.runInNewContext(
			source,
			{
				module: mod,
				exports: mod.exports,
				URL,
				URLSearchParams,
				Date,
				Set,
				Map,
				process: { env: { ...env } },
				window: windowObj,
				require(name) {
					if (name.startsWith("@/"))
						return load(`${path.join(root, name.slice(2))}.ts`);
					if (name.startsWith("."))
						return load(`${path.resolve(path.dirname(targetFile), name)}.ts`);
					return require(name);
				},
			},
			{ filename: targetFile },
		);
		return mod.exports;
	}
	return load(file);
}

function makeMemoryStorage(initial = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => map.set(k, String(v)),
		removeItem: (k) => map.delete(k),
	};
}

test("attribution captures UTMs+GCLID on landings, respects consent cookie, and never overwrites paid visits with direct reloads", () => {
	const attrMod = loadClientModule("lib/attribution.ts");
	const sessionStorage = makeMemoryStorage();
	const localStorage = makeMemoryStorage({
		"destra-cookie-consent-v2": "rejected",
	});
	let cookieJar = "";
	const baseRuntime = (url, referrer = "https://www.google.com/") => ({
		location: new URL(url),
		referrer,
		sessionStorage,
		localStorage,
		getCookie: () => cookieJar,
		setCookie: (v) => {
			cookieJar = v;
		},
		consentStorageKey: "destra-cookie-consent-v2",
	});

	// Visit 1: paid ad click on L1 without cookie consent -> stored in sessionStorage only, no cookie written
	const first = attrMod.captureAttribution(
		"diagnostico-gratuito",
		baseRuntime(
			"https://www.destra.es/es/diagnostico-gratuito?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&utm_term=test&gclid=TEST_GCLID_001",
		),
	);
	assert.equal(first.landing_id, "diagnostico-gratuito");
	assert.equal(first.utm_source, "google");
	assert.equal(first.utm_medium, "cpc");
	assert.equal(first.utm_campaign, "TEST_DESTRA_L1");
	assert.equal(first.utm_term, "test");
	assert.equal(first.gclid, "TEST_GCLID_001");
	assert.equal(cookieJar, "");

	// User accepts cookies -> 30-day first-party cookie is written immediately
	localStorage.setItem("destra-cookie-consent-v2", "accepted");
	attrMod.syncAttributionCookie(
		true,
		baseRuntime("https://www.destra.es/es/diagnostico-gratuito"),
	);
	assert.match(cookieJar, /destra_attribution=/);
	assert.match(cookieJar, /Max-Age=2592000/);

	// Visit 2: direct reload / navigation without UTMs -> paid attribution MUST NOT be overwritten
	const reloaded = attrMod.captureAttribution(
		"partner-ia",
		baseRuntime("https://www.destra.es/es/partner-ia", ""),
	);
	assert.equal(reloaded.utm_source, "google");
	assert.equal(reloaded.utm_campaign, "TEST_DESTRA_L1");
	assert.equal(reloaded.gclid, "TEST_GCLID_001");
	assert.equal(reloaded.landing_id, "partner-ia");
	assert.equal(
		reloaded.landing_url,
		"https://www.destra.es/es/diagnostico-gratuito?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L1&utm_term=test&gclid=TEST_GCLID_001",
	);

	// Booking URL propagation
	const bookingUrl = attrMod.appendAttributionToUrl(
		"https://cal.com/destra/diagnostico",
		reloaded,
	);
	assert.match(bookingUrl, /utm_source=google/);
	assert.match(bookingUrl, /gclid=TEST_GCLID_001/);
	assert.match(bookingUrl, /landing_id=partner-ia/);
});

test("analytics pushes plain dataLayer events once for form_start and prevents duplicate Google Ads conversion by default", () => {
	const dataLayer = [];
	const gtagCalls = [];
	const sessionStorage = makeMemoryStorage();
	const analytics = loadClientModule("lib/analytics.ts", {
		windowObj: {
			dataLayer,
			sessionStorage,
			gtag: (...args) => gtagCalls.push(args),
		},
		env: { NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL: "TestLabel" },
	});

	assert.equal(
		analytics.trackFormStart({
			form_id: "contact-diagnostico-gratuito",
			landing_id: "diagnostico-gratuito",
			form_location: "/es/diagnostico-gratuito",
			attribution: { utm_source: "google", gclid: "TEST_GCLID_001" },
		}),
		true,
	);
	// Second call in same session for same form is suppressed
	assert.equal(
		analytics.trackFormStart({
			form_id: "contact-diagnostico-gratuito",
			landing_id: "diagnostico-gratuito",
			form_location: "/es/diagnostico-gratuito",
		}),
		false,
	);
	analytics.trackLead({
		form_location: "/es/diagnostico-gratuito",
		landing_id: "diagnostico-gratuito",
		form_id: "contact-diagnostico-gratuito",
		crm_synced: true,
		lead_need: "unclear",
		language: "es",
		attribution: {
			utm_source: "google",
			utm_medium: "cpc",
			utm_campaign: "TEST_DESTRA_L1",
			gclid: "TEST_GCLID_001",
		},
	});
	analytics.trackEmailClick({
		link_location: "footer",
		landing_id: "diagnostico-gratuito",
	});
	analytics.trackPhoneClick({
		link_location: "footer",
		landing_id: "diagnostico-gratuito",
	});
	analytics.trackWhatsappClick({
		cta_location: "hero",
		landing_id: "diagnostico-gratuito",
	});
	analytics.trackMeetingBooked({
		booking_source: "cal.com",
		landing_id: "diagnostico-gratuito",
		confirmed: true,
	});

	assert.deepEqual(
		dataLayer.map((e) => e.event),
		[
			"form_start",
			"generate_lead",
			"click_email",
			"click_phone",
			"click_whatsapp",
			"book_meeting",
		],
	);
	assert.equal(dataLayer[1].crm_synced, true);
	assert.equal(dataLayer[1].landing_id, "diagnostico-gratuito");
	// Direct Ads conversion is NOT fired by default (managed by GTM-PCFLL3MK)
	assert.equal(gtagCalls.length, 0);
});

test("end-to-end TEST submissions across all 3 landings reach CRM+Resend and deduplicate immediate retries", async () => {
	const env = {
		...configured,
		CRM_WEBHOOK_URL: "https://crm.spreadit.example/api/leads",
		CRM_AUTH_HEADER: "Authorization",
		CRM_AUTH_TOKEN: "Bearer test-crm-secret",
	};
	const h = harness({
		env,
		provider: (url) =>
			String(url).includes("crm.spreadit.example")
				? json({ status: "created" }, 201)
				: json({ id }),
	});

	const landings = [
		{
			idx: 1,
			slug: "diagnostico-gratuito",
			need: ["unclear"],
			email: "test.destra.l1@spreadit.es",
			phone: "+34 600 000 001",
		},
		{
			idx: 2,
			slug: "partner-ia",
			need: ["fde"],
			email: "test.destra.l2@spreadit.es",
			phone: "+34 600 000 002",
		},
		{
			idx: 3,
			slug: "plataformas-sistemas-a-medida",
			need: ["solution"],
			email: "test.destra.l3@spreadit.es",
			phone: "+34 600 000 003",
		},
	];

	for (const landing of landings) {
		const res = await h.POST(
			request({
				...values(),
				name: `TEST Destra L${landing.idx}`,
				email: landing.email,
				company: `TEST Company L${landing.idx}`,
				phone: landing.phone,
				need: landing.need,
				source: `/es/${landing.slug}`,
				landingId: landing.slug,
				landingUrl: `https://www.destra.es/es/${landing.slug}?utm_source=google&utm_medium=cpc&utm_campaign=TEST_DESTRA_L${landing.idx}&utm_term=test&gclid=TEST_GCLID_00${landing.idx}`,
				utmSource: "google",
				utmMedium: "cpc",
				utmCampaign: `TEST_DESTRA_L${landing.idx}`,
				utmTerm: "test",
				gclid: `TEST_GCLID_00${landing.idx}`,
				idempotencyKey: `00000000-0000-4000-8000-00000000000${landing.idx}`,
			}),
		);
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), {
			success: true,
			id,
			crmSynced: true,
		});
	}

	const crmCalls = h.calls.filter((c) => c.url === env.CRM_WEBHOOK_URL);
	assert.equal(crmCalls.length, 3);
	const l3CrmBody = JSON.parse(crmCalls[2].options.body);
	assert.equal(l3CrmBody.landingId, "plataformas-sistemas-a-medida");
	assert.equal(l3CrmBody.utmCampaign, "TEST_DESTRA_L3");
	assert.equal(l3CrmBody.delegation, "Destra");
	assert.equal(l3CrmBody.pagePath, "/es/plataformas-sistemas-a-medida");

	// Cross-repo contract: verify every payload produced by Destra's buildCrmPayload passes leads-eres-v2-main's leadWebhookSchema
	const crmValidationsPath = path.resolve(
		root,
		"../LEADS/leads-eres-v2-main/lib/validations.ts",
	);
	if (fs.existsSync(crmValidationsPath)) {
		const crmValidations = loadClientModule(
			path.relative(root, crmValidationsPath),
		);
		for (const call of crmCalls) {
			const parsed = crmValidations.leadWebhookSchema.safeParse(
				JSON.parse(call.options.body),
			);
			assert.equal(
				parsed.success,
				true,
				parsed.success ? "" : JSON.stringify(parsed.error.issues),
			);
		}
	}

	// Immediate second submission for L1 (same email+phone normalized, even with different idempotencyKey) -> deduplicated, 0 new CRM/Resend calls
	const dupRes = await h.POST(
		request({
			...values(),
			name: "TEST Destra L1",
			email: " TEST.DESTRA.L1@SPREADIT.ES ",
			phone: "+34600000001",
			need: ["unclear"],
			source: "/es/diagnostico-gratuito",
			landingId: "diagnostico-gratuito",
			idempotencyKey: "99999999-9999-4999-8999-999999999999",
		}),
	);
	assert.equal(dupRes.status, 200);
	assert.deepEqual(await dupRes.json(), {
		success: true,
		id,
		crmSynced: true,
		deduplicated: true,
	});
	assert.equal(
		h.calls.filter((c) => c.url === env.CRM_WEBHOOK_URL).length,
		3,
	);
	assert.equal(
		h.calls.filter((c) => c.url === "https://api.resend.com/emails").length,
		3,
	);
});
