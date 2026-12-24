// The release workflow's checks. Before anything is built, the pushed tag must
// name the root manifest's version, and CI must have passed on main for the
// commit; after the publish, the registry must serve that version with its
// shrinkwrap, its provenance attestation and the dist-tag it went out under.
// npm can take minutes to make a version live, so the registry check asks
// again for a quarter of an hour before it fails. A release finished by hand
// first proves that its tarball is the one npm serves.
//
// Usage: node scripts/release-check.mjs tag <tag>
//        node scripts/release-check.mjs ci <commit>
//        node scripts/release-check.mjs registry <version> <dist-tag>
//        node scripts/release-check.mjs tarball <version> <file>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE = 'kubic';
const ATTEMPTS = 60;
const PAUSE_MS = 15_000;
// A merge's CI run appears within seconds, and ends within half an hour even
// when a macOS runner is slow to come.
const CI_APPEARS_ATTEMPTS = 8;
const CI_ATTEMPTS = 120;

/** What is wrong with releasing `tag` from a manifest at `version`. */
export function tagProblems(tag, version) {
  return tag === `v${version}`
    ? []
    : [
        `tag '${tag}' does not name the manifest version ${version} (v${version})`,
      ];
}

/**
 * What is wrong with `meta` (the `npm view <name>@<version> --json` object,
 * or undefined when the registry has none) as the published `version`.
 */
export function registryProblems(meta, version, distTag) {
  const spec = `${PACKAGE}@${version}`;
  if (meta?.version !== version) return [`${spec} is not on the registry`];
  const problems = [];
  if (meta._hasShrinkwrap !== true) {
    problems.push(`${spec} has no npm-shrinkwrap.json`);
  }
  const predicate = meta.dist?.attestations?.provenance?.predicateType;
  if (
    typeof predicate !== 'string' ||
    !predicate.startsWith('https://slsa.dev/provenance/')
  ) {
    problems.push(`${spec} carries no provenance attestation`);
  }
  const tagged = meta['dist-tags']?.[distTag];
  if (tagged !== version) {
    problems.push(
      `dist-tag '${distTag}' is ${tagged ?? 'unset'}, not ${version}`,
    );
  }
  return problems;
}

/**
 * What is wrong with `tarball` (its bytes) as the published `version`: npm
 * must serve exactly these.
 */
export function tarballProblems(meta, version, tarball) {
  const spec = `${PACKAGE}@${version}`;
  if (meta?.version !== version) return [`${spec} is not on the registry`];
  const sha512 = createHash('sha512').update(tarball).digest('base64');
  return meta.dist?.integrity === `sha512-${sha512}`
    ? []
    : [`the tarball is not the one the registry serves as ${spec}`];
}

/**
 * What CI's newest push run on main says about `commit`: 'passed', 'running',
 * 'missing', or the way it failed. `runs` is what `gh run list` printed; a run
 * of another commit, branch or event never counts.
 */
export function ciState(runs, commit) {
  const run = runs.find(
    (one) =>
      one.headSha === commit &&
      one.headBranch === 'main' &&
      one.event === 'push',
  );
  if (run === undefined) return 'missing';
  if (run.status !== 'completed') return 'running';
  return run.conclusion === 'success' ? 'passed' : run.conclusion;
}

function ciRuns(commit) {
  const out = execFileSync(
    'gh',
    [
      'run',
      'list',
      ...['--repo', process.env.GITHUB_REPOSITORY ?? 'konic-labs/kubic'],
      ...['--workflow', 'ci.yml', '--branch', 'main', '--event', 'push'],
      ...['--commit', commit],
      ...['--json', 'headSha,headBranch,event,status,conclusion'],
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return JSON.parse(out);
}

async function checkCi(commit) {
  for (let attempt = 1; attempt <= CI_ATTEMPTS; attempt += 1) {
    const state = ciState(ciRuns(commit), commit);
    if (state === 'passed') return [];
    if (state === 'missing' && attempt >= CI_APPEARS_ATTEMPTS) {
      return [`CI never ran on main for ${commit}`];
    }
    if (state !== 'running' && state !== 'missing') {
      return [
        `CI on main ended as ${state} for ${commit}: rerun it there, then this job`,
      ];
    }
    await sleep(PAUSE_MS);
  }
  return [`CI on main is still running for ${commit}`];
}

function view(version) {
  try {
    const out = execFileSync(
      'npm',
      ['view', `${PACKAGE}@${version}`, '--json'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    return out.trim() === '' ? undefined : JSON.parse(out);
  } catch {
    return undefined;
  }
}

async function checkRegistry(version, distTag) {
  let problems = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    problems = registryProblems(view(version), version, distTag);
    if (problems.length === 0) return problems;
    if (attempt < ATTEMPTS) await sleep(PAUSE_MS);
  }
  return problems;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  let problems;
  if (command === 'tag' && rest.length === 1) {
    const { version } = JSON.parse(
      readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'),
    );
    problems = tagProblems(rest[0], version);
  } else if (command === 'ci' && rest.length === 1) {
    problems = await checkCi(rest[0]);
  } else if (command === 'registry' && rest.length === 2) {
    problems = await checkRegistry(rest[0], rest[1]);
  } else if (command === 'tarball' && rest.length === 2) {
    problems = tarballProblems(view(rest[0]), rest[0], readFileSync(rest[1]));
  } else {
    console.error(
      'usage: release-check.mjs tag <tag> | ci <commit> | registry <version> <dist-tag> | tarball <version> <file>',
    );
    process.exit(2);
  }
  for (const problem of problems) console.error(`release-check: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`release-check: ${command} ok`);
}
