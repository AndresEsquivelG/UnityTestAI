import * as fsp from "fs/promises";
import * as path from "path";
import type {
  AdapterDescriptor,
  ApplicabilityResult,
  ArtifactRequest,
  ArtifactSpec,
  CapabilityMap,
  DependencyResolution,
  DetectionContext,
  EcosystemAdapter,
  PreconditionViolation,
  ProjectModel,
  PromptProfile,
  SourceFile,
  SourceRoot,
  SourceRootKind,
  SourceText,
  SymbolCandidate,
  SymbolLocation,
  UnitTarget,
} from "../../core/contracts";
import { baseArtifactName } from "../shared/artifactName";
import {
  ADAPTER_VERSION,
  CONFIDENCE,
  DISPLAY_NAME,
  ECOSYSTEM_ID,
  EXCLUDED_DIRECTORIES,
  LANGUAGE_IDS,
  MAIN_ROOT,
  ROOT_MARKERS,
  SOURCE_EXTENSION,
  TEST_ROOT,
} from "./ecosystem";
import { scanDeclarations } from "./language";
import { templatePromptProfile } from "./profile";

/**
 * Scaffold for a new adapter.
 *
 * It implements the interface's eleven required operations (see
 * ARCHITECTURE.md, section 4) for a sample language, and passes the contract
 * suite as it is. For a real ecosystem, copy the folder and change the places
 * marked `TODO-1` to `TODO-6`, in that order; the step-by-step procedure is in
 * ADDING-AN-ECOSYSTEM.md.
 *
 * What is not marked works the same for any language and can be left as it is.
 *
 * It declares no optional operation: without them, the extension generates the
 * test and writes it, and shows compilation, execution and coverage as “not
 * applicable”. Adding them comes after the minimal adapter.
 *
 * The extension does not register it: it does not appear in the panel.
 */
export class TemplateAdapter implements EcosystemAdapter {
  /** OP-01 — Built from the data in `ecosystem.ts`. */
  readonly descriptor: AdapterDescriptor = {
    id: ECOSYSTEM_ID,
    displayName: DISPLAY_NAME,
    version: ADAPTER_VERSION,
    languageIds: LANGUAGE_IDS,
  };

  /**
   * OP-03 — No optional operation. If you implement one later, set its key to
   * `true` (or `"compile"` / `"importCheck"` in `verification`): the registry
   * rejects the adapter if the declaration and the code do not match.
   */
  readonly capabilities: CapabilityMap = {
    verification: "none",
    runTests: false,
    coverage: false,
    analysisSchemaExtension: false,
    lifecycle: false,
    dependencyDetection: false,
    unitFacts: false,
    moduleLevelUnits: false,
  };

  /**
   * OP-02 — Claims the project if it finds a marker at the root. It does not
   * throw: a folder that does not exist is a project that is not its own.
   */
  async detectApplicability(context: DetectionContext): Promise<ApplicabilityResult> {
    const evidence: string[] = [];
    for (const marker of ROOT_MARKERS) {
      if (await isFile(path.join(context.rootPath, marker))) {
        evidence.push(marker);
      }
    }
    return evidence.length > 0
      ? { applicable: true, confidence: CONFIDENCE, evidence }
      : { applicable: false, confidence: 0, evidence: [] };
  }

  /**
   * OP-04 — Walks the project and keeps the source files, without the excluded
   * or hidden folders. Paths are relative and use "/".
   */
  async buildProjectModel(rootPath: string): Promise<ProjectModel> {
    const sourceRoots: SourceRoot[] = [
      { relativePath: MAIN_ROOT, kind: "main" },
      { relativePath: TEST_ROOT, kind: "test" },
    ];
    const sources = await collectSources(rootPath, "");
    sources.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
    return { rootPath, ecosystemId: ECOSYSTEM_ID, sourceRoots, sources };
  }

  /**
   * OP-05 — Looks for the method's declaration inside the class, in every
   * file. A call does not count: `scanDeclarations` takes care of that.
   */
  async locateSymbol(project: ProjectModel, target: UnitTarget): Promise<SymbolLocation> {
    const { className, methodName } = target;
    if (className === null) {
      return { found: false, reason: "Type the name of the class that holds the method." };
    }

    const candidates: SymbolCandidate[] = [];
    let classFound = false;
    for (const source of project.sources) {
      const content = await readOrNull(project.rootPath, source.relativePath);
      if (content === null) {
        continue;
      }
      const declarations = scanDeclarations(content);
      classFound ||= declarations.classes.includes(className);
      for (const method of declarations.methods) {
        if (method.className === className && method.name === methodName) {
          const { line, column, signature } = method;
          candidates.push({ filePath: source.relativePath, line, column, signature });
        }
      }
    }

    if (candidates.length > 0) {
      const [first, ...rest] = candidates;
      return { found: true, candidates: [first, ...rest] };
    }
    return {
      found: false,
      reason: classFound
        ? `The class "${className}" does not declare a method "${methodName}".`
        : `The class "${className}" was not found in the project.`,
    };
  }

  /** OP-06 — Reads the file the location pointed to. */
  async readSource(project: ProjectModel, location: SymbolCandidate): Promise<SourceText> {
    const content = await fsp.readFile(path.join(project.rootPath, ...location.filePath.split("/")), "utf8");
    return { filePath: location.filePath, content };
  }

  /**
   * OP-07 — Translates what the resolver agent asked for into a project file.
   * It tries, in order: the path as seen in the tree, the file name and the
   * name of the class it declares.
   */
  async resolveDependency(project: ProjectModel, reference: string): Promise<DependencyResolution> {
    // TODO-3: if a dependency is named differently in your language (with
    // dots, like `package.module.Class`, or with an alias), translate it here
    // into a file or class name before searching.
    const cleaned = reference.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "");
    const withExtension = cleaned.toLowerCase().endsWith(SOURCE_EXTENSION) ? cleaned : `${cleaned}${SOURCE_EXTENSION}`;
    const triedPaths = [withExtension];

    // 1. The path in the tree.
    const byPath = project.sources.find((s) => s.relativePath.toLowerCase() === withExtension.toLowerCase());
    if (byPath) {
      return readResolved(project, byPath.relativePath, reference);
    }

    // 2. The file name, if it is unique.
    const fileName = withExtension.slice(withExtension.lastIndexOf("/") + 1).toLowerCase();
    const byFileName = project.sources.filter((s) => s.name.toLowerCase() === fileName);
    if (byFileName.length === 1) {
      return readResolved(project, byFileName[0].relativePath, reference);
    }

    // 3. The file that declares a class with that name, if it is unique.
    const className = fileName.slice(0, -SOURCE_EXTENSION.length);
    const declaring: string[] = [];
    for (const source of project.sources) {
      const content = await readOrNull(project.rootPath, source.relativePath);
      if (content !== null && scanDeclarations(content).classes.some((c) => c.toLowerCase() === className)) {
        declaring.push(source.relativePath);
      }
    }
    if (declaring.length === 1) {
      return readResolved(project, declaring[0], reference);
    }

    return {
      resolved: false,
      reference,
      triedPaths: [...triedPaths, ...byFileName.map((s) => s.relativePath), ...declaring],
    };
  }

  /** OP-08 — See `profile.ts`. */
  getPromptProfile(): PromptProfile {
    return templatePromptProfile();
  }

  /**
   * OP-10 — Where and under which name the test is written. The name starts
   * with the base `UTIA_<model>_<class>_<method>` shared by all adapters.
   */
  specifyArtifact(request: ArtifactRequest): ArtifactSpec {
    // TODO-4: if your ecosystem's test tool only picks up files with a certain
    // name (pytest: `test_*.py`; Jest: `*.test.ts`), add it to the name here.
    // If the test has to go in a subfolder that depends on where the class is
    // (like the package in Java), compute it from
    // `request.targetLocation.filePath`.
    const testRoot = request.project.sourceRoots.find((root) => root.kind === "test")?.relativePath ?? TEST_ROOT;
    const owner = request.target.className ?? path.posix.basename(request.targetLocation.filePath, SOURCE_EXTENSION);
    const name = baseArtifactName(request.modelId, owner, request.target.methodName);
    return { directory: testRoot, fileName: name, extension: SOURCE_EXTENSION, unitName: name };
  }

  /**
   * OP-11 — Gets the model's code ready to be written: without the markdown
   * fence and with the test class named as the specification says. Applying
   * it twice must give the same result as applying it once.
   */
  normalizeGeneratedCode(code: string, spec: ArtifactSpec): string {
    // TODO-4 (continued): replace the word `class` with the one that declares a
    // class in your language. If your ecosystem does not need the test class to
    // have a fixed name (pytest, for example), removing the fence is enough.
    const withoutFences = code
      .trim()
      .replace(/^```[\w-]*[ \t]*\r?\n?/, "")
      .replace(/\r?\n?```\s*$/, "")
      .trim();
    return `${withoutFences.replace(/^(\s*)class\s+[A-Za-z_]\w*/m, `$1class ${spec.unitName}`)}\n`;
  }

  /**
   * OP-12 — What the project needs before the test is written. Each violation
   * says what is missing and how to resolve it.
   */
  async checkPreconditions(project: ProjectModel, spec: ArtifactSpec): Promise<readonly PreconditionViolation[]> {
    // TODO-5: add whatever your ecosystem needs for the test to compile or run
    // (a configuration file, a dependency). If the tool can create the missing
    // file, add `fix`.
    if (await isDirectory(path.join(project.rootPath, ...spec.directory.split("/")))) {
      return [];
    }
    return [
      {
        code: `${ECOSYSTEM_ID}.test-directory-missing`,
        message: `The test folder "${spec.directory}" does not exist in the project.`,
        remediation: `Create the folder "${spec.directory}" at the project root.`,
      },
    ];
  }
}

// ── Disk: the same for any ecosystem ─────────────────────────────────────────

async function collectSources(directory: string, relativePrefix: string): Promise<SourceFile[]> {
  let entries;
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const sources: SourceFile[] = [];
  for (const entry of entries) {
    const relativePath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) {
        sources.push(...(await collectSources(path.join(directory, entry.name), relativePath)));
      }
    } else if (entry.isFile() && entry.name.endsWith(SOURCE_EXTENSION)) {
      sources.push({ relativePath, name: entry.name, sourceRoot: sourceRootOf(relativePath) });
    }
  }
  return sources;
}

function sourceRootOf(relativePath: string): SourceRootKind | null {
  if (relativePath.startsWith(`${TEST_ROOT}/`)) {
    return "test";
  }
  return relativePath.startsWith(`${MAIN_ROOT}/`) ? "main" : null;
}

async function readOrNull(rootPath: string, relativePath: string): Promise<string | null> {
  try {
    return await fsp.readFile(path.join(rootPath, ...relativePath.split("/")), "utf8");
  } catch {
    return null;
  }
}

async function readResolved(project: ProjectModel, relativePath: string, reference: string): Promise<DependencyResolution> {
  const content = await readOrNull(project.rootPath, relativePath);
  return content === null
    ? { resolved: false, reference, triedPaths: [relativePath] }
    : { resolved: true, relativePath, content };
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await fsp.stat(target)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fsp.stat(target)).isDirectory();
  } catch {
    return false;
  }
}
