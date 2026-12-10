/**
 * The scaffold's ecosystem data.
 *
 * The scaffold comes with a made-up sample language, so that it works from the
 * start and passes the contract suite. When you copy it for a real ecosystem,
 * the first thing is to change this data (see ADDING-AN-ECOSYSTEM.md, step 2).
 *
 * The sample language is called “Sample”, its files end in `.smp` and a
 * project is recognized by the file `sample.project` at its root.
 */

// TODO-1: ecosystem data. Replace each value with your ecosystem's.

/** Stable identifier, lowercase and without spaces. E.g. "java", "python". */
export const ECOSYSTEM_ID = "template";

/** Name shown by the panel. E.g. "Unity / C#", "Java". */
export const DISPLAY_NAME = "Template (sample language)";

/** Adapter version. Start at 0.1.0. */
export const ADAPTER_VERSION = "0.1.0";

/**
 * VS Code language identifiers of the ecosystem's files. E.g. "csharp",
 * "java", "python", "typescript". The panel uses them to show the language's
 * name and highlight the test; they decide nothing.
 */
export const LANGUAGE_IDS: readonly string[] = ["plaintext"];

/** Source file extension, with the dot. E.g. ".java", ".py". */
export const SOURCE_EXTENSION = ".smp";

/**
 * Files at the root that give away a project of the ecosystem. One is enough.
 * E.g. "pom.xml" and "build.gradle" in Java; "pyproject.toml" in Python.
 */
export const ROOT_MARKERS: readonly string[] = ["sample.project"];

/**
 * How sure the adapter is when it finds a marker, between 0 and 1. If two
 * adapters claim the same project, the one with the higher confidence wins.
 */
export const CONFIDENCE = 0.9;

/** Source folder, relative to the root and with "/". E.g. "src/main/java". */
export const MAIN_ROOT = "src";

/** Test folder, relative to the root and with "/". E.g. "src/test/java", "tests". */
export const TEST_ROOT = "tests";

/**
 * Folders that never hold the project's sources: build output, downloaded
 * dependencies, virtual environments. Folders starting with a dot are already
 * skipped. E.g. "target" and "build" in Java; "venv" and "__pycache__" in Python.
 */
export const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set(["out", "node_modules"]);
