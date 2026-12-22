import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// La web no usa revalidación: las páginas prerenderizadas se sirven desde los
// assets del Worker, sin KV ni R2.
export default defineCloudflareConfig({
	incrementalCache: staticAssetsIncrementalCache,
});
