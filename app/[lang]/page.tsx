import SiteShell from "@/components/site/SiteShell";
import type { Locale } from "@/components/site/siteCopy";
import { siteSchema } from "@/lib/site";

export default async function Home({
	params,
}: { params: Promise<{ lang: string }> }) {
	// `dynamicParams = false` (layout) limita a es/en.
	const lang = (await params).lang as Locale;
	return (
		<>
			<script type="application/ld+json">
				{JSON.stringify(siteSchema(lang))}
			</script>
			<SiteShell locale={lang} />
		</>
	);
}
