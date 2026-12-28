const GITHUB_API_BASE = "https://api.github.com";

function githubConfiguration() {
  const repository = process.env.VORTEX_DEPLOYMENT_REPOSITORY?.trim() ?? "";
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("VORTEX_DEPLOYMENT_REPOSITORY must be configured as owner/repository.");
  }
  if (!token) throw new Error("GITHUB_TOKEN is required for deployment and release publication.");
  return { repository, token };
}

async function githubRequest(endpoint: string, token: string, body: Record<string, unknown>) {
  const response = await fetch(`${GITHUB_API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "VORTEX-Engineering-Intelligence",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`GitHub publication request failed with HTTP ${response.status}.`);
  }
  const result = response.status === 204 ? null : await response.json().catch(() => null);
  return { status: response.status, result };
}

async function assertRemoteRefMatchesCommit(repository: string, token: string, ref: string, expectedCommit: string) {
  const response = await fetch(`${GITHUB_API_BASE}/repos/${repository}/commits/${encodeURIComponent(ref)}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "VORTEX-Engineering-Intelligence",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub could not resolve the approved ref (HTTP ${response.status}).`);
  const payload = (await response.json().catch(() => ({}))) as { sha?: string };
  if (!payload.sha || payload.sha.toLowerCase() !== expectedCommit.toLowerCase()) {
    throw new Error("The GitHub ref does not point to the commit verified for this run.");
  }
}

async function assertReleaseTagIsUnused(repository: string, token: string, tag: string) {
  const response = await fetch(`${GITHUB_API_BASE}/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "VORTEX-Engineering-Intelligence",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.ok) throw new Error("The requested release tag already exists; VORTEX will not retarget an existing tag.");
  if (response.status !== 404) throw new Error(`GitHub could not confirm that the release tag is unused (HTTP ${response.status}).`);
}

export async function dispatchDeploymentWorkflow(workflow: string, ref: string, expectedCommit: string) {
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(workflow)) throw new Error("Workflow must be a file name or workflow ID without path separators.");
  const branch = ref.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(branch) || branch.includes("..") || branch.includes("//")) {
    throw new Error("Deployment ref must be a valid branch name.");
  }
  const { repository, token } = githubConfiguration();
  await assertRemoteRefMatchesCommit(repository, token, branch, expectedCommit);
  const result = await githubRequest(`/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, token, { ref: branch });
  return { repository, workflow, ref: branch, commit: expectedCommit, status: result.status, dispatched: result.status === 204 };
}

export async function publishGitHubRelease(input: { tag: string; name: string; notes: string; target: string; prerelease: boolean; expectedCommit: string }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,80}$/.test(input.tag)) throw new Error("Release tag contains unsupported characters.");
  if (input.name.trim().length < 3 || input.name.length > 120) throw new Error("Release name must contain 3 to 120 characters.");
  if (input.notes.length > 12_000) throw new Error("Release notes exceed the 12,000 character limit.");
  const target = input.target.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(target) || target.includes("..") || target.includes("//")) {
    throw new Error("Release target must be a branch name.");
  }
  const { repository, token } = githubConfiguration();
  await assertRemoteRefMatchesCommit(repository, token, target, input.expectedCommit);
  await assertReleaseTagIsUnused(repository, token, input.tag);
  const response = await githubRequest(`/repos/${repository}/releases`, token, {
    tag_name: input.tag,
    target_commitish: target,
    name: input.name.trim(),
    body: input.notes,
    draft: false,
    prerelease: input.prerelease,
  });
  const release = response.result as { id?: number; html_url?: string; tag_name?: string } | null;
  return { repository, releaseId: release?.id ?? null, url: release?.html_url ?? null, tag: release?.tag_name ?? input.tag, commit: input.expectedCommit, published: response.status === 201 };
}
