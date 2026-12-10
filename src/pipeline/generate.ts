import {
  supportsDependencyDetection,
  supportsSchemaExtension,
  supportsUnitFacts,
} from "../core/contracts";
import type {
  ArtifactSpec,
  CoverageTarget,
  EcosystemAdapter,
  ProjectModel,
  PromptProfile,
  SymbolCandidate,
  UnitTarget,
} from "../core/contracts";
import {
  dependencyLabel,
  ensureArtifactDirectory,
  renderProjectTree,
  resolveDependencies,
  UnmetPreconditions,
  writeArtifact,
  type ResolvedDependency,
} from "../core/project";
import { runMethodSlicer } from "../agents/methodSlicer";
import { runDependencyResolver } from "../agents/dependencyResolver";
import { runContextBuilder } from "../agents/contextBuilder";
import { runContextValidator, runTestValidator } from "../agents/validator";
import { runTestGenerator } from "../agents/testGenerator";
import { runCodeAnalyzer } from "../agents/codeAnalyzer";
import { formatCodeAnalysis } from "../agents/analysisText";
import { saveAgentOutput } from "../agents/agentOutputSaver";
import { unitLabel } from "../core/prompts";
import type { AgentStatus, Ask, PipelineEvent } from "./events";
import { absolutePath, locateUnit, samePath } from "./unit";

/** Archivo abierto con el que se invocó el comando. */
export interface EditorSelection {
  /** Texto del archivo tal como está en el editor, con cambios sin guardar. */
  readonly code: string;
  /** Ruta absoluta del archivo abierto. */
  readonly path: string;
}

export interface GenerationRequest {
  readonly adapter: EcosystemAdapter;
  /** Raíz desde la que el adaptador construye el modelo (OP-04). */
  readonly rootPath: string;
  /** `null` para una función sin clase, si el adaptador declara `moduleLevelUnits`. */
  readonly className: string | null;
  readonly methodName: string;
  /** Identificador del modelo de lenguaje, que puede entrar en el nombre del artefacto. */
  readonly modelId: string;
  /** Con recorte: el recortador y el constructor de contexto achican lo que ve el modelo. */
  readonly reduceContext: boolean;
  /**
   * Archivo abierto, si lo hay: su texto gana al del disco cuando es el de la
   * unidad, y desempata entre funciones sin clase con el mismo nombre.
   */
  readonly editor?: EditorSelection;
  /**
   * Genera aunque OP-12 encuentre incumplimientos: la persona ya vio el aviso y
   * pidió seguir. La carpeta de la prueba se crea si falta, para poder escribirla.
   */
  readonly ignorePreconditions?: boolean;
  readonly ask: Ask;
  readonly onEvent?: (event: PipelineEvent) => void;
}

/** Lo que deja una generación, y lo que necesitan las etapas que siguen. */
export interface GeneratedTest {
  readonly testCode: string;
  readonly assembledContext: string;
  readonly savedPath: string;
  /** Modelo de la corrida, para volver a verificar el artefacto (OP-13). */
  readonly project: ProjectModel;
  /** Especificación con la que se escribió, para volver a normalizar (OP-11). */
  readonly spec: ArtifactSpec;
  /** Perfil de la corrida, para que el corrector componga el mismo prompt. */
  readonly profile: PromptProfile;
  /** Archivo y unidad bajo prueba, sobre los que se mide la cobertura (OP-15). */
  readonly coverageTarget: CoverageTarget;
  /**
   * Solo si se generó pasando por alto OP-12: la declaración de la unidad, para
   * volver a comprobar las precondiciones cada vez que se verifique.
   */
  readonly ignoredPreconditionsAt?: SymbolCandidate;
}

/**
 * Genera la prueba de una unidad y la deja escrita y validada.
 *
 * Encadena OP-04 → OP-05 → OP-10 → OP-12 → OP-06 → OP-08 → agentes → OP-11 →
 * escritura. Un fallo que impide seguir se lanza; los fallos blandos de los
 * validadores y del analizador se avisan y la corrida sigue.
 */
export async function generateTest(request: GenerationRequest): Promise<GeneratedTest> {
  const { adapter, className, methodName, reduceContext, editor, ask } = request;
  const emit = request.onEvent ?? (() => undefined);
  const notifyAgent = (agent: string, status: AgentStatus, detail?: string) =>
    emit({ kind: "agent", agent, status, detail });

  // ── OP-04: modelo del proyecto ───────────────────────────────────────────
  // Se reconstruye en cada corrida a propósito: un archivo agregado desde que
  // se abrió el panel tiene que entrar en el árbol y en la localización.
  const project = await adapter.buildProjectModel(request.rootPath);
  const projectTree = renderProjectTree(project);

  // Los volcados van a la raíz del proyecto y no a la carpeta abierta, para
  // que no se partan en dos cuando se abre una subcarpeta. Los agentes siguen
  // llamando a este valor `workspaceRoot`; el nombre se corrige cuando se les
  // extraigan las plantillas.
  const outputRoot = project.rootPath;

  emit({ kind: "generationStarted", outputRoot });

  // ── OP-05: localización de la unidad bajo prueba ─────────────────────────
  const target: UnitTarget = { className, methodName };
  const choice = await locateUnit(adapter, project, target, editor?.path);
  if (!choice.found) {
    throw new Error(choice.reason);
  }
  const targetLocation = choice.location;

  // ── OP-10 y OP-12: destino y precondiciones ──────────────────────────────
  // Se comprueban antes de la primera llamada al modelo. Antes se comprobaba
  // al final, después de pagar el pipeline completo, para descubrir entonces
  // que no había dónde escribir el archivo.
  const spec = adapter.specifyArtifact({
    project,
    target,
    targetLocation,
    modelId: request.modelId,
  });
  if (!request.ignorePreconditions) {
    const violations = await adapter.checkPreconditions(project, spec, targetLocation);
    if (violations.length > 0) {
      throw new UnmetPreconditions(project.rootPath, violations);
    }
  }

  // ── OP-06: código de la unidad ───────────────────────────────────────────
  const targetCode = await readTargetCode(adapter, project, editor, targetLocation);

  // ── OP-18: ficha de la unidad, leída del código ──────────────────────────
  // Sale del archivo entero, antes de que ningún agente lo recorte. Se suma
  // al contexto después del validador de contexto (ver más abajo), así que
  // ningún modelo la recorta ni la reescribe.
  const unitFacts = describeUnitOrNothing(adapter, targetCode, target, targetLocation, project);
  if (supportsUnitFacts(adapter)) {
    // También vacía: así no queda a la vista la ficha de una corrida anterior.
    saveAgentOutput(outputRoot, "unit-facts", unitFacts);
  }

  // ── OP-08: perfil con el que se componen las plantillas neutras ──────────
  // Se pide una sola vez por corrida: depende del proyecto descubierto y de la
  // unidad, y ninguno de los dos cambia a mitad del pipeline.
  const profile = adapter.getPromptProfile(project, target);

  // ── OP-09: extensión del esquema de análisis, si el adaptador la ofrece ──
  // Se pregunta por la capacidad declarada, nunca por el identificador del
  // ecosistema. Un adaptador que no la declare recorre el mismo camino con la
  // extensión ausente, sin ninguna condición más.
  const analysisSchema = supportsSchemaExtension(adapter)
    ? adapter.extendAnalysisSchema(target)
    : undefined;

  // ── Step 0: Method Slicer ──────────────────────────────────────────────
  // If the slicer fails (a model may return broken JSON, for example), the run
  // goes on with the whole file, as in full-context mode: slicing saves
  // tokens, but it is not needed to generate, and stopping the generation for
  // it would throw everything else away. It is a soft failure, like the
  // context validator's: it stays visible and the run goes on.
  //
  // Without a class, the answer is also checked: a slice without the function
  // would leave the agents without the code under test, and the facts only
  // carry its signature. With a class it is not checked, so that its run stays
  // the same.
  let codeSlice = targetCode;
  let sliced = false;
  const slicerAgent = "Method Slicer";
  if (reduceContext) {
    notifyAgent(slicerAgent, "running");
    const slicerResult = await runMethodSlicer(
      {
        profile,
        code: targetCode,
        className,
        methodName,
        workspaceRoot: outputRoot,
      },
      ask,
    );
    saveAgentOutput(outputRoot, "method-slicer", slicerResult);

    if (slicerResult.status === "ERROR") {
      notifyAgent(
        slicerAgent,
        "error",
        `${slicerResult.message}. Se sigue con el archivo entero, sin recortar.`,
      );
    } else if (className === null && !slicerResult.codeSlice.join("\n").includes(methodName)) {
      notifyAgent(
        slicerAgent,
        "error",
        `El recorte no trae la función ${methodName}. Se sigue con el archivo entero, sin recortar.`,
      );
    } else {
      notifyAgent(slicerAgent, "done");
      codeSlice = slicerResult.codeSlice.join("\n");
      sliced = true;
    }
  }

  // ── Step 1: Dependency Resolver ──────────────────────────────────────────
  const depAgent = "Dependency Resolver";
  notifyAgent(depAgent, "running");
  const depResult = await runDependencyResolver(
    {
      profile,
      codeSlice,
      projectTree,
      className,
      methodName,
      workspaceRoot: outputRoot,
    },
    ask,
  );
  saveAgentOutput(outputRoot, "dependency-resolver", depResult);

  if (depResult.status === "ERROR") {
    notifyAgent(depAgent, "error", depResult.message);
    throw new Error(`Dependency Resolver failed: ${depResult.message}`);
  }
  notifyAgent(depAgent, "done");

  // ── OP-17 y OP-07: dependencias pedidas y detectadas ─────────────────────
  // El agente decide qué pedir y a veces omite un tipo del proyecto que el
  // código usa. Si el adaptador sabe detectarlos, se suman a lo pedido; si
  // no, queda solo lo que pidió el agente, sin ninguna condición más.
  const depReferences: string[] =
    depResult.status === "MISSING_DEPENDENCIES" ? depResult.files : [];

  let detectedReferences: readonly string[] = [];
  let detectionError: string | undefined;
  if (supportsDependencyDetection(adapter)) {
    try {
      // Sin recorte, `codeSlice` es el archivo entero: el foco limita la
      // detección al método, como se le pide al agente. Lo mismo si el
      // recortador falló.
      detectedReferences = await adapter.detectDependencies(
        project,
        codeSlice,
        sliced ? undefined : target,
      );
    } catch (err: any) {
      // Complementa al agente: si falla, se sigue con lo que él pidió.
      detectionError = err.message;
    }
  }

  const dependencies = await resolveDependencies(
    adapter,
    project,
    depReferences,
    detectedReferences,
  );
  saveAgentOutput(outputRoot, "dependencies", {
    requested: depReferences,
    detected: detectedReferences,
    ...(detectionError === undefined ? {} : { detectionError }),
    files: dependencies.files.map(({ content, ...file }) => file),
  });

  if (dependencies.files.length > 0) {
    emit({
      kind: "dependencyFiles",
      files: dependencies.files.map((f) => ({
        path: dependencyLabel(f),
        found: f.found,
        detected: f.detected,
      })),
    });
  }

  // Solo las que se encontraron: con una referencia que no existe, el
  // constructor de contexto gastaría una llamada sin nada que recortar.
  const dependencyFiles = dependencies.files
    .filter((f) => f.found)
    .map(dependencyLabel);

  // ── Step 2: Context Builder ───────────────────────────────────────────────
  let preValidationContext: string;
  if (reduceContext) {
    const ctxAgent = "Context Builder";
    notifyAgent(ctxAgent, "running");
    const ctxResult = await runContextBuilder(
      {
        profile,
        codeSlice,
        dependencyFiles,
        resolvedDependencyCode: dependencies.code,
        className,
        methodName,
        workspaceRoot: outputRoot,
      },
      ask,
    );
    saveAgentOutput(outputRoot, "context-builder", ctxResult);

    if (ctxResult.status === "ERROR") {
      notifyAgent(ctxAgent, "error", ctxResult.message);
      throw new Error(`Context Builder failed: ${ctxResult.message}`);
    }
    notifyAgent(ctxAgent, "done");

    if (ctxResult.dependencySlices.length > 0) {
      emit({
        kind: "contextSlices",
        slices: ctxResult.dependencySlices.map((s) => ({
          filePath: s.filePath,
        })),
      });
    }

    preValidationContext = ctxResult.assembledContext;
  } else {
    preValidationContext = buildFullContext(
      className,
      methodName,
      targetCode,
      dependencies.files,
    );
  }

  // ── Step 2.5: Context Validator ───────────────────────────────────────────
  const ctxValAgent = "Context Validator";
  notifyAgent(ctxValAgent, "running");
  const ctxValResult = await runContextValidator(
    {
      profile,
      assembledContext: preValidationContext,
      className,
      methodName,
      workspaceRoot: outputRoot,
      fullContext: !reduceContext,
    },
    ask,
  );
  saveAgentOutput(outputRoot, "validator-context", ctxValResult);

  if (ctxValResult.status === "ERROR") {
    notifyAgent(ctxValAgent, "error", ctxValResult.message);
    throw new Error(`Context Validator failed: ${ctxValResult.message}`);
  }
  if (ctxValResult.status === "UNFIXED") {
    // Falla blanda: se sigue con el contexto tal cual. Cortar aquí tiraría
    // las llamadas ya pagadas por algo que el validador no puede arreglar,
    // y los problemas quedan a la vista.
    notifyAgent(ctxValAgent, "error", unfixedIssues(ctxValResult.issues));
  } else {
    notifyAgent(
      ctxValAgent,
      "done",
      ctxValResult.status === "FIXED"
        ? `Corregidos ${ctxValResult.issues.length} problema(s)`
        : undefined,
    );
  }

  const assembledContext = withUnitFacts(ctxValResult.output, unitFacts.facts);

  // ── Step 2.7: Code Analyzer ───────────────────────────────────────────────
  const codeAnalyzerAgent = "Code Analyzer";
  notifyAgent(codeAnalyzerAgent, "running");
  const codeAnalyzerResult = await runCodeAnalyzer(
    {
      profile,
      schemaFields: analysisSchema?.fields,
      assembledContext,
      className,
      methodName,
      workspaceRoot: outputRoot,
    },
    ask,
  );
  saveAgentOutput(outputRoot, "code-analyzer", codeAnalyzerResult);

  // Soft failure: log and continue without the pre-computed analysis
  const codeAnalysis =
    codeAnalyzerResult.status === "READY"
      ? formatCodeAnalysis(codeAnalyzerResult, analysisSchema?.format)
      : undefined;

  notifyAgent(
    codeAnalyzerAgent,
    codeAnalyzerResult.status === "READY" ? "done" : "error",
    codeAnalyzerResult.status === "ERROR"
      ? codeAnalyzerResult.message
      : undefined,
  );

  // ── Step 3: Test Generator ────────────────────────────────────────────────
  const testAgent = "Test Generator";
  notifyAgent(testAgent, "running");
  const testResult = await runTestGenerator(
    {
      profile,
      assembledContext,
      codeAnalysis,
      className,
      methodName,
      workspaceRoot: outputRoot,
    },
    ask,
  );
  saveAgentOutput(outputRoot, "test-generator", testResult);

  if (testResult.status === "ERROR") {
    notifyAgent(testAgent, "error", testResult.message);
    throw new Error(`Test Generator failed: ${testResult.message}`);
  }
  notifyAgent(testAgent, "done");

  // ── OP-11: normalización y escritura del artefacto ───────────────────────
  let finalTestCode = adapter.normalizeGeneratedCode(
    testResult.testCode,
    spec,
  );
  // Recién aquí: si un agente falla antes, no queda una carpeta creada para nada.
  if (request.ignorePreconditions) {
    await ensureArtifactDirectory(project, spec);
  }
  const savedPath = await writeArtifact(project, spec, finalTestCode);

  // ── Step 3.5: Test Validator ──────────────────────────────────────────────
  const testValAgent = "Test Validator";
  notifyAgent(testValAgent, "running");
  const testValResult = await runTestValidator(
    {
      profile,
      testCode: finalTestCode,
      assembledContext,
      className,
      methodName,
      workspaceRoot: outputRoot,
    },
    ask,
  );
  saveAgentOutput(outputRoot, "validator-test", testValResult);

  if (testValResult.status === "ERROR") {
    // Soft failure: surface the error but keep the original generated code
    notifyAgent(testValAgent, "error", testValResult.message);
  } else if (testValResult.status === "UNFIXED") {
    notifyAgent(testValAgent, "error", unfixedIssues(testValResult.issues));
  } else if (testValResult.status === "FIXED") {
    finalTestCode = adapter.normalizeGeneratedCode(
      testValResult.output,
      spec,
    );
    await writeArtifact(project, spec, finalTestCode);
    notifyAgent(
      testValAgent,
      "done",
      `Corregidos ${testValResult.issues.length} problema(s)`,
    );
  } else {
    notifyAgent(testValAgent, "done");
  }

  return {
    testCode: finalTestCode,
    assembledContext,
    savedPath,
    project,
    spec,
    profile,
    coverageTarget: { filePath: targetLocation.filePath, unit: target },
    ...(request.ignorePreconditions ? { ignoredPreconditionsAt: targetLocation } : {}),
  };
}

/**
 * La ficha de la unidad, si el adaptador la ofrece. Complementa al contexto:
 * si falla, se sigue sin ella y el error queda en el volcado.
 */
export function describeUnitOrNothing(
  adapter: EcosystemAdapter,
  code: string,
  target: UnitTarget,
  location: SymbolCandidate,
  project: ProjectModel,
): { readonly facts: string; readonly error?: string } {
  if (!supportsUnitFacts(adapter)) {
    return { facts: "" };
  }
  try {
    return { facts: adapter.describeUnit(code, target, location, project).trim() };
  } catch (err: any) {
    return { facts: "", error: err?.message ?? String(err) };
  }
}

/** El contexto con la ficha al final, después de todo lo que armaron los agentes. */
export function withUnitFacts(context: string, facts: string): string {
  return facts.length === 0 ? context : `${context}\n\n${facts}`;
}

/** Detalle de un validador que encontró problemas y no trajo corrección. */
function unfixedIssues(issues: readonly string[]): string {
  return `${issues.length} problema(s) sin corregir: ${issues.join(" | ")}`;
}

export function buildFullContext(
  className: string | null,
  methodName: string,
  targetCode: string,
  dependencyFiles: readonly ResolvedDependency[],
): string {
  const header = `// ── TARGET: ${unitLabel(className, methodName)} ──────────────────────────────────────`;
  const parts = [header, targetCode];

  for (const dep of dependencyFiles) {
    if (!dep.found || !dep.content) {
      continue;
    }
    parts.push(
      `// ── DEPENDENCY: ${dependencyLabel(dep)} ──────────────────────────────────────`,
      dep.content,
    );
  }

  return parts.join("\n\n");
}

/**
 * Código de la unidad bajo prueba.
 *
 * Sale de OP-06 y no del editor, porque la declaración que localizó OP-05 no
 * siempre está en el archivo abierto: antes, pedir una clase declarada en otro
 * archivo fallaba de entrada. Cuando sí coincide con el archivo abierto se usa
 * el texto del editor, que incluye los cambios todavía sin guardar.
 */
async function readTargetCode(
  adapter: EcosystemAdapter,
  project: ProjectModel,
  editor: EditorSelection | undefined,
  location: SymbolCandidate,
): Promise<string> {
  const declaredIn = absolutePath(project, location.filePath);
  if (editor && samePath(declaredIn, editor.path)) {
    return editor.code;
  }
  const source = await adapter.readSource(project, location);
  return source.content;
}
