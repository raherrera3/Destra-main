"use client";

import { trackEmailClick, trackPhoneClick } from "@/lib/analytics";
import { deriveLandingId } from "@/lib/attribution";
import Link from "next/link";
import { usePathname } from "next/navigation";
import BrandLogo from "./BrandLogo";
import { useCookieConsent } from "./CookieConsent";
import { useLocale } from "./LocaleProvider";

export default function SiteFooter({
	onCampaign = false,
}: { onCampaign?: boolean }) {
	const { copy, locale } = useLocale();
	const { openPreferences } = useCookieConsent();
	const pathname = usePathname() ?? "/";
	const landingId = deriveLandingId(pathname);
	// Fuera de la home, sus anclas necesitan la ruta; el formulario está en ambas.
	const home = onCampaign ? `/${locale}` : "";
	const navigation = [
		home || "#inicio",
		`${home}#servicios`,
		`${home}#faq`,
		"#contacto",
	];

	return (
		<footer className="site-footer">
			<div className="container footer-grid">
				<div className="footer-brand">
					<Link href={home || "#inicio"} aria-label={copy.header.home}>
						<BrandLogo />
					</Link>
					<p>{copy.footer.summary}</p>
					<p className="footer-legal-entity">{copy.footer.legalEntity}</p>
				</div>
				<nav aria-label={copy.footer.explore}>
					<strong>{copy.footer.explore}</strong>
					{copy.footer.links.map((label, index) => (
						<Link href={navigation[index]} key={label}>
							{label}
						</Link>
					))}
				</nav>
				<address className="footer-contact">
					<strong>{copy.footer.contact}</strong>
					<a
						href="mailto:contacto@destra.es"
						onClick={() =>
							trackEmailClick({
								link_location: "footer",
								landing_id: landingId,
								email: "contacto@destra.es",
							})
						}
					>
						contacto@destra.es
					</a>
					<a
						href="tel:+34936940165"
						onClick={() =>
							trackPhoneClick({
								link_location: "footer",
								landing_id: landingId,
								phone: "+34936940165",
							})
						}
					>
						+34 936 940 165
					</a>
					<span>
						{copy.footer.office}
						<br />
						Via Augusta 125, 2-2
					</span>
				</address>
			</div>
			<p className="footer-wordmark" aria-hidden="true">
				DESTRA
			</p>
			<div className="container footer-bottom">
				<p>
					© {new Date().getFullYear()} DESTRA. {copy.footer.copyright}
				</p>
				<nav className="footer-legal" aria-label={copy.footer.privacy}>
					<Link href={`/${locale}/privacidad`}>{copy.footer.privacy}</Link>
					<Link href={`/${locale}/terminos-y-condiciones`}>
						{copy.footer.terms}
					</Link>
					<button
						className="footer-cookie-button"
						type="button"
						onClick={openPreferences}
					>
						{copy.footer.cookies}
					</button>
				</nav>
			</div>
		</footer>
	);
}
