import { GITHUB_REPOSITORY_URL, SITE_ORIGIN, withBase } from "./site";

export const SITE_NAME = "CT3 Code";
export const SITE_TAGLINE =
  "Unofficial fork of T3 Code with native cloud providers for coding agents";

export const OFFICIAL_PROFILES = [GITHUB_REPOSITORY_URL] as const;

export type JsonLd = Record<string, unknown>;

export const absoluteUrl = (pathname: string): string =>
  new URL(withBase(pathname), SITE_ORIGIN).href;

const HOME_URL = absoluteUrl("/");
const AUTHOR_ID = `${HOME_URL}#author`;
const WEBSITE_ID = `${HOME_URL}#website`;
const SOFTWARE_ID = `${HOME_URL}#software`;

export const organizationJsonLd = (): JsonLd => ({
  "@type": "Person",
  "@id": AUTHOR_ID,
  name: "indkhan",
  url: "https://github.com/indkhan",
  sameAs: ["https://github.com/indkhan"],
});

export const websiteJsonLd = (): JsonLd => ({
  "@type": "WebSite",
  "@id": WEBSITE_ID,
  name: SITE_NAME,
  url: HOME_URL,
  publisher: { "@id": AUTHOR_ID },
});

export const softwareJsonLd = (description: string): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": SOFTWARE_ID,
  name: SITE_NAME,
  description,
  url: HOME_URL,
  downloadUrl: absoluteUrl("/download"),
  applicationCategory: "DeveloperApplication",
  operatingSystem: "macOS, Windows, Linux",
  license: "https://opensource.org/license/mit",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  author: { "@id": AUTHOR_ID },
  sameAs: [...OFFICIAL_PROFILES],
});

export const breadcrumbJsonLd = (items: ReadonlyArray<{ name: string; path: string }>): JsonLd => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: absoluteUrl(item.path),
  })),
});

export const jsonLdGraph = (nodes: ReadonlyArray<JsonLd>): string =>
  // `<` is escaped so page text inside the graph can never close the script tag.
  JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");

// Indexable static pages. The 404 (noindex) and the /95 easter egg stay out of the sitemap.
export const STATIC_PAGES = [
  { path: "/", priority: "1.0" },
  { path: "/download", priority: "0.9" },
  { path: "/legal", priority: "0.3" },
  { path: "/privacy-policy", priority: "0.3" },
  { path: "/security-policy", priority: "0.3" },
  { path: "/terms-of-service", priority: "0.3" },
] as const;
