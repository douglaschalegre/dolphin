import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { inc, valid } from "semver";
import { releaseType } from "./release-policy.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function planReleases(cwd, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("Commit de release inválido.");
  const previousTag = git(cwd, "describe", "--tags", "--first-parent", "--match", "v[0-9]*", "--abbrev=0", sha);
  let version = valid(previousTag.slice(1));
  if (!version) throw new Error(`Tag SemVer inválida: ${previousTag}`);

  // Start at the commit that installs this automation, leaving older releases intact.
  const introduced = git(cwd, "log", "--first-parent", "--diff-filter=A", "--format=%H", sha,
    "--", "scripts/publish-release.mjs").split("\n").at(-1);
  if (!introduced) throw new Error("Não foi possível localizar o início da automação.");
  const pending = git(cwd, "rev-list", "--first-parent", "--reverse", `${previousTag}..${sha}`).split("\n").filter(Boolean);
  const introductionIndex = pending.indexOf(introduced);
  const commits = introductionIndex < 0 ? pending : pending.slice(introductionIndex);
  return commits.map(commit => {
    const title = git(cwd, "show", "-s", "--format=%s", commit);
    version = inc(version, releaseType(title));
    return { sha: commit, tag: `v${version}`, title };
  });
}

export async function publishReleases({ cwd, sha, repository, token, request = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !token) {
    throw new Error("Repositório ou token de release ausente.");
  }
  const releases = planReleases(cwd, sha);
  for (const release of releases) {
    const response = await request(`https://api.github.com/repos/${repository}/releases`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tag_name: release.tag,
        target_commitish: release.sha,
        name: release.tag,
        generate_release_notes: true,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(`GitHub recusou ${release.tag}: ${response.status} ${result.message}`);
    // Keep subsequent releases in this run based on the tag just published.
    git(cwd, "tag", release.tag, release.sha);
    console.log(`Release publicada: ${result.html_url}`);
  }
  if (!releases.length) console.log("Este commit já possui uma release.");
  return releases;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await publishReleases({ cwd: process.cwd(), sha: process.env.GITHUB_SHA,
    repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
}
