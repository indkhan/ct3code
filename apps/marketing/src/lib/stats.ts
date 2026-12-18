import { GITHUB_REPOSITORY } from "./site";

const formatStars = (stars: number) =>
  stars < 1000 ? String(stars) : `${Math.floor(stars / 1000)}k+`;

// Runs at build time so each deploy picks up the current star count when available.
// Falls back cleanly to null so GitHub Pages builds never fail on rate limits or brand-new forks.
async function fetchGithubStars(): Promise<string | null> {
  const envStars = process.env.CT3CODE_GITHUB_STARS ?? process.env.T3CODE_GITHUB_STARS;
  if (envStars !== undefined && envStars !== "") {
    const parsed = Number(envStars);
    if (Number.isInteger(parsed) && parsed > 0) return formatStars(parsed);
    if (parsed === 0) return null;
  }

  const token = process.env.GITHUB_TOKEN;
  try {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ct3code-marketing",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
    const { stargazers_count: stars } = (await response.json()) as { stargazers_count: number };
    return Number.isInteger(stars) && stars > 0 ? formatStars(stars) : null;
  } catch (error) {
    console.warn(`Could not fetch GitHub stars for ${GITHUB_REPOSITORY}`, error);
    return null;
  }
}

export const MARKETING_STATS = {
  githubStars: await fetchGithubStars(),
  // Upstream T3 Code developer base that CT3 Code builds upon.
  upstreamUsers: "500,000",
} as const;
