import { defineConfig } from "astro/config";

import { LOCALES } from "./src/i18n/locales.ts";

// Astro loads env with an empty prefix, and under `vp run` Vite+'s loadEnv then reports every
// variable to the task cache. Any env difference (TERM, VP_RAW_SUBCOMMAND, an agent's session
// vars) would rerun `astro check`. Without the runner client, loadEnv reads process.env directly;
// file tracking does not use this client.
delete process.env.VP_RUN_NODE_CLIENT_PATH;

const rawBase = process.env.ASTRO_BASE ?? "/ct3code";
const base = rawBase === "/" ? "/" : `/${rawBase.replace(/^\/+|\/+$/g, "")}`;

export default defineConfig({
  site: "https://indkhan.github.io",
  base,
  trailingSlash: "never",
  // English stays unprefixed at `/`; see src/i18n/locales.ts for each locale's URL segment.
  i18n: {
    defaultLocale: "en",
    locales: LOCALES.map(({ code, path }) =>
      !path || path === code ? code : { path, codes: [code] },
    ),
    routing: { prefixDefaultLocale: false },
  },
  server: {
    port: Number(process.env.PORT ?? 4173),
  },
});
