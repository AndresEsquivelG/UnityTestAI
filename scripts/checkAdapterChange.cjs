/**
 * Reviews what changed since a commit, to confirm that a new ecosystem was
 * added without touching the core.
 *
 * Usage:
 *
 *     npm run check:adapter -- <commit>
 *
 * `<commit>` is the commit the work started from: a hash, a branch or a tag.
 * Everything currently in the folder is compared against it, committed or not,
 * including new files git does not track yet.
 *
 * Each changed file falls into a group:
 *
 *   · new adapter     — a folder in src/adapters/ that did not exist. Expected.
 *   · contract sheet  — a new src/test/contract/<id>.contract.test.ts. Expected.
 *   · registration    — src/extension.ts, with only added lines that import or
 *                       register an adapter. Expected.
 *   · core            — src/core, src/pipeline, src/agents, src/prompts,
 *                       prompts/, src/llm, src/webview, src/utils,
 *                       src/collectInputs.ts, ui/, or the contract suite.
 *                       NOT expected: the command ends with an error.
 *   · to review       — an adapter that already existed, other tests, a line
 *                       of src/extension.ts that is not a registration. Not
 *                       core, but worth knowing why it changed.
 *   · other           — the rest (documents, package.json…). Listed.
 *
 * Ends with code 0 if the core was not touched, and 1 if it was or if the
 * commit does not exist.
 */
const { execFileSync } = require("child_process");

const CORE = [
  "src/core/",
  "src/pipeline/",
  "src/agents/",
  "src/prompts/",
  "prompts/",
  "src/llm/",
  "src/webview/",
  "src/utils/",
  "src/collectInputs.ts",
  "ui/",
];

/** The suite is the same for everyone: changing it changes what is measured. */
const CONTRACT_SUITE = "src/test/contract/adapterContract.ts";

const REGISTRY = "src/extension.ts";

/** Lines a registration may add to src/extension.ts. */
const REGISTRY_LINE = [
  /^import\s+\{\s*\w+\s*\}\s+from\s+"\.\/adapters\/[\w-]+\/[\w-]+";?$/,
  /^registry\.register\(new\s+\w+\(\)\);?$/,
];

function git(...args) {
  // git's warnings (line endings, for example) are not shown: they clutter the
  // output.
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function lines(text) {
  return text.split(/\r?\n/).filter((line) => line.length > 0);
}

function main() {
  const base = process.argv[2];
  if (!base) {
    console.error("Missing the starting commit. Usage: npm run check:adapter -- <commit>");
    return 1;
  }
  try {
    git("rev-parse", "--verify", "--quiet", `${base}^{commit}`);
  } catch {
    console.error(`The commit "${base}" does not exist.`);
    return 1;
  }

  const adaptersAtBase = new Set(
    lines(git("ls-tree", "-d", "--name-only", base, "src/adapters/")).map((dir) => dir.split("/")[2])
  );

  /** Path → what happened to it: added, modified, deleted or renamed. */
  const changed = new Map();
  for (const line of lines(git("diff", "--name-status", "-M", base))) {
    const [status, ...paths] = line.split("\t");
    // In a rename both paths change: the old one stops existing.
    for (const file of paths) {
      changed.set(file, status[0]);
    }
  }
  for (const file of lines(git("ls-files", "--others", "--exclude-standard"))) {
    changed.set(file, "A");
  }

  const groups = {
    "new adapter": [],
    "contract sheet": [],
    registration: [],
    core: [],
    "to review": [],
    other: [],
  };
  const notes = [];

  for (const [file, status] of [...changed].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const label = `${status} ${file}`;

    if (file === CONTRACT_SUITE || CORE.some((prefix) => file === prefix || file.startsWith(prefix))) {
      groups.core.push(label);
      continue;
    }

    const adapter = /^src\/adapters\/([^/]+)\//.exec(file);
    if (adapter) {
      groups[adaptersAtBase.has(adapter[1]) ? "to review" : "new adapter"].push(label);
      continue;
    }

    if (/^src\/test\/contract\/[\w-]+\.contract\.test\.ts$/.test(file)) {
      groups[status === "A" ? "contract sheet" : "to review"].push(label);
      continue;
    }

    if (file === REGISTRY) {
      const diff = lines(git("diff", "-U0", base, "--", REGISTRY)).filter(
        (line) => /^[+-]/.test(line) && !/^(\+\+\+|---)\s/.test(line)
      );
      const unexpected = diff.filter(
        (line) => line[0] === "-" || !REGISTRY_LINE.some((pattern) => pattern.test(line.slice(1).trim()))
      );
      if (unexpected.length === 0) {
        groups.registration.push(`${label} (${diff.length} added line(s), all registrations)`);
      } else {
        groups["to review"].push(label);
        notes.push(`${REGISTRY} has changes that are not a registration:`, ...unexpected.map((line) => `    ${line}`));
      }
      continue;
    }

    groups[file.startsWith("src/") ? "to review" : "other"].push(label);
  }

  console.log(`Changes since ${base} (A added, M modified, D deleted, R renamed):\n`);
  for (const [name, files] of Object.entries(groups)) {
    console.log(`${name} (${files.length})`);
    for (const file of files) {
      console.log(`    ${file}`);
    }
  }
  if (notes.length > 0) {
    console.log("");
    for (const note of notes) {
      console.log(note);
    }
  }

  console.log("");
  if (groups.core.length > 0) {
    console.log("RESULT: the core was modified. The ecosystem was not added with an adapter alone.");
    return 1;
  }
  if (groups["new adapter"].length === 0) {
    console.log("RESULT: the core was not touched, but there is no new folder in src/adapters/ either.");
    return 0;
  }
  console.log("RESULT: the ecosystem was added without modifying the core.");
  return 0;
}

process.exitCode = main();
