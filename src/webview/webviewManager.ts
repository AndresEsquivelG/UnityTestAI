import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { classNameOf, collectClassAndMethod } from "../collectInputs";
import { ChatSession, type ChatMessage } from "../llm/sessionManager";
import {
  generateWithChatGPT,
  generateWithOllama,
  generateWithClaude,
  type AskOptions,
  type LLMResult,
} from "../llm";
import { artifactModelId, CLAUDE_MODELS, OPENAI_MODELS, type ModelChoice } from "../llm/models";
import { DEFAULT_OLLAMA_MODEL, listOllamaModels } from "../llm/ollamaModels";
import {
  chooseEcosystem,
  type ActiveEcosystem,
  type EcosystemCandidate,
  type EcosystemOption,
} from "../core/adapters";
import type { PreconditionFix } from "../core/contracts";
import { applyPreconditionFix, readArtifact, UnmetPreconditions } from "../core/project";
import {
  presentPreconditionFixed,
  presentUnmetPreconditions,
  type VerificationOutcome,
} from "../core/verification";
import {
  archiveRun,
  checkExistingTest,
  checkGeneratedTest,
  findExistingTest,
  generateTest,
  locateExistingTest,
  locateUnit,
  runAndMeasure,
  type CheckStage,
  type EditorSelection,
  type GeneratedTest,
  type Measure,
  type PipelineEvent,
} from "../pipeline";
import { runChatFixer } from "../agents/chatFixer";
import { saveAgentOutput } from "../agents/agentOutputSaver";

/** Dónde se recuerda, por proyecto, el ecosistema que la persona fijó. */
export const CHOSEN_ECOSYSTEM_KEY = "unityTestIA.chosenEcosystem";

/**
 * El archivo abierto, con el lenguaje que le asigna el editor. Es el del código
 * que el panel muestra, que no tiene por qué ser el del adaptador activo: se
 * puede abrir el panel sobre cualquier archivo del proyecto.
 */
export interface PanelSource extends EditorSelection {
  readonly languageId: string;
}

// ── Per-panel state ────────────────────────────────────────────────────────────

const sessionsByPanel = new WeakMap<vscode.WebviewPanel, ChatSession>();

const generationMetaByPanel = new WeakMap<
  vscode.WebviewPanel,
  {
    className: string | null;
    methodName: string;
    model: string;
    subModel: string | null;
  }
>();

/** Lo que dejó la última generación de cada panel, para verificar y corregir. */
const testContextByPanel = new WeakMap<vscode.WebviewPanel, GeneratedTest>();

/**
 * Plantilla del informe de cobertura. Empaquetado, este módulo queda en
 * `dist/`, y la plantilla en `ui/coverage/`, como las plantillas de prompt
 * en `prompts/`.
 */
const COVERAGE_TEMPLATE = path.join(__dirname, "..", "ui", "coverage", "report.html");

/** Informe HTML de la última medición de cada panel, si se pudo escribir. */
const coverageReportByPanel = new WeakMap<
  vscode.WebviewPanel,
  { path: string; title: string }
>();

/** Pestaña con el informe de cobertura de cada panel, mientras esté abierta. */
const coverageTabByPanel = new WeakMap<vscode.WebviewPanel, vscode.WebviewPanel>();

/**
 * Paneles con una verificación en curso, con su corrección automática. Mientras
 * tanto no se acepta otra cosa que escriba la prueba: el corrector del chat o
 * una generación nueva pisarían el archivo a mitad del ciclo.
 */
const verifyingPanels = new WeakSet<vscode.WebviewPanel>();

/**
 * Estado de la última verificación de cada panel. Reintentar solo la
 * ejecución tiene que saber si la prueba compiló, sin volver a compilarla.
 */
const verificationStatusByPanel = new WeakMap<
  vscode.WebviewPanel,
  VerificationOutcome["status"]
>();

/**
 * El arreglo que ofrece el último aviso de precondiciones de cada panel. Queda
 * de este lado: el botón solo pide aplicarlo, así que el panel no decide qué
 * archivo se escribe ni con qué contenido.
 */
const pendingFixByPanel = new WeakMap<
  vscode.WebviewPanel,
  { rootPath: string; fix: PreconditionFix }
>();

/**
 * Repite la última generación con lo mismo que se pidió. Hace falta porque pudo
 * pedirse desde una configuración JSON, y entonces el formulario está vacío.
 */
const repeatGenerationByPanel = new WeakMap<
  vscode.WebviewPanel,
  (ignorePreconditions: boolean) => Promise<void>
>();

const tokenTotalsByPanel = new WeakMap<
  vscode.WebviewPanel,
  { inputTokens: number; outputTokens: number }
>();

function addTokenUsage(
  panel: vscode.WebviewPanel,
  usage: { inputTokens: number; outputTokens: number },
) {
  const totals = tokenTotalsByPanel.get(panel) ?? {
    inputTokens: 0,
    outputTokens: 0,
  };
  totals.inputTokens += usage.inputTokens;
  totals.outputTokens += usage.outputTokens;
  tokenTotalsByPanel.set(panel, totals);
}

/** Copia de los totales: `addTokenUsage` modifica el objeto guardado. */
function tokenTotals(panel: vscode.WebviewPanel) {
  const totals = tokenTotalsByPanel.get(panel);
  return {
    inputTokens: totals?.inputTokens ?? 0,
    outputTokens: totals?.outputTokens ?? 0,
  };
}

// ── Model handlers ─────────────────────────────────────────────────────────────

type ModelProvider = (
  messages: ChatMessage[],
  subModel?: string,
  options?: AskOptions,
) => Promise<LLMResult>;

/** El modelo de cada proveedor cuando no se eligió ninguno, como en la configuración JSON. */
const defaultModels: Record<string, string> = {
  chatgpt: OPENAI_MODELS[0].id,
  llamaLocal: DEFAULT_OLLAMA_MODEL,
  claude: CLAUDE_MODELS[0].id,
};

const modelProviders: Record<string, ModelProvider> = {
  chatgpt: (messages, subModel) =>
    generateWithChatGPT(messages, subModel || defaultModels.chatgpt),
  // Solo Ollama usa las opciones: Claude y ChatGPT ya devuelven JSON válido.
  llamaLocal: (messages, subModel, options) =>
    generateWithOllama(messages, subModel || defaultModels.llamaLocal, options),
  claude: (messages, subModel) =>
    generateWithClaude(messages, subModel || defaultModels.claude),
};

/**
 * El modelo con el que se genera: el elegido, o el del proveedor si no se
 * eligió ninguno. Se resuelve una vez porque también entra en el nombre de la
 * prueba, y tiene que ser el mismo que el que la escribió.
 */
function chosenModel(provider: string, subModel: string | null | undefined): string {
  return subModel || defaultModels[provider] || "";
}

/** Un proveedor del menú del panel, con los modelos que se pueden elegir. */
interface MenuProvider {
  readonly id: string;
  readonly name: string;
  readonly models: readonly ModelChoice[];
  /** Por qué no hay modelos para elegir. */
  readonly notice?: string;
}

/**
 * El menú de modelos. Los de la nube aparecen si está su clave; los de Ollama
 * se le preguntan a Ollama cada vez que se abre el panel.
 */
async function buildModelMenu(): Promise<MenuProvider[]> {
  const menu: MenuProvider[] = [];
  if (process.env.OPENAI_API_KEY) {
    menu.push({ id: "chatgpt", name: "ChatGPT", models: OPENAI_MODELS });
  }
  if (process.env.ANTHROPIC_API_KEY) {
    menu.push({ id: "claude", name: "Claude", models: CLAUDE_MODELS });
  }

  const ollama = await listOllamaModels();
  menu.push(
    ollama.ok
      ? {
          id: "llamaLocal",
          name: "Ollama",
          models: ollama.models.map((name) => ({ id: name, label: name })),
        }
      : { id: "llamaLocal", name: "Ollama", models: [], notice: ollama.reason },
  );
  return menu;
}

/**
 * Llamada sin historial. Los prompts de los agentes son autocontenidos: el
 * historial solo multiplicaba los tokens de entrada y, con ventanas chicas,
 * hacía que el servidor recortara el prompt del agente actual.
 */
async function askOnce(
  provider: ModelProvider,
  prompt: string,
  panel: vscode.WebviewPanel,
  subModel?: string,
  options?: AskOptions,
): Promise<string> {
  const { text, usage } = await provider(
    [{ role: "user", content: prompt }],
    subModel,
    options,
  );
  addTokenUsage(panel, usage);
  return text;
}

/** Llamada dentro de la conversación del panel, que sí necesita historial. */
async function askInChat(
  provider: ModelProvider,
  message: string,
  panel: vscode.WebviewPanel,
  subModel?: string,
): Promise<string> {
  let session = sessionsByPanel.get(panel);
  if (!session) {
    session = new ChatSession();
    sessionsByPanel.set(panel, session);
  }
  session.addUserMessage(message);
  const { text, usage } = await provider(session.getMessages(), subModel);
  session.addAssistantMessage(text);
  addTokenUsage(panel, usage);
  return text;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Verifica la prueba del panel, la corrige si hace falta, la ejecuta y mide su
 * cobertura (ver `checkGeneratedTest`). Mientras tanto el panel queda ocupado:
 * el corrector del chat o una generación nueva pisarían el archivo a mitad del
 * ciclo.
 */
async function verifyInPanel(
  panel: vscode.WebviewPanel,
  ecosystem: ActiveEcosystem,
) {
  const testCtx = testContextByPanel.get(panel);
  const meta = generationMetaByPanel.get(panel);
  const provider = meta && modelProviders[meta.model];
  if (!testCtx || !meta || !provider || verifyingPanels.has(panel)) {
    return;
  }
  verifyingPanels.add(panel);
  const subModel = meta.subModel ?? undefined;

  try {
    await checkGeneratedTest({
      adapter: ecosystem.adapter,
      test: testCtx,
      className: meta.className,
      methodName: meta.methodName,
      ask: (prompt, options) => askOnce(provider, prompt, panel, subModel, options),
      tokenTotals: () => tokenTotals(panel),
      coverageTemplate: COVERAGE_TEMPLATE,
      onEvent: (event) => showPipelineEvent(panel, event),
    });
  } finally {
    verifyingPanels.delete(panel);
  }
}

/** Mensaje con el que la interfaz muestra que una etapa está corriendo. */
const RUNNING_COMMAND: Record<CheckStage, string> = {
  verification: "verificationRunning",
  testRun: "testRunRunning",
  coverage: "coverageRunning",
};

/**
 * Muestra en el panel un aviso del pipeline, con el mensaje que la interfaz ya
 * sabe mostrar, y guarda lo que el panel necesita después: la prueba
 * corregida, el estado de la verificación y el informe de cobertura.
 */
function showPipelineEvent(panel: vscode.WebviewPanel, event: PipelineEvent) {
  switch (event.kind) {
    case "generationStarted":
      panel.webview.postMessage({ command: "clearPipeline" });
      break;

    case "agent":
      notifyAgent(panel, event.agent, event.status, event.detail);
      break;

    case "dependencyFiles":
      panel.webview.postMessage({ command: "dependencyFiles", files: event.files });
      break;

    case "contextSlices":
      panel.webview.postMessage({
        command: "contextBuilderSlices",
        slices: event.slices,
      });
      break;

    case "stageRunning":
      panel.webview.postMessage({
        command: RUNNING_COMMAND[event.stage],
        stageName: event.stageName,
      });
      break;

    case "verification":
      panel.webview.postMessage({
        command: "showVerification",
        verification: event.presentation,
      });
      break;

    case "verified":
      verificationStatusByPanel.set(panel, event.status);
      break;

    case "testCodeUpdated": {
      const testCtx = testContextByPanel.get(panel);
      if (testCtx) {
        testContextByPanel.set(panel, { ...testCtx, testCode: event.code });
      }
      panel.webview.postMessage({ command: "updateResult", result: event.code });
      break;
    }

    case "testRun":
      panel.webview.postMessage({ command: "showTestRun", testRun: event.presentation });
      // La medición que sigue reemplaza al informe anterior: mientras corre,
      // el botón no tiene que abrir números viejos.
      coverageReportByPanel.delete(panel);
      break;

    case "coverage": {
      if (event.report) {
        coverageReportByPanel.set(panel, event.report);
      }

      // Una pestaña abierta con la medición anterior se pone al día, o se cierra
      // si esta no dejó informe: tampoco ahí quedan números viejos.
      const tab = coverageTabByPanel.get(panel);
      const report = coverageReportByPanel.get(panel);
      if (tab && report) {
        showCoverageReport(tab, report);
      } else if (tab) {
        coverageTabByPanel.delete(panel);
        tab.dispose();
      }

      panel.webview.postMessage({
        command: "showCoverage",
        coverage: event.presentation,
        reportAvailable: !!report,
      });
      break;
    }
  }
}

/**
 * Abre el informe de cobertura del panel en una pestaña de VS Code, o trae al
 * frente la que ya lo muestra. No va al navegador del sistema: Windows
 * decodifica mal la URL de una ruta con tildes (`Andr%C3%A9s` como
 * `AndrÃ©s`) y no encuentra el archivo.
 */
function openCoverageReport(panel: vscode.WebviewPanel) {
  const report = coverageReportByPanel.get(panel);
  if (!report || !fs.existsSync(report.path)) {
    vscode.window.showWarningMessage(
      "El informe de cobertura ya no está: volvé a intentar la ejecución.",
    );
    return;
  }

  let tab = coverageTabByPanel.get(panel);
  if (tab) {
    tab.reveal();
  } else {
    const created = vscode.window.createWebviewPanel(
      "unityTestIACoverage",
      report.title,
      vscode.ViewColumn.Active,
      // La plantilla trae todo adentro: no necesita leer archivos locales.
      { enableScripts: true, localResourceRoots: [] },
    );
    created.onDidDispose(() => {
      if (coverageTabByPanel.get(panel) === created) {
        coverageTabByPanel.delete(panel);
      }
    });
    coverageTabByPanel.set(panel, created);
    tab = created;
  }
  showCoverageReport(tab, report);
}

/** Carga en la pestaña el informe tal como quedó escrito en disco. */
function showCoverageReport(
  tab: vscode.WebviewPanel,
  report: { path: string; title: string },
) {
  tab.title = report.title;
  tab.webview.html = fs.readFileSync(report.path, "utf8");
}

/** Solo la ejecución, con la última verificación del panel. */
async function executeAgainInPanel(
  panel: vscode.WebviewPanel,
  ecosystem: ActiveEcosystem,
) {
  const testCtx = testContextByPanel.get(panel);
  const verification = verificationStatusByPanel.get(panel);
  if (!testCtx || !verification || verifyingPanels.has(panel)) {
    return;
  }
  verifyingPanels.add(panel);
  try {
    await runAndMeasure({
      adapter: ecosystem.adapter,
      project: testCtx.project,
      spec: testCtx.spec,
      verification,
      coverageTarget: testCtx.coverageTarget,
      coverageTemplate: COVERAGE_TEMPLATE,
      onEvent: (event) => showPipelineEvent(panel, event),
    });
  } finally {
    verifyingPanels.delete(panel);
  }
}

function notifyAgent(
  panel: vscode.WebviewPanel,
  agent: string,
  status: "running" | "done" | "error",
  detail?: string,
) {
  panel.webview.postMessage({ command: "agentStatus", agent, status, detail });
}

// ── Pipeline ───────────────────────────────────────────────────────────────────

/**
 * Genera la prueba desde el panel. La secuencia está en `src/pipeline/`; aquí
 * queda lo que es del panel: el bloqueo mientras se verifica, el modelo
 * elegido, el tiempo y los tokens, y cómo se muestra cada paso.
 */
async function handleGenerate(
  className: string | null,
  methodName: string,
  model: string,
  subModel: string | null,
  editor: EditorSelection,
  reduceContext: boolean,
  panel: vscode.WebviewPanel,
  ecosystem: ActiveEcosystem,
  ignorePreconditions: boolean = false,
) {
  if (verifyingPanels.has(panel)) {
    panel.webview.postMessage({ command: "generationError" });
    vscode.window.showWarningMessage(
      "Hay una verificación en curso en este panel. Esperá a que termine para generar otra prueba.",
    );
    return;
  }

  repeatGenerationByPanel.set(panel, (ignore) =>
    handleGenerate(className, methodName, model, subModel, editor, reduceContext, panel, ecosystem, ignore),
  );

  const chosen = chosenModel(model, subModel);
  generationMetaByPanel.set(panel, { className, methodName, model, subModel: chosen });

  const generationStart = Date.now();
  tokenTotalsByPanel.set(panel, { inputTokens: 0, outputTokens: 0 });

  const modelId = artifactModelId(model, chosen);
  let outputRoot: string | undefined;
  let testFile: string | undefined;
  // Lo que muestra el panel al terminar de generar, para el resumen de la copia.
  let generation: Measure | undefined;

  try {
    const provider = modelProviders[model];
    if (!provider) throw new Error(`Modelo no válido: ${model}`);

    const test = await generateTest({
      adapter: ecosystem.adapter,
      rootPath: ecosystem.rootPath,
      className,
      methodName,
      modelId,
      reduceContext,
      editor,
      ignorePreconditions,
      ask: (prompt, options) => askOnce(provider, prompt, panel, chosen, options),
      onEvent: (event) => {
        if (event.kind === "generationStarted") {
          outputRoot = event.outputRoot;
        }
        showPipelineEvent(panel, event);
      },
    });
    testFile = test.savedPath;

    // Store test context for ChatFixer
    testContextByPanel.set(panel, test);

    const elapsedMs = Date.now() - generationStart;
    const tokens = tokenTotalsByPanel.get(panel) ?? {
      inputTokens: 0,
      outputTokens: 0,
    };
    const totalTokens = tokens.inputTokens + tokens.outputTokens;
    generation = { elapsedMs, inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens };
    panel.webview.postMessage({
      command: "showResult",
      result: test.testCode,
      elapsedMs,
      totalTokens,
    });

    // ── OP-13: verificación del artefacto escrito y corrección automática ───
    // Fuera del tiempo y de los tokens de generación a propósito: esos miden
    // al pipeline hasta la primera versión escrita. Lo que cuesta corregir
    // queda registrado aparte, en el volcado `repair`.
    await verifyInPanel(panel, ecosystem);
  } catch (err: any) {
    if (err instanceof UnmetPreconditions) {
      showUnmetPreconditions(panel, err);
      return;
    }
    panel.webview.postMessage({ command: "agentError", message: err.message });
    vscode.window.showErrorMessage("Error al generar: " + err.message);
  } finally {
    // Al final de todo, para llevarse también la verificación, la ejecución y la
    // cobertura. Que la copia falle no le quita validez a la corrida.
    if (outputRoot) {
      try {
        archiveRun({
          outputRoot,
          startedAt: generationStart,
          modelId,
          className,
          methodName,
          testFile,
          measures: {
            generation,
            // Con la corrección: `askOnce` suma ahí también sus tokens.
            total: { elapsedMs: Date.now() - generationStart, ...tokenTotals(panel) },
            reduceContext,
            ecosystem: ecosystem.adapter.descriptor.id,
          },
        });
      } catch (err: any) {
        vscode.window.showWarningMessage("No se pudo guardar la copia de esta corrida: " + err.message);
      }
    }
  }
}

/**
 * Se muestra en el panel y no en una notificación: el aviso puede traer un botón,
 * y `agentError` no serviría porque todavía no corre ningún agente al que marcar.
 */
function showUnmetPreconditions(panel: vscode.WebviewPanel, unmet: UnmetPreconditions) {
  const fix = unmet.violations.find((violation) => violation.fix)?.fix;
  if (fix) {
    pendingFixByPanel.set(panel, { rootPath: unmet.rootPath, fix });
  } else {
    pendingFixByPanel.delete(panel);
  }
  panel.webview.postMessage({
    command: "showPreconditions",
    verification: presentUnmetPreconditions(unmet.violations, true),
    fixLabel: fix?.label,
    canGenerateAnyway: true,
  });
}

/** Aplica el arreglo que ofreció el último aviso. No genera sola: eso gasta tokens. */
async function applyPendingFix(panel: vscode.WebviewPanel) {
  const pending = pendingFixByPanel.get(panel);
  if (!pending) {
    return;
  }
  pendingFixByPanel.delete(panel);

  try {
    await applyPreconditionFix(pending.rootPath, pending.fix);
    panel.webview.postMessage({
      command: "preconditionFixed",
      verification: presentPreconditionFixed(pending.fix),
    });
  } catch (err: any) {
    panel.webview.postMessage({
      command: "showPreconditions",
      verification: presentUnmetPreconditions([
        {
          code: "core.precondition-fix-failed",
          message: `No se pudo crear el archivo: ${err.message}`,
          remediation: "Revisá la carpeta y volvé a generar.",
        },
      ]),
    });
  }
}

/**
 * Compila, ejecuta y mide una prueba que ya está escrita, sin generarla. Deja
 * el panel con lo mismo que una generación —la prueba, el modelo, la última
 * verificación y el informe— para que después funcionen los reintentos, el
 * botón del informe y el corrector del chat.
 */
async function handleRunExisting(
  className: string | null,
  methodName: string,
  model: string,
  subModel: string | null,
  editor: EditorSelection,
  panel: vscode.WebviewPanel,
  ecosystem: ActiveEcosystem,
) {
  if (verifyingPanels.has(panel)) {
    panel.webview.postMessage({ command: "generationError" });
    vscode.window.showWarningMessage(
      "Hay una verificación en curso en este panel. Esperá a que termine para ejecutar otra vez.",
    );
    return;
  }

  const chosen = chosenModel(model, subModel);
  try {
    const lookup = await findExistingTest({
      adapter: ecosystem.adapter,
      rootPath: ecosystem.rootPath,
      className,
      methodName,
      modelId: artifactModelId(model, chosen),
      editorPath: editor.path,
    });
    if (!lookup.found) {
      panel.webview.postMessage({ command: "generationError" });
      vscode.window.showErrorMessage(lookup.reason);
      return;
    }

    generationMetaByPanel.set(panel, { className, methodName, model, subModel: chosen });
    tokenTotalsByPanel.set(panel, { inputTokens: 0, outputTokens: 0 });
    testContextByPanel.set(panel, lookup.test);
    panel.webview.postMessage({ command: "clearPipeline" });
    // Sin tiempo ni tokens: no hubo generación.
    panel.webview.postMessage({ command: "showResult", result: lookup.test.testCode });

    verifyingPanels.add(panel);
    try {
      await checkExistingTest({
        adapter: ecosystem.adapter,
        test: lookup.test,
        coverageTemplate: COVERAGE_TEMPLATE,
        onEvent: (event) => showPipelineEvent(panel, event),
      });
    } finally {
      verifyingPanels.delete(panel);
    }
  } catch (err: any) {
    panel.webview.postMessage({ command: "agentError", message: err.message });
    vscode.window.showErrorMessage("Error al ejecutar la prueba: " + err.message);
  }
}

// ── Webview panel ──────────────────────────────────────────────────────────────

/**
 * @param candidates Los adaptadores que reclamaron el proyecto, de mayor a menor
 *   confianza: el primero es el que la extensión propone.
 * @param options Todos los que el menú ofrece, hayan reclamado el proyecto o no.
 */
export async function createWebviewPanel(
  context: vscode.ExtensionContext,
  editor: PanelSource,
  initialEcosystem: ActiveEcosystem,
  candidates: readonly EcosystemCandidate[],
  options: readonly EcosystemOption[],
) {
  const panel = vscode.window.createWebviewPanel(
    "unityTestIAView",
    "Unity Test IA",
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.file(path.join(context.extensionPath, "ui")),
        vscode.Uri.file(path.join(context.extensionPath, "assets")),
        vscode.Uri.file(path.join(context.extensionPath, "dist")),
      ],
    },
  );

  // Sin esperarlo: si Ollama está cerrado, tarda unos segundos en darse por
  // cerrado, y el panel tiene que ir cargando mientras tanto.
  const menu = buildModelMenu();

  let ecosystem = initialEcosystem;

  // Se fija al empezar a generar o a medir: verificar, reintentar y el corrector
  // trabajan sobre la prueba que dejó ese adaptador, y otro no sabría leerla.
  let ecosystemLocked = false;

  // Ecosistema activo, para que la interfaz diga contra qué se va a generar.
  // Sale del descriptor (OP-01) y de la evidencia de la detección (OP-02): el
  // núcleo no compone el texto ni pregunta por el identificador.
  const ecosystemInfo = () => ({
    id: ecosystem.adapter.descriptor.id,
    displayName: ecosystem.adapter.descriptor.displayName,
    version: ecosystem.adapter.descriptor.version,
    confidence: ecosystem.applicability.confidence,
    evidence: ecosystem.applicability.evidence,
    // Falso si la persona lo eligió a mano sin que hubiera reclamado el proyecto.
    detected: ecosystem.applicability.applicable,
    // El lenguaje de la prueba que escribe, para resaltarla en el panel.
    languageId: ecosystem.adapter.descriptor.languageIds[0] ?? "",
    // Con esto el panel deja vacía la clase: una función sin clase.
    moduleLevelUnits: ecosystem.adapter.capabilities.moduleLevelUnits,
    // El menú está siempre y ofrece todos los adaptadores registrados: también
    // el que no reclamó el proyecto, marcado como tal.
    choices: options.map(({ adapter, applicability }) => ({
      id: adapter.descriptor.id,
      displayName: adapter.descriptor.displayName,
      confidence: applicability.confidence,
      detected: applicability.applicable,
    })),
    locked: ecosystemLocked,
  });
  const showEcosystem = () =>
    panel.webview.postMessage({ command: "setEcosystem", ecosystem: ecosystemInfo() });
  const lockEcosystem = () => {
    if (!ecosystemLocked) {
      ecosystemLocked = true;
      showEcosystem();
    }
  };

  const uiPath = path.join(context.extensionPath, "ui", "index.html");
  const cssUri = panel.webview.asWebviewUri(
    vscode.Uri.file(path.join(context.extensionPath, "dist", "bundle.css")),
  );
  const logoUri = panel.webview.asWebviewUri(
    vscode.Uri.file(path.join(context.extensionPath, "assets", "logo.png")),
  );
  const scriptUri = panel.webview.asWebviewUri(
    vscode.Uri.file(path.join(context.extensionPath, "dist", "bundle.js")),
  );

  let html = fs.readFileSync(uiPath, "utf8");
  html = html.replace("${logoUri}", logoUri.toString());
  html = html.replace("@@styleUri", cssUri.toString());
  html = html.replace("@@scriptUri", scriptUri.toString());
  // El identificador del lenguaje va a un atributo y a una clase: solo letras,
  // números y los signos que usan esos identificadores.
  html = html.replace(/\$\{sourceLanguage\}/g, editor.languageId.replace(/[^\w#+.-]/g, ""));
  // El código va al final y con una función: así no se le reemplaza nada que se
  // parezca a un marcador de la plantilla, ni `$&` o `$$` pasan por patrones.
  const code = editor.code.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  html = html.replace("${code}", () => code);
  panel.webview.html = html;

  void menu.then((models) =>
    panel.webview.postMessage({ command: "setModels", models }),
  );
  showEcosystem();

  panel.webview.onDidReceiveMessage(async (message) => {
    switch (message.command) {
      case "changeEcosystem": {
        const chosen = ecosystemLocked
          ? undefined
          : chooseEcosystem(options, message.adapterId, ecosystem.rootPath);
        if (chosen) {
          ecosystem = chosen;
          // Solo se recuerda una elección entre los que reclamaron el proyecto, y
          // volver a lo propuesto la borra: lo fijado solo manda si difiere. Uno
          // que no lo reclamó vale para este panel y no se guarda, así el próximo
          // se abre otra vez con lo que la extensión detecta.
          if (chosen.applicability.applicable) {
            await context.workspaceState.update(
              CHOSEN_ECOSYSTEM_KEY,
              chosen.adapter === candidates[0]?.adapter ? undefined : chosen.adapter.descriptor.id,
            );
          }
        }
        // También si no se aceptó: el menú tiene que volver a lo que está activo.
        showEcosystem();
        break;
      }

      case "validateInputs": {
        const { className, methodName } = await collectClassAndMethod(panel);

        // OP-05 sobre el proyecto entero, en lugar de dos expresiones regulares
        // sobre el archivo abierto. El motivo del fallo lo redacta el adaptador,
        // o el pipeline si la clase vacía no vale o la función está repetida.
        const project = await ecosystem.adapter.buildProjectModel(
          ecosystem.rootPath,
        );
        const choice = await locateUnit(
          ecosystem.adapter,
          project,
          { className, methodName },
          editor.path,
        );

        if (!choice.found) {
          vscode.window.showErrorMessage(choice.reason);
          panel.webview.postMessage({ command: "resetInputs" });
          return;
        }

        // Si ya hay una prueba de esa unidad con ese modelo, se pregunta antes
        // de generar otra encima: medir la que está no llama al modelo.
        const existing =
          typeof message.model === "string"
            ? locateExistingTest(
                ecosystem.adapter,
                project,
                { className, methodName },
                choice.location,
                artifactModelId(
                  message.model,
                  chosenModel(message.model, message.subModel),
                ),
              )
            : undefined;
        if (existing) {
          panel.webview.postMessage({
            command: "existingTest",
            className,
            methodName,
            testFile: existing.relativePath,
          });
          break;
        }

        panel.webview.postMessage({
          command: "goToStep2",
          className,
          methodName,
        });
        break;
      }

      case "webviewReady": {
        showEcosystem();
        panel.webview.postMessage({ command: "setModels", models: await menu });
        break;
      }

      case "generateFromConfig": {
        // No se localiza aquí: `handleGenerate` lo hace de todos modos porque
        // necesita la declaración para especificar el artefacto, y repetirlo
        // sería recorrer el proyecto dos veces.
        const { methodName, model, subModel } = message;
        const reduceContext = message.reduceContext !== false;
        lockEcosystem();
        await handleGenerate(
          classNameOf(message.className),
          methodName,
          model,
          subModel,
          editor,
          reduceContext,
          panel,
          ecosystem,
        );
        break;
      }

      case "generateTest": {
        const { className, methodName } = await collectClassAndMethod(panel);
        const reduceContext = message.reduceContext !== false;
        lockEcosystem();
        await handleGenerate(
          className,
          methodName,
          message.model,
          message.subModel,
          editor,
          reduceContext,
          panel,
          ecosystem,
        );
        break;
      }

      case "runExistingTest": {
        const { className, methodName } = await collectClassAndMethod(panel);
        lockEcosystem();
        await handleRunExisting(
          className,
          methodName,
          message.model,
          message.subModel ?? null,
          editor,
          panel,
          ecosystem,
        );
        break;
      }

      case "applyPreconditionFix":
        await applyPendingFix(panel);
        break;

      case "generateAgain":
        await repeatGenerationByPanel.get(panel)?.(message.ignorePreconditions === true);
        break;

      case "verifyAgain":
        await verifyInPanel(panel, ecosystem);
        break;

      case "runTestsAgain":
        await executeAgainInPanel(panel, ecosystem);
        break;

      case "openCoverageReport":
        openCoverageReport(panel);
        break;

      case "chatMessage": {
        const text = String(message.text || "").trim();
        if (!text) return;

        const meta = generationMetaByPanel.get(panel);
        if (!meta) {
          vscode.window.showErrorMessage(
            "No hay configuración de modelo cargada.",
          );
          return;
        }

        const provider = modelProviders[meta.model];
        const subModel = meta.subModel ?? undefined;
        const testCtx = testContextByPanel.get(panel);

        if (testCtx) {
          if (verifyingPanels.has(panel)) {
            panel.webview.postMessage({
              command: "chatResponse",
              text: "Hay una verificación en curso. Esperá a que termine para pedir otra corrección.",
            });
            return;
          }

          // Los volcados van a la raíz del proyecto, como los del pipeline, y
          // no a la carpeta abierta: si se abrió una subcarpeta, caerían
          // dentro del proyecto y el editor del ecosistema los importaría.
          const outputRoot = testCtx.project.rootPath;

          // Route through ChatFixer: the agent has full context of the test + source
          notifyAgent(panel, "Chat Fixer", "running");
          const fixResult = await runChatFixer(
            {
              profile: testCtx.profile,
              // El disco y no la última versión escrita: la persona puede haber
              // editado la prueba, y el error que pega habla de ese texto.
              testCode: await readArtifact(testCtx.project, testCtx.spec).catch(
                () => testCtx.testCode,
              ),
              assembledContext: testCtx.assembledContext,
              userMessage: text,
              className: meta.className,
              methodName: meta.methodName,
              workspaceRoot: outputRoot,
            },
            (prompt, options) => askOnce(provider, prompt, panel, subModel, options),
          );
          saveAgentOutput(outputRoot, "chat-fixer", fixResult);

          if (fixResult.status === "FIXED") {
            // Se normaliza igual que el código original: si el modelo renombró
            // la clase, el archivo y la clase dejarían de llamarse igual y el
            // ecosistema no reconocería la prueba.
            const corrected = ecosystem.adapter.normalizeGeneratedCode(
              fixResult.correctedCode,
              testCtx.spec,
            );
            testContextByPanel.set(panel, { ...testCtx, testCode: corrected });
            fs.writeFileSync(testCtx.savedPath, corrected, "utf8");
            const summary = fixResult.summary ?? "Correcciones aplicadas";
            notifyAgent(panel, "Chat Fixer", "done", summary);
            panel.webview.postMessage({
              command: "chatResponse",
              text: `✓ ${summary}`,
            });
            // updateResult: updates the code panel without clearing the agent pipeline
            panel.webview.postMessage({
              command: "updateResult",
              result: corrected,
            });
            // La verificación anterior era de la versión que se acaba de
            // reemplazar: se repite para que lo mostrado corresponda al disco.
            await verifyInPanel(panel, ecosystem);
          } else if (fixResult.status === "INFO") {
            notifyAgent(panel, "Chat Fixer", "done");
            panel.webview.postMessage({
              command: "chatResponse",
              text: fixResult.answer,
            });
          } else {
            // ERROR from ChatFixer — fall back to plain chat
            notifyAgent(panel, "Chat Fixer", "error", fixResult.message);
            const reply = await askInChat(provider, text, panel, subModel);
            panel.webview.postMessage({ command: "chatResponse", text: reply });
          }
          return;
        }

        // No generated test yet — plain chat
        const reply = await askInChat(provider, text, panel, subModel);
        panel.webview.postMessage({ command: "chatResponse", text: reply });
        break;
      }
    }
  });
}
