import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");

// The sidebar follows the "Documentation index" section of README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  return ["/", ...groups];
}

export default defineConfig({
  title: "CT3 Code Docs",
  description:
    "How to install, use, and run CT3 Code, an unofficial fork of T3 Code with native cloud coding agent providers.",
  logo: { image: "/logo.svg", text: "Code", href: "https://indkhan.github.io/ct3code" },
  github: { owner: "indkhan", repo: "ct3code", dir: "apps/docs" },
  theme: { mode: "dark", toggle: false },
  content: { root: DOCS_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: "https://indkhan.github.io/ct3code/download", label: "Download" }],
    repo: false,
  },
  // Mirrors the CT3 Code footer in apps/marketing/src/layouts/Layout.astro.
  footer: {
    copyright: `Unofficial fork of T3 Code by indkhan · MIT licensed`,
    links: [
      { label: "GitHub", href: "https://github.com/indkhan/ct3code" },
      { label: "Releases", href: "https://github.com/indkhan/ct3code/releases" },
      { label: "Download", href: "https://indkhan.github.io/ct3code/download" },
      { label: "Upstream T3 Code", href: "https://t3.codes" },
      {
        label: "iOS app (T3 Code)",
        href: "https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824",
      },
      {
        label: "Android app (T3 Code)",
        href: "https://play.google.com/store/apps/details?id=com.t3tools.t3code",
      },
      { label: "Terms", href: "https://indkhan.github.io/ct3code/terms-of-service" },
      { label: "Privacy", href: "https://indkhan.github.io/ct3code/privacy-policy" },
      { label: "Security", href: "https://indkhan.github.io/ct3code/security-policy" },
    ],
  },
  ai: { openInChat: false },
  feedback: false,
  // apps/marketing serves the site-wide robots.txt.
  seo: { robots: false },
  // Served from apps/marketing's output at indkhan.github.io/ct3code/docs.
  deployment: { site: "https://indkhan.github.io", base: "/docs" },
});
