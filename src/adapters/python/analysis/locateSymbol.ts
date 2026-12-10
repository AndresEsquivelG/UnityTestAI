import * as fsp from "fs/promises";
import type {
  ProjectModel,
  SymbolCandidate,
  SymbolLocation,
  UnitTarget,
} from "../../../core/contracts";
import { absolutePath } from "../discovery/layout";
import {
  findClasses,
  methodsOf,
  moduleFunctions,
  outlinePython,
  type PythonBlock,
} from "../source/declarations";

/** Archivos que nombra como máximo el aviso de una función sin clase. */
const MAX_LISTED_FILES = 3;

/**
 * OP-05 — Locating the unit under test.
 *
 * It looks for the declaration in the whole project, not only in the open
 * file. It tells apart the scope of each `def`:
 *
 *   · with a class, only that class's methods count: not a module function
 *     with the same name, nor a function defined inside a method, nor the
 *     method of a nested class;
 *   · without a class, only module functions count.
 *
 * Python has no overloads: the second declaration with the same name replaces
 * the first, so from each file the last one counts. There may still be several
 * candidates, if two modules declare a class or a function with the same name;
 * choosing between them is up to the caller.
 */
export async function locatePythonSymbol(
  project: ProjectModel,
  target: UnitTarget
): Promise<SymbolLocation> {
  const { className, methodName } = target;
  const candidates: SymbolCandidate[] = [];
  const moduleLevel: string[] = [];
  let classDeclared = false;

  for (const source of project.sources) {
    let content: string;
    try {
      content = await fsp.readFile(absolutePath(project.rootPath, source.relativePath), "utf8");
    } catch {
      continue;
    }

    // Se examina todo archivo que nombre la clase, aunque no nombre el método:
    // así se distingue «esa clase no existe» de «la clase no declara ese
    // método», que son dos avisos distintos.
    if (!content.includes(methodName) && (className === null || !content.includes(className))) {
      continue;
    }

    const outline = outlinePython(content);
    const toCandidate = (block: PythonBlock): SymbolCandidate => ({
      filePath: source.relativePath,
      line: block.line,
      column: block.column,
      signature: block.signature,
    });

    const functions = moduleFunctions(outline).filter((block) => block.name === methodName);

    if (className === null) {
      // Un `def` repetido en el módulo (uno en cada rama de un `try`, por
      // ejemplo): la que queda definida es la última.
      const last = functions[functions.length - 1];
      if (last) {
        candidates.push(toCandidate(last));
      }
      continue;
    }

    if (functions.length > 0) {
      moduleLevel.push(source.relativePath);
    }

    const classes = findClasses(outline, className);
    if (classes.length === 0) {
      continue;
    }
    classDeclared = true;

    for (const owner of classes) {
      const methods = methodsOf(owner).filter((block) => block.name === methodName);
      // Si la clase lo declara dos veces, la que vale es la última.
      const last = methods[methods.length - 1];
      if (last) {
        candidates.push(toCandidate(last));
      }
    }
  }

  if (candidates.length > 0) {
    const [first, ...rest] = candidates.sort(
      (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line
    );
    return { found: true, candidates: [first, ...rest] };
  }

  // Si se pidió con clase y hay una función de módulo con ese nombre, se dice
  // dónde y cómo pedirla, para que el aviso no parezca un error de nombre. Un
  // nombre como `main` puede estar en muchos archivos: se nombran algunos.
  const shown = moduleLevel.slice(0, MAX_LISTED_FILES).join(", ");
  const more = moduleLevel.length > MAX_LISTED_FILES ? ` y ${moduleLevel.length - MAX_LISTED_FILES} más` : "";
  const freeFunction =
    moduleLevel.length > 0
      ? ` Hay una función "${methodName}" fuera de toda clase en ${shown}${more}: ` +
        `para probarla, dejá vacía la clase.`
      : "";

  if (className !== null && !classDeclared) {
    return {
      found: false,
      reason: `No se encontró la declaración de la clase "${className}" en el proyecto.${freeFunction}`,
    };
  }

  if (className === null) {
    return {
      found: false,
      reason: `No se encontró ninguna función "${methodName}" fuera de una clase.`,
    };
  }

  return {
    found: false,
    reason:
      `No se encontró el método "${methodName}" dentro de "${className}". ` +
      `Puede estar invocado pero no declarado, heredado de otra clase o definido dentro de otra función.` +
      freeFunction,
  };
}
