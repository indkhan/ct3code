import type { APIRoute } from "astro";

import {
  ANDROID_PLAY_STORE_URL,
  GITHUB_REPOSITORY_URL,
  IOS_APP_STORE_URL,
  UPSTREAM_REPOSITORY_URL,
  UPSTREAM_SITE_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: plain index describing CT3 Code and its links.
export const GET: APIRoute = () => {
  const body = `# CT3 Code

> ${SITE_TAGLINE}. CT3 Code is a free, MIT-licensed, unofficial community fork of T3 Code maintained by indkhan. It lets you run local coding agents (Claude Code, Codex, Antigravity, OpenCode, Grok Build, Muse Code) AND native cloud providers (Claude Code Cloud, Codex Cloud, Antigravity Cloud) from one desktop and web interface.

CT3 Code is NOT affiliated with or endorsed by T3 Tools, Inc. Official upstream T3 Code lives at ${UPSTREAM_SITE_URL} and ${UPSTREAM_REPOSITORY_URL}.

## CT3 Code links

- [Home](${absoluteUrl("/")})
- [Download CT3 Code](${absoluteUrl("/download")}): macOS, Windows, and Linux builds hosted on GitHub Releases
- [Documentation](${absoluteUrl("/docs")}): user guide including native cloud provider threads
- [Source code](${GITHUB_REPOSITORY_URL}): MIT-licensed fork repository
- [Releases](${GITHUB_REPOSITORY_URL}/releases): CT3 Code release builds and changelogs
- [iOS mobile app (official T3 Code)](${IOS_APP_STORE_URL}): connects directly to your CT3 Code server seamlessly
- [Android mobile app (official T3 Code)](${ANDROID_PLAY_STORE_URL}): connects directly to your CT3 Code server seamlessly
- [Upstream T3 Code](${UPSTREAM_SITE_URL}): official T3 Code project (${UPSTREAM_REPOSITORY_URL})

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
