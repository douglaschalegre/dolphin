import { pathToFileURL } from "node:url";

// Squash merges preserve this title as the single commit added to main.
export function releaseType(title) {
  const match = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^()\r\n]+\))?(!)?: \S[^\r\n]*$/.exec(title ?? "");
  if (!match) {
    throw new Error("Use um título Conventional Commits, como fix: corrigir memória, feat: adicionar agente ou feat!: alterar API.");
  }
  return match[2] ? "major" : match[1] === "feat" ? "minor" : "patch";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`Bump previsto: ${releaseType(process.env.PR_TITLE)}`);
}
