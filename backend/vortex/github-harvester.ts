export type PublicRepository = {
  name: string;
  fullName: string;
  description: string | null;
  url: string;
  stars: number;
  language: string | null;
  license: string | null;
  updatedAt: string;
};

export async function searchPublicRepositories(query: string, limit = 5) {
  const normalized = query.trim().slice(0, 160);
  if (normalized.length < 2) throw new Error("Search query must contain at least two characters.");

  const url = new URL("https://api.github.com/search/repositories");
  url.searchParams.set("q", normalized);
  url.searchParams.set("per_page", String(Math.max(1, Math.min(limit, 10))));
  url.searchParams.set("sort", "stars");
  url.searchParams.set("order", "desc");

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "VORTEX-Engineering-Intelligence",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const response = await fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub repository search returned HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as {
    total_count?: number;
    items?: Array<{
      name?: string;
      full_name?: string;
      description?: string | null;
      html_url?: string;
      stargazers_count?: number;
      language?: string | null;
      license?: { spdx_id?: string | null } | null;
      updated_at?: string;
    }>;
  };
  const repositories: PublicRepository[] = (payload.items ?? []).flatMap((item) => {
    if (!item.full_name || !item.html_url) return [];
    return [
      {
        name: item.name ?? item.full_name.split("/").at(-1) ?? item.full_name,
        fullName: item.full_name,
        description: item.description ?? null,
        url: item.html_url,
        stars: item.stargazers_count ?? 0,
        language: item.language ?? null,
        license: item.license?.spdx_id ?? null,
        updatedAt: item.updated_at ?? "",
      },
    ];
  });

  return {
    query: normalized,
    total: payload.total_count ?? repositories.length,
    repositories,
    rateLimitRemaining: Number(response.headers.get("x-ratelimit-remaining") ?? "NaN"),
    authenticated: Boolean(process.env.GITHUB_TOKEN),
  };
}
