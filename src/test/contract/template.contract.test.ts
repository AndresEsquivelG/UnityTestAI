import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as fsp from "fs/promises";
import * as os from "os";
import * as path from "path";
import { TemplateAdapter } from "../../adapters/template/templateAdapter";
import { describeAdapterContract, type ContractProject } from "./adapterContract";

/**
 * The scaffold adapter's sheet for the contract suite.
 *
 * The suite (`adapterContract.ts`) is the same for every adapter and is not
 * touched. Each adapter provides only this: how to create it, a sample project
 * and some facts about that project. **The adapter is done when it passes the
 * suite without changing it.**
 *
 * When you copy the scaffold, copy this file too with your ecosystem's name
 * (`<id>.contract.test.ts`) and change what is marked TODO-7.
 */

// TODO-7: a small sample project, written in your language.
//
// It must have: the root marker, a class with a method (the known unit),
// another class the first one depends on, and the test folder. It pays to add
// a misleading case for each rule in `language.ts`: a comment or a string that
// look like a declaration, and another class that calls the method without
// declaring it.

const FILES: Readonly<Record<string, string>> = {
  "sample.project": "name = demo\n",

  "src/math/calculator.smp": `import Logger

// This comment says function add(x) { and must not count.
class Calculator {
  function add(a, b) {
    Logger.write("function fake() {")
    return a + b
  }

  function divide(a, b) {
    if b == 0 {
      return nothing
    }
    return a / b
  }
}
`,

  "src/logger.smp": `class Logger {
  function write(text) {
    return text
  }
}
`,

  // Calls add without declaring it: it must not confuse OP-05.
  "src/main.smp": `import Calculator

class Main {
  function start() {
    add(1, 2)
  }
}
`,

  // An excluded folder: OP-04 must not list this file.
  "out/copy.smp": "class Copy {}\n",

  "tests/.gitkeep": "",
};

/** The test folder, which is deleted to break the precondition. */
const TEST_DIRECTORY = "tests";

// TODO-7 (continued): a class and a method the sample project declares, and
// where its declaration is (file and line, counting from 1).
const KNOWN_UNIT = { className: "Calculator", methodName: "add" };
const KNOWN_DECLARATION = { filePath: "src/math/calculator.smp", line: 5 };

async function createProject(): Promise<ContractProject> {
  const rootPath = await fsp.mkdtemp(path.join(os.tmpdir(), "template-"));
  for (const [relativePath, content] of Object.entries(FILES)) {
    const target = path.join(rootPath, ...relativePath.split("/"));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
  }
  return {
    rootPath,
    breakPreconditions: () => fsp.rm(path.join(rootPath, TEST_DIRECTORY), { recursive: true, force: true }),
    dispose: () => fsp.rm(rootPath, { recursive: true, force: true }),
  };
}

/**
 * A test of the adapter's own, on top of the suite. The suite checks that the
 * unit is found, but not how many times: if a comment or a call were taken
 * for a declaration, it would still pass. This one requires a single
 * declaration, in its place.
 */
describe("template · language reading", () => {
  it("finds a single declaration of the known unit, on its line", async () => {
    const project = await createProject();
    try {
      const adapter = new TemplateAdapter();
      const model = await adapter.buildProjectModel(project.rootPath);
      const location = await adapter.locateSymbol(model, KNOWN_UNIT);

      assert.ok(location.found, "not found");
      assert.deepEqual(
        location.candidates.map(({ filePath, line }) => ({ filePath, line })),
        [KNOWN_DECLARATION],
      );
    } finally {
      await project.dispose();
    }
  });
});

describeAdapterContract({
  // TODO-7 (continued): your ecosystem's name and your adapter.
  name: "template",
  createAdapter: () => new TemplateAdapter(),
  createProject,
  knownUnit: KNOWN_UNIT,

  // TODO-7 (continued): a dependency, named the way the resolver agent would
  // ask for it (in Java it would be the class name; in Python, the module).
  knownDependency: "Logger",

  // TODO-7 (continued): a test as the model would return it, with the markdown
  // fence and any class name.
  generatedCode: [
    "```smp",
    "import SampleTest",
    "import Calculator",
    "",
    "class AnyName {",
    "  function test_add() {",
    "    assert Calculator.add(1, 2) == 3",
    "  }",
    "}",
    "```",
  ].join("\n"),
});
