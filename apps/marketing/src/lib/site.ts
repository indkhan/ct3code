export const GITHUB_REPOSITORY = "indkhan/ct3code";
export const GITHUB_REPOSITORY_URL = `https://github.com/${GITHUB_REPOSITORY}`;
export const GITHUB_FORK_URL = `${GITHUB_REPOSITORY_URL}/fork`;

export const UPSTREAM_REPOSITORY = "pingdotgg/t3code";
export const UPSTREAM_REPOSITORY_URL = `https://github.com/${UPSTREAM_REPOSITORY}`;
export const UPSTREAM_SITE_URL = "https://t3.codes";

export const SITE_ORIGIN = "https://indkhan.github.io";

// Official upstream T3 Code mobile store listings (compatible with self-hosted servers).
export const IOS_APP_STORE_URL =
  "https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824";

export const ANDROID_PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.t3tools.t3code";

const rawBase =
  typeof import.meta !== "undefined" &&
  import.meta.env &&
  typeof import.meta.env.BASE_URL === "string"
    ? import.meta.env.BASE_URL
    : "";

export const BASE_PATH = rawBase === "/" ? "" : rawBase.replace(/\/+$/, "");

export function withBase(path: string): string {
  if (!path || path === "/") return BASE_PATH ? `${BASE_PATH}/` : "/";
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (BASE_PATH && (normalized === BASE_PATH || normalized.startsWith(`${BASE_PATH}/`))) {
    return normalized;
  }
  return `${BASE_PATH}${normalized}`;
}
