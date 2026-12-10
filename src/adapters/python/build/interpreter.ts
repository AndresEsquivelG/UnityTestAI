import * as fsp from "fs/promises";
import * as path from "path";
import type { PreconditionViolation, ProjectModel } from "../../../core/contracts";
import { isFile, isVirtualEnvironment } from "../discovery/layout";
import { importRootOf } from "../discovery/projectModel";
import { interpreterMissing, virtualEnvironmentBroken } from "./blockers";
import type { PythonRuntime } from "./runtime";

/**
 * Which Python the project uses, and what it has installed.
 *
 * **The project's virtual environment first.** That is where the libraries the
 * project needs are; with another Python, the test would fail to import them
 * even if pytest were there. An environment is recognized by its contents, as
 * in the rest of the adapter, not by its name. If the project has one and it
 * does not start, that is what is reported: using another Python would hide
 * the problem.
 *
 * **Otherwise, the machine's:** `python` from the PATH and, on Windows, the
 * `py` launcher. Each one is tried before it is used, because on Windows
 * `python` may be the Store shortcut, which is not a Python: it ends with code
 * 9009 and «Python was not found».
 *
 * The check also asks whether pytest and coverage are installed, to say what
 * is missing before launching anything.
 */

export interface PythonInterpreter {
  /** El ejecutable: una ruta absoluta (el del entorno) o un comando del PATH. */
  readonly command: string;
  /** Lo que va antes de los argumentos de cada corrida: `-3` con `py`. */
  readonly prefixArgs: readonly string[];
  /** Cómo escribirlo en una terminal abierta en la raíz, para los avisos. */
  readonly commandLine: string;
  readonly version: string;
  readonly pytest: boolean;
  readonly coverage: boolean;
}

/** Tope de cada prueba de un Python: arrancar e importar dos módulos. */
const PROBE_TIMEOUT_MS = 30 * 1000;

/** Marca de la línea con el resultado: lo que imprima otra cosa no se confunde con él. */
const PROBE_MARK = "UTIA-PROBE:";

const PROBE_SCRIPT = [
  "import importlib.util, json, sys",
  `print("${PROBE_MARK}" + json.dumps({`,
  '    "version": "%d.%d.%d" % sys.version_info[:3],',
  '    "pytest": importlib.util.find_spec("pytest") is not None,',
  '    "coverage": importlib.util.find_spec("coverage") is not None,',
  "}))",
].join("\n");

/** El código de salida del atajo de la Tienda de Windows cuando Python no está instalado. */
const STORE_ALIAS_EXIT = 9009;

/** Los nombres que se prueban primero, entre los entornos de la raíz. */
const PREFERRED_ENVIRONMENTS = [".venv", "venv", "env"];

interface Candidate {
  readonly command: string;
  readonly prefixArgs: readonly string[];
  readonly commandLine: string;
}

type ProbeOutcome =
  | { readonly kind: "found"; readonly interpreter: PythonInterpreter }
  | { readonly kind: "storeAlias" }
  | { readonly kind: "failed"; readonly detail: string };

export async function locateInterpreter(
  project: ProjectModel,
  runtime: PythonRuntime
): Promise<PythonInterpreter | { readonly blocker: PreconditionViolation }> {
  const environments = await virtualEnvironmentsOf(project.rootPath);
  if (environments.length > 0) {
    let firstFailure: { name: string; detail: string } | undefined;
    for (const environment of environments) {
      const outcome = await probe(environment.candidate, project, runtime);
      if (outcome.kind === "found") {
        return outcome.interpreter;
      }
      firstFailure ??= {
        name: environment.name,
        detail: outcome.kind === "failed" ? outcome.detail : "no arrancó",
      };
    }
    return { blocker: virtualEnvironmentBroken(firstFailure?.name ?? environments[0].name, firstFailure?.detail ?? "") };
  }

  let sawStoreAlias = false;
  for (const candidate of systemCandidates()) {
    const outcome = await probe(candidate, project, runtime);
    if (outcome.kind === "found") {
      return outcome.interpreter;
    }
    sawStoreAlias ||= outcome.kind === "storeAlias";
  }
  return { blocker: interpreterMissing(sawStoreAlias) };
}

/** Los argumentos completos de una corrida con este Python. */
export function argsFor(interpreter: PythonInterpreter, args: readonly string[]): string[] {
  return [...interpreter.prefixArgs, ...args];
}

/**
 * Los entornos virtuales que cuelgan de la raíz, con su ejecutable: los de
 * nombre conocido primero, y los demás por orden alfabético.
 */
async function virtualEnvironmentsOf(
  rootPath: string
): Promise<{ readonly name: string; readonly candidate: Candidate }[]> {
  let entries;
  try {
    entries = await fsp.readdir(rootPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  const found: { name: string; candidate: Candidate }[] = [];
  for (const name of names) {
    const directory = path.join(rootPath, name);
    if (!(await isVirtualEnvironment(directory))) {
      continue;
    }
    // `venv` deja el ejecutable en `Scripts\` en Windows y en `bin/` en los
    // demás; conda, en la raíz del entorno en Windows.
    const relativeExecutables =
      process.platform === "win32" ? [["Scripts", "python.exe"], ["python.exe"]] : [["bin", "python"]];
    for (const relative of relativeExecutables) {
      const executable = path.join(directory, ...relative);
      if (await isFile(executable)) {
        const commandLine = path.join(name, ...relative);
        found.push({
          name,
          candidate: { command: executable, prefixArgs: [], commandLine: /\s/.test(commandLine) ? `"${commandLine}"` : commandLine },
        });
        break;
      }
    }
  }
  return found;
}

function rank(name: string): number {
  const index = PREFERRED_ENVIRONMENTS.indexOf(name);
  return index === -1 ? PREFERRED_ENVIRONMENTS.length : index;
}

function systemCandidates(): Candidate[] {
  return process.platform === "win32"
    ? [
        { command: "python", prefixArgs: [], commandLine: "python" },
        { command: "py", prefixArgs: ["-3"], commandLine: "py -3" },
      ]
    : [
        { command: "python3", prefixArgs: [], commandLine: "python3" },
        { command: "python", prefixArgs: [], commandLine: "python" },
      ];
}

async function probe(candidate: Candidate, project: ProjectModel, runtime: PythonRuntime): Promise<ProbeOutcome> {
  const run = await runtime.run(candidate.command, [...candidate.prefixArgs, "-c", PROBE_SCRIPT], {
    cwd: project.rootPath,
    timeoutMs: PROBE_TIMEOUT_MS,
    importRoot: importRootOf(project),
  });
  if (run.exitCode === STORE_ALIAS_EXIT) {
    return { kind: "storeAlias" };
  }

  const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith(PROBE_MARK));
  if (run.exitCode === 0 && line) {
    try {
      const facts = JSON.parse(line.slice(PROBE_MARK.length)) as {
        version?: unknown;
        pytest?: unknown;
        coverage?: unknown;
      };
      return {
        kind: "found",
        interpreter: {
          command: candidate.command,
          prefixArgs: candidate.prefixArgs,
          commandLine: candidate.commandLine,
          version: typeof facts.version === "string" ? facts.version : "",
          pytest: facts.pytest === true,
          coverage: facts.coverage === true,
        },
      };
    } catch {
      // Una línea con la marca que no es JSON: no es el guion de la extensión.
    }
  }

  const detail = run.spawnError ?? (run.timedOut ? "no terminó a tiempo" : firstLine(run.output));
  return { kind: "failed", detail };
}

function firstLine(output: string): string {
  return output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "terminó sin decir nada";
}
