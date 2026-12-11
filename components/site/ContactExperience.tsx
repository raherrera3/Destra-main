"use client";
import {
	trackEmailClick,
	trackEvent,
	trackFormStart,
	trackLead,
} from "@/lib/analytics";
import { getAttribution } from "@/lib/attribution";
import { zodResolver } from "@hookform/resolvers/zod";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AlertCircle, ArrowUpRight, CheckCircle2, X } from "lucide-react";
import Script from "next/script";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useLocale } from "./LocaleProvider";
import type { CampaignFormCopy } from "./campaign/content/types";
import {
	type ContactRequest,
	type NeedValue,
	contactAcknowledgmentSchema,
	createContactRequestSchema,
	needValues,
} from "./contactSchema";
import type { ContactErrorCode } from "./siteCopy";

type Turnstile = {
	render: (
		element: HTMLElement,
		options: {
			sitekey: string;
			action: string;
			language: string;
			size: "flexible";
			callback: (token: string) => void;
			"expired-callback": () => void;
			"error-callback": () => void;
			"timeout-callback": () => void;
		},
	) => string;
	remove: (id: string) => void;
	reset: (id: string) => void;
};
declare global {
	interface Window {
		turnstile?: Turnstile;
	}
}
const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

function createIdempotencyKey(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const TECHNICAL_FIELDS = new Set([
	"website",
	"startedAt",
	"source",
	"turnstileToken",
	"landingId",
	"landingUrl",
	"utmSource",
	"utmMedium",
	"utmCampaign",
	"utmTerm",
	"utmContent",
	"gclid",
	"gbraid",
	"wbraid",
	"referrer",
	"idempotencyKey",
]);

function Field({
	id,
	label,
	error,
	children,
	required,
	full,
	aside,
}: {
	id: string;
	label: string;
	error?: string;
	children: React.ReactNode;
	required?: boolean;
	full?: boolean;
	aside?: React.ReactNode;
}) {
	return (
		<label className={full ? "field field--full" : "field"} htmlFor={id}>
			<span className="field__label">
				<span>
					{label}
					{required && <em aria-hidden="true">*</em>}
				</span>
				{aside}
			</span>
			{children}
			{error && (
				<small className="field-error" id={`${id}-error`}>
					{error}
				</small>
			)}
		</label>
	);
}
export default function ContactExperience({
	campaign,
}: { campaign?: CampaignFormCopy & { need: NeedValue; landingId?: string } }) {
	const { copy, locale } = useLocale();
	// En las landings: textos propios y la necesidad ya marcada.
	const contact = { ...copy.contact, submit: copy.form.submit, ...campaign };
	const landingId = campaign?.landingId ?? "home";
	const formId = `contact-${landingId}`;
	const initialNeed: NeedValue[] = campaign ? [campaign.need] : [];
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [sent, setSent] = useState(false);
	const [serverError, setServerError] = useState("");
	const summary = useRef<HTMLDivElement>(null);
	const section = useRef<HTMLElement>(null);
	const submittingRef = useRef(false);
	// Estado y no ref: el contenido del portal se monta un render después de
	// abrir, y el efecto del teclado tiene que volver a ejecutarse entonces.
	const [drawer, setDrawer] = useState<HTMLDivElement | null>(null);
	const verificationContainer = useRef<HTMLDivElement>(null);
	const widget = useRef<string | null>(null);
	const [verificationReady, setVerificationReady] = useState(false);
	const [verificationError, setVerificationError] = useState(false);
	const previousLocale = useRef(locale);
	const startedAt = useRef(Date.now());
	const schema = useMemo(
		() => createContactRequestSchema(copy.form.validation, locale),
		[copy, locale],
	);
	const {
		register,
		handleSubmit,
		getValues,
		setValue,
		reset,
		trigger,
		control,
		formState: { errors, isSubmitting, submitCount },
	} = useForm<ContactRequest>({
		resolver: zodResolver(schema),
		defaultValues: {
			name: "",
			email: "",
			company: "",
			phone: "",
			need: initialNeed,
			context: "",
			website: "",
			startedAt: startedAt.current,
			source: "/",
			turnstileToken: "",
			landingId,
			landingUrl: "",
			utmSource: "",
			utmMedium: "",
			utmCampaign: "",
			utmTerm: "",
			utmContent: "",
			gclid: "",
			gbraid: "",
			wbraid: "",
			referrer: "",
			idempotencyKey: "",
		},
	});
	useEffect(() => {
		const attribution = getAttribution(landingId);
		setValue("landingId", attribution.landing_id || landingId);
		setValue("landingUrl", attribution.landing_url);
		setValue("utmSource", attribution.utm_source);
		setValue("utmMedium", attribution.utm_medium);
		setValue("utmCampaign", attribution.utm_campaign);
		setValue("utmTerm", attribution.utm_term);
		setValue("utmContent", attribution.utm_content);
		setValue("gclid", attribution.gclid);
		setValue("gbraid", attribution.gbraid);
		setValue("wbraid", attribution.wbraid);
		setValue("referrer", attribution.referrer);
		if (!getValues("idempotencyKey")) {
			setValue("idempotencyKey", createIdempotencyKey());
		}
	}, [getValues, landingId, setValue]);
	useEffect(() => {
		if (!section.current) return;
		const sticky = document.querySelector<HTMLAnchorElement>(".mobile-cta");
		if (!sticky) return;
		if (!("IntersectionObserver" in window)) {
			sticky.hidden = true;
			return;
		}
		const observer = new IntersectionObserver(([entry]) => {
			sticky.hidden = entry.isIntersecting;
		});
		observer.observe(section.current);
		return () => {
			observer.disconnect();
			sticky.hidden = false;
		};
	}, []);
	useEffect(() => {
		if (previousLocale.current === locale) return;
		previousLocale.current = locale;
		if (submitCount) void trigger();
	}, [locale, submitCount, trigger]);
	useEffect(() => {
		const turnstile = window.turnstile;
		if (
			!verificationReady ||
			!drawerOpen ||
			!siteKey ||
			!turnstile ||
			!verificationContainer.current ||
			sent
		)
			return;
		setValue("turnstileToken", "");
		setVerificationError(false);
		try {
			widget.current = turnstile.render(verificationContainer.current, {
				sitekey: siteKey,
				action: "contact",
				language: locale,
				size: "flexible",
				callback: (token) => {
					setValue("turnstileToken", token);
					setVerificationError(false);
				},
				"expired-callback": () => {
					setValue("turnstileToken", "");
					setVerificationError(true);
				},
				"error-callback": () => {
					setValue("turnstileToken", "");
					setVerificationError(true);
				},
				"timeout-callback": () => {
					setValue("turnstileToken", "");
					setVerificationError(true);
				},
			});
		} catch {
			setVerificationError(true);
		}
		return () => {
			if (widget.current !== null) turnstile.remove(widget.current);
			widget.current = null;
			setValue("turnstileToken", "");
		};
	}, [verificationReady, drawerOpen, locale, sent, setValue]);
	useEffect(() => {
		const choose = (event: MouseEvent) => {
			const element = event.target as HTMLElement;
			const target = element.closest<HTMLElement>("[data-intent]");
			const intent = target?.dataset.intent as NeedValue | undefined;
			if (intent && needValues.includes(intent)) {
				const selected = getValues("need");
				if (!selected.includes(intent))
					setValue("need", [...selected, intent], { shouldValidate: false });
			}
			const opener = element.closest<HTMLElement>(
				'a[href="#contacto"], [data-contact-open]',
			);
			if (!opener) return;
			event.preventDefault();
			setDrawerOpen(true);
		};
		document.addEventListener("click", choose);
		if (window.location.hash === "#contacto") setDrawerOpen(true);
		return () => document.removeEventListener("click", choose);
	}, [getValues, setValue]);
	// Móvil con teclado: el panel se ajusta al área visible (visualViewport)
	// en lugar de al alto de la pantalla, que el teclado tapa en iOS. Al
	// abrirse el teclado, el campo activo vuelve a quedar a la vista.
	useEffect(() => {
		const viewport = window.visualViewport;
		const element = drawer;
		if (!viewport || !element) return;
		const sync = () => {
			element.style.setProperty("--vv-height", `${viewport.height}px`);
			element.style.setProperty("--vv-top", `${viewport.offsetTop}px`);
		};
		const reveal = () => {
			sync();
			const active = document.activeElement;
			if (
				active instanceof HTMLElement &&
				element.contains(active) &&
				active.matches("input, select, textarea")
			)
				active.scrollIntoView({ block: "nearest" });
		};
		sync();
		viewport.addEventListener("resize", reveal);
		viewport.addEventListener("scroll", sync);
		return () => {
			viewport.removeEventListener("resize", reveal);
			viewport.removeEventListener("scroll", sync);
		};
	}, [drawer]);
	useEffect(() => {
		if (submitCount && Object.keys(errors).length) summary.current?.focus();
	}, [errors, submitCount]);
	useEffect(() => {
		if (drawerOpen)
			trackEvent("contact_form_open", {
				form_location: window.location.pathname,
				landing_id: landingId,
				form_id: formId,
			});
	}, [drawerOpen, formId, landingId]);
	const handleFormStart = () => {
		trackFormStart({
			form_id: formId,
			landing_id: landingId,
			form_location: window.location.pathname,
			attribution: getAttribution(landingId),
		});
	};
	const submit = async (values: ContactRequest) => {
		if (submittingRef.current) return;
		submittingRef.current = true;
		setServerError("");
		if (!siteKey) {
			setServerError(copy.form.errors.not_configured);
			submittingRef.current = false;
			return;
		}
		if (!values.turnstileToken) {
			setServerError(copy.form.errors.verification_failed);
			submittingRef.current = false;
			return;
		}
		try {
			const attribution = getAttribution(landingId);
			const idempotencyKey = values.idempotencyKey || createIdempotencyKey();
			setValue("idempotencyKey", idempotencyKey);
			const requestBody: ContactRequest = {
				...values,
				source: window.location.pathname,
				landingId: attribution.landing_id || landingId,
				landingUrl: attribution.landing_url || window.location.href,
				utmSource: attribution.utm_source,
				utmMedium: attribution.utm_medium,
				utmCampaign: attribution.utm_campaign,
				utmTerm: attribution.utm_term,
				utmContent: attribution.utm_content,
				gclid: attribution.gclid,
				gbraid: attribution.gbraid,
				wbraid: attribution.wbraid,
				referrer: attribution.referrer,
				idempotencyKey,
			};
			const response = await fetch("/api/contact", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(requestBody),
				signal: AbortSignal.timeout(30_000),
				cache: "no-store",
			});
			const payload: unknown = await response.json().catch(() => null);
			const acknowledgment = contactAcknowledgmentSchema.safeParse(payload);
			if (!response.ok || !acknowledgment.success) {
				const code =
					payload &&
					typeof payload === "object" &&
					"code" in payload &&
					typeof payload.code === "string" &&
					Object.hasOwn(copy.form.errors, payload.code)
						? (payload.code as ContactErrorCode)
						: "delivery_failed";
				setServerError(copy.form.errors[code]);
				return;
			}
			setSent(true);
			// Conversión para GA4 y Google Ads: solo cuando el servidor aceptó el lead.
			trackLead({
				form_location: window.location.pathname,
				landing_id: requestBody.landingId || landingId,
				form_id: formId,
				crm_synced: Boolean(acknowledgment.data.crmSynced),
				lead_need: values.need.join(","),
				language: locale,
				attribution,
			});
			startedAt.current = Date.now();
			reset({
				name: "",
				email: "",
				company: "",
				phone: "",
				need: initialNeed,
				context: "",
				website: "",
				startedAt: startedAt.current,
				source: "/",
				turnstileToken: "",
				landingId: attribution.landing_id || landingId,
				landingUrl: attribution.landing_url,
				utmSource: attribution.utm_source,
				utmMedium: attribution.utm_medium,
				utmCampaign: attribution.utm_campaign,
				utmTerm: attribution.utm_term,
				utmContent: attribution.utm_content,
				gclid: attribution.gclid,
				gbraid: attribution.gbraid,
				wbraid: attribution.wbraid,
				referrer: attribution.referrer,
				idempotencyKey: createIdempotencyKey(),
			});
		} catch {
			setServerError(copy.form.errors.unexpected_failure);
		} finally {
			submittingRef.current = false;
			setValue("turnstileToken", "");
			if (widget.current !== null && window.turnstile)
				window.turnstile.reset(widget.current);
		}
	};
	const contextLength = (useWatch({ control, name: "context" }) ?? "").length;
	const describedBy = (name: keyof ContactRequest) =>
		errors[name] ? `${name}-error` : undefined;
	const entries = Object.entries(errors).filter(
		([key]) => !TECHNICAL_FIELDS.has(key),
	);
	const l = copy.form.labels;
	return (
		<DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
			<section
				ref={section}
				className="contact section band band--electric"
				id="contacto"
				aria-labelledby="contact-title"
			>
				<div className="container contact-intro">
					<div className="contact-copy">
						<h2 id="contact-title">
							{contact.title}
							<span className="accent-text">.</span>
						</h2>
						<p>{contact.lead}</p>
						<button
							className="button button--primary contact-open"
							type="button"
							data-contact-open
						>
							{contact.open}
							<span className="button__icon">
								<ArrowUpRight aria-hidden />
							</span>
						</button>
					</div>
				</div>
			</section>

			<DialogPrimitive.Portal>
				<DialogPrimitive.Overlay className="contact-drawer-overlay" />
				<DialogPrimitive.Content
					ref={setDrawer}
					className="contact-drawer"
					onOpenAutoFocus={(event) => {
						// Con ratón, el primer campo útil. En pantalla táctil, el
						// panel: enfocar un campo abriría el teclado sin pedirlo y
						// desplazaría el panel más allá del título.
						event.preventDefault();
						if (window.matchMedia("(pointer: fine)").matches)
							document.getElementById("name")?.focus();
						else
							(event.currentTarget as HTMLElement | null)?.focus({
								preventScroll: true,
							});
					}}
				>
					<div className="contact-drawer__shell">
						<DialogPrimitive.Close
							className="contact-drawer__close"
							aria-label={copy.contact.close}
						>
							<X aria-hidden />
						</DialogPrimitive.Close>
						<header className="contact-drawer__header">
							<DialogPrimitive.Title className="contact-drawer__title">
								{contact.title}
							</DialogPrimitive.Title>
							<DialogPrimitive.Description className="contact-drawer__lead">
								{contact.lead}
							</DialogPrimitive.Description>
						</header>
						<div className="form-panel">
							{sent ? (
								<div className="form-success" aria-live="polite">
									<CheckCircle2 aria-hidden />
									<h3>{copy.contact.successTitle}</h3>
									<p>{copy.contact.success}</p>
									<button
										className="button button--secondary"
										type="button"
										onClick={() => setSent(false)}
									>
										{copy.contact.again}
									</button>
								</div>
							) : (
								<form
									className="contact-form"
									// "Intro" en un campo de una línea pasa al siguiente en vez de
									// enviar el formulario a medio rellenar (teclado móvil).
									onKeyDown={(event) => {
										const target = event.target;
										if (
											event.key !== "Enter" ||
											!(target instanceof HTMLInputElement) ||
											target.type === "checkbox"
										)
											return;
										event.preventDefault();
										const controls = [
											...event.currentTarget.querySelectorAll<HTMLElement>(
												"input:not([type=hidden]):not([type=checkbox]):not([tabindex='-1']), select, textarea",
											),
										];
										controls[controls.indexOf(target) + 1]?.focus();
									}}
									onInput={handleFormStart}
									onChange={handleFormStart}
									onSubmit={handleSubmit(submit)}
									aria-busy={isSubmitting}
									noValidate
								>
									<div className="contact-form__body">
										{entries.length > 0 && (
											// Una línea: el detalle ya está junto a cada campo.
											<div
												className="error-summary"
												ref={summary}
												role="alert"
												tabIndex={-1}
											>
												{copy.form.errorSummary}
											</div>
										)}
										<fieldset className="need-choice">
											<legend className="form-group-label">
												{l.need}
												<span className="form-group-label__hint">
													{copy.form.placeholder}
												</span>
											</legend>
											<div
												className="need-chips"
												aria-describedby={describedBy("need")}
											>
												{needValues.map((value) => (
													<span className="need-chip" key={value}>
														<input
															type="checkbox"
															id={`need-${value}`}
															value={value}
															aria-invalid={!!errors.need}
															{...register("need")}
														/>
														<label htmlFor={`need-${value}`}>
															<i className="need-chip__tick" />
															{copy.form.needs[value]}
														</label>
													</span>
												))}
											</div>
											{errors.need?.message && (
												<small className="field-error" id="need-error">
													{errors.need.message}
												</small>
											)}
										</fieldset>
										<div className="field-row">
											<Field
												id="name"
												label={l.name}
												required
												error={errors.name?.message}
											>
												<input
													id="name"
													autoComplete="name"
													placeholder={copy.form.hints.name}
													enterKeyHint="next"
													aria-invalid={!!errors.name}
													aria-describedby={describedBy("name")}
													{...register("name")}
												/>
											</Field>
											<Field
												id="email"
												label={l.email}
												required
												error={errors.email?.message}
											>
												<input
													id="email"
													type="email"
													autoComplete="email"
													placeholder={copy.form.hints.email}
													enterKeyHint="next"
													aria-invalid={!!errors.email}
													aria-describedby={describedBy("email")}
													{...register("email")}
												/>
											</Field>
										</div>
										<div className="field-row">
											<Field
												id="company"
												label={l.company}
												required
												error={errors.company?.message}
											>
												<input
													id="company"
													autoComplete="organization"
													placeholder={copy.form.hints.company}
													enterKeyHint="next"
													aria-invalid={!!errors.company}
													aria-describedby={describedBy("company")}
													{...register("company")}
												/>
											</Field>
											<Field
												id="phone"
												label={l.phone}
												required
												error={errors.phone?.message}
											>
												<input
													id="phone"
													type="tel"
													autoComplete="tel"
													inputMode="tel"
													placeholder={copy.form.hints.phone}
													enterKeyHint="next"
													aria-invalid={!!errors.phone}
													aria-describedby={describedBy("phone")}
													{...register("phone")}
												/>
											</Field>
										</div>
										<Field
											id="context"
											label={l.context}
											required
											full
											error={errors.context?.message}
											aside={
												<span
													className="field-counter"
													data-ok={contextLength >= 20 || undefined}
													aria-hidden="true"
												>
													{contextLength < 20
														? `${contextLength} / 20 · ${copy.form.counterMin}`
														: `${contextLength} ${copy.form.counter}`}
												</span>
											}
										>
											<textarea
												id="context"
												rows={3}
												placeholder={copy.form.hints.context}
												aria-invalid={!!errors.context}
												aria-describedby={describedBy("context")}
												{...register("context")}
											/>
										</Field>
										<div className="honeypot" aria-hidden="true">
											<label>
												Website
												<input
													tabIndex={-1}
													autoComplete="off"
													{...register("website")}
												/>
											</label>
										</div>
										<input
											type="hidden"
											{...register("startedAt", { valueAsNumber: true })}
										/>
										<input type="hidden" {...register("landingId")} />
										<input type="hidden" {...register("landingUrl")} />
										<input type="hidden" {...register("utmSource")} />
										<input type="hidden" {...register("utmMedium")} />
										<input type="hidden" {...register("utmCampaign")} />
										<input type="hidden" {...register("utmTerm")} />
										<input type="hidden" {...register("utmContent")} />
										<input type="hidden" {...register("gclid")} />
										<input type="hidden" {...register("gbraid")} />
										<input type="hidden" {...register("wbraid")} />
										<input type="hidden" {...register("referrer")} />
										<input type="hidden" {...register("idempotencyKey")} />
										{siteKey && (
											<>
												<Script
													src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
													strategy="afterInteractive"
													onReady={() => setVerificationReady(true)}
													onError={() => setVerificationError(true)}
												/>
												<div
													className="turnstile-slot"
													ref={verificationContainer}
												/>
												{verificationError && (
													<p role="alert">
														{copy.form.errors.verification_failed}{" "}
														<a
															href="mailto:contacto@destra.es"
															onClick={() =>
																trackEmailClick({
																	link_location:
																		"contact_form_verification_fallback",
																	landing_id: landingId,
																	email: "contacto@destra.es",
																})
															}
														>
															contacto@destra.es
														</a>
													</p>
												)}
											</>
										)}
										<output className="sr-only" aria-live="polite">
											{isSubmitting ? copy.form.sending : ""}
										</output>
									</div>
									<div className="contact-form__footer">
										{/* El resultado del envío aparece junto al botón, que es
										 * donde está la mirada al pulsar. */}
										{serverError ? (
											<p className="server-error" role="alert">
												<AlertCircle aria-hidden />
												<span>
													{serverError} {copy.form.retry}{" "}
													<a
														href="mailto:contacto@destra.es"
														onClick={() =>
															trackEmailClick({
																link_location: "contact_form_server_fallback",
																landing_id: landingId,
																email: "contacto@destra.es",
															})
														}
													>
														contacto@destra.es
													</a>
												</span>
											</p>
										) : (
											<p className="contact-drawer__privacy">
												{copy.contact.privacy}
											</p>
										)}
										<button
											className="button button--primary form-submit"
											type="submit"
											disabled={isSubmitting}
										>
											{isSubmitting ? copy.form.sending : contact.submit}{" "}
											<ArrowUpRight aria-hidden />
										</button>
									</div>
								</form>
							)}
						</div>
					</div>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
