import type { ProjectModel, SymbolCandidate, UnitTarget } from "../../core/contracts";
import {
  escapeForRegExp,
  findAbstractMembers,
  findConstructors,
  findEnclosingNamespace,
  findMemberTypes,
  findMethods,
  findStaticFactories,
  findTypeDeclarations,
  maskCommentsAndStrings,
  offsetOfPosition,
  type SourceRange,
  type TypeDeclaration,
} from "./csharpSource";
import { ProjectTypes, uniqueNamespace, type ProjectType } from "./projectTypes";

/**
 * OP-18 — Ficha de la clase bajo prueba, leída del código.
 *
 * Los agentes deciden sobre lo que ven, y el recortador no deja pasar ni otros
 * métodos ni un constructor que no inicialice lo que usa la unidad. Así salieron
 * dos fallas de compilación: `NodeReader` sin su `using` (CS0246), e
 * `ItemBase.GetUnityVec3`, donde el generador inventó un `override` de un método
 * que no vio (CS0506). Y `Eye.SetupPupil`, con una dependencia abstracta de 28
 * miembros de la que solo llegó una propiedad (CS0534).
 *
 * También dice lo que el perfil no sabe. Sus plantillas nacieron para un
 * `MonoBehaviour`, y su único ejemplo de preparación usa `AddComponent`; con
 * clases que no son componentes, un modelo chico lo copió igual: declaró un campo
 * de una clase estática (CS0723), agregó como componente una subclase normal
 * (CS0311) y nombró un tipo privado anidado (CS0122). Para esos casos la ficha da
 * cómo se crea la clase, cómo se llama un método estático —por reflexión con
 * `BindingFlags.Static` si no es público, que la receta del perfil no trae— y qué
 * tipos no se pueden nombrar.
 *
 * Una clase sin nada que decir deja la ficha vacía y los prompts no cambian. Es
 * el caso de un componente: de él ya habla el perfil.
 *
 * No copia los `using` del archivo: un mismo nombre puede existir en dos de ellos
 * (`TextureDictionary`, en `Conversion` y en `RenderWareStream`), y con los dos en
 * la prueba el nombre queda ambiguo (CS0104). Da el espacio de nombres de los
 * tipos que nombra, solo si es uno y el archivo de origen lo ve. Va en inglés,
 * como las plantillas.
 */

/** Líneas que se muestran como máximo del código de un miembro. */
const MAX_CODE_LINES = 30;

/** Un método no privado muestra su código solo si es corto. */
const SHORT_CODE_LINES = 12;

const MAX_CALLED_METHODS = 12;
const MAX_ABSTRACT_DEPENDENCIES = 3;
const MAX_ABSTRACT_MEMBERS = 40;
const MAX_SUBCLASSES = 5;
const MAX_HIDDEN_TYPES = 3;

/** Clases que se siguen hacia arriba antes de dar una herencia por desconocida. */
const MAX_INHERITANCE_DEPTH = 12;

const HEADER = "━━ CLASS FACTS — read from the source code by the tool, not by a language model ━━";

/**
 * La misma frase que en Java y en Python. Nombra la lista del analizador porque
 * el generador la recibe como «AUTHORITATIVE», y en Unity esa lista solo sabe
 * decir `new` o `AddComponent`: de una clase estática dijo `new NodeReader()`.
 */
const AUTHORITY =
  "These facts are exact. Where anything else in this prompt disagrees with them — the PRE-FLIGHT CHECKLIST, the code analysis or a sliced context — follow these facts.";

/**
 * Tipos de .NET de los que una clase puede heredar sin volverse un componente.
 * Solo cuentan si el proyecto no declara un tipo con ese nombre. La lista es
 * corta a propósito: de una base que no está aquí ni en el proyecto no se sabe
 * nada —puede ser un componente de un paquete, como `NetworkBehaviour`—, y
 * entonces la ficha calla en vez de mandar a usar `new`.
 */
const PLAIN_DOTNET_BASES: ReadonlySet<string> = new Set([
  "Exception", "ApplicationException", "SystemException", "EventArgs", "Attribute",
  "Stream", "MemoryStream", "BinaryReader", "BinaryWriter",
  "TextReader", "TextWriter", "StreamReader", "StreamWriter",
  "IDisposable", "ICloneable", "IFormattable", "ISerializable",
  "IEquatable", "IComparable", "IComparer", "IEqualityComparer",
  "IEnumerable", "IEnumerator", "ICollection", "IList", "IDictionary",
  "IReadOnlyCollection", "IReadOnlyList", "IReadOnlyDictionary",
  "List", "Dictionary", "HashSet", "Collection", "KeyedCollection",
  "EqualityComparer", "Comparer",
]);

/** Palabras que pueden preceder al tipo de retorno en la firma de un método. */
const SIGNATURE_MODIFIERS: ReadonlySet<string> = new Set([
  "public", "private", "protected", "internal", "static", "virtual", "override", "sealed",
  "abstract", "async", "extern", "unsafe", "new", "partial", "readonly",
]);

const ACCESS_MODIFIERS: ReadonlySet<string> = new Set(["public", "private", "protected", "internal"]);

/**
 * Un tipo que se puede escribir tal cual dentro de `typeof(...)`: un nombre, con
 * genéricos y arreglos. Deja fuera las tuplas, los punteros y los anulables, que
 * no son frecuentes y con los que el fragmento podría salir mal.
 */
const SIMPLE_TYPE = /^[A-Za-z_@][\w.]*(?:<[\w.<>\[\],\s]*>)?(?:\[[,\s]*\])*$/;

const NOT_A_CALL = new Set([
  "if", "for", "foreach", "while", "switch", "catch", "lock", "using", "return", "new",
  "typeof", "sizeof", "nameof", "default", "checked", "unchecked", "base", "this", "fixed",
  "when", "await", "yield", "throw", "in", "is", "as", "else", "do", "try", "case",
]);

/** Un nombre sin calificar: el de `UnityEngine.Vector3` ya dice dónde está. */
const UNQUALIFIED_IDENTIFIER = /(?<![\w.])[A-Za-z_]\w*/g;

interface Unit {
  readonly code: string;
  readonly masked: string;
  readonly declaration: TypeDeclaration;
  readonly method: SourceRange;
  readonly methodName: string;
  /** Lo que dice la firma del método bajo prueba. */
  readonly target: TargetMethod;
  /** Los espacios de nombres que el archivo de la unidad alcanza a ver. */
  readonly visible: ReadonlySet<string>;
}

interface TargetMethod {
  readonly isStatic: boolean;
  /** `public`, o cómo está declarado si la prueba no puede llamarlo directo. */
  readonly access: string;
  readonly returnType: string;
  /** Ausente si algún parámetro no tiene la forma `tipo nombre`. */
  readonly parameters?: readonly Parameter[];
}

interface Parameter {
  readonly type: string;
  readonly name: string;
  /** `ref`, `out` o `in`: en la reflexión su tipo es por referencia. */
  readonly passing: "value" | "ref" | "out" | "in";
}

/** Un texto que la ficha muestra, con lo que se ve desde el archivo de donde salió. */
interface NamedText {
  readonly text: string;
  readonly visible: ReadonlySet<string>;
}

export function describeUnityUnit(
  code: string,
  target: UnitTarget,
  location: SymbolCandidate,
  project?: ProjectModel
): string {
  if (target.className === null) {
    return "";
  }

  const masked = maskCommentsAndStrings(code);
  const namespace = findEnclosingNamespace(masked, location.line, location.column);
  const unit = locateUnit(code, masked, target.className, target.methodName, location);

  const facts: string[] =
    namespace === ""
      ? []
      : [
          `\`${target.className}\` is declared inside \`namespace ${namespace} { }\`.`,
          `The test file needs: using ${namespace};`,
          `A lookup by name must start with that namespace: GetType("${target.className}") finds nothing.`,
        ];

  const details = unit ? describeUnitDetails(unit, namespace, project) : [];
  if (facts.length === 0 && details.length === 0) {
    return "";
  }
  if (details.length > 0) {
    facts.push(...(facts.length > 0 ? [""] : []), AUTHORITY, "", ...details);
  }
  return [HEADER, ...facts].join("\n");
}

function locateUnit(
  code: string,
  masked: string,
  className: string,
  methodName: string,
  location: SymbolCandidate
): Unit | undefined {
  const position = offsetOfPosition(code, location.line, location.column);
  const declarations = findTypeDeclarations(masked).filter((type) => type.name === className);
  const declaration =
    declarations.find((type) => type.body.start <= position && position < type.body.end) ??
    declarations[0];
  if (!declaration) {
    return undefined;
  }

  const methods = findMethods(masked, code, declaration.body, methodName);
  const method = methods.find((match) => match.extent.start <= position && position < match.extent.end) ?? methods[0];
  const namespace = findEnclosingNamespace(masked, location.line, location.column);
  return (
    method && {
      code,
      masked,
      declaration,
      method: method.extent,
      methodName,
      target: readTargetMethod(method.declaration.signature, methodName),
      visible: visibleNamespaces(masked, namespace),
    }
  );
}

/**
 * Modificadores, tipo de retorno y parámetros de una firma como
 * `private static int Sumar(int a, ref int b)`.
 */
function readTargetMethod(signature: string, methodName: string): TargetMethod {
  const text = signature.replace(/^(?:\s*\[[^\]]*\])+/, "");
  const name = new RegExp(String.raw`(?<![\w.])${escapeForRegExp(methodName)}\s*\(`).exec(text);
  const head = name ? text.slice(0, name.index) : "";
  const inside = name ? text.slice(name.index + name[0].length, text.lastIndexOf(")")) : "";

  const words = head.trim().split(/\s+/).filter(Boolean);
  const typeAt = words.findIndex((word) => !SIGNATURE_MODIFIERS.has(word));
  const modifiers = typeAt === -1 ? words : words.slice(0, typeAt);
  const access = modifiers.filter((word) => ACCESS_MODIFIERS.has(word)).join(" ");

  return {
    isStatic: modifiers.includes("static"),
    // En C#, un miembro sin modificador de acceso es privado.
    access: access === "" ? "private" : access,
    returnType: typeAt === -1 ? "" : words.slice(typeAt).join(" "),
    parameters: name ? readParameters(inside) : undefined,
  };
}

function readParameters(text: string): Parameter[] | undefined {
  if (text.trim() === "") {
    return [];
  }
  const parameters: Parameter[] = [];
  for (const raw of splitTopLevel(text, ",")) {
    // Un valor por omisión no cambia el tipo del parámetro.
    const declared = splitTopLevel(raw, "=")[0].trim();
    const match =
      /^(?:\[[^\]]*\]\s*)*((?:(?:this|ref|out|in|params)\s+)*)(.+?)\s+(@?[A-Za-z_]\w*)$/.exec(declared);
    const type = match?.[2].replace(/\s+/g, " ").trim();
    if (!match || !type || !SIMPLE_TYPE.test(type)) {
      return undefined;
    }
    const passing = /\b(ref|out|in)\b/.exec(match[1])?.[1] as Parameter["passing"] | undefined;
    parameters.push({ type, name: match[3], passing: passing ?? "value" });
  }
  return parameters;
}

/** Parte un texto por un separador, sin entrar en genéricos, paréntesis ni corchetes. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of text) {
    if (character === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    if ("<([{".includes(character)) {
      depth++;
    } else if (">)]}".includes(character)) {
      depth = Math.max(0, depth - 1);
    }
    current += character;
  }
  parts.push(current);
  return parts;
}

/**
 * Lo que un archivo alcanza a ver: sus `using` y su espacio de nombres con los que
 * lo contienen. Filtra los falsos amigos: una propiedad llamada `Block` no es la
 * clase `Block` de otro espacio que ese archivo ni importa.
 */
function visibleNamespaces(masked: string, namespace: string): Set<string> {
  const visible = new Set<string>();
  for (const match of masked.matchAll(/\busing\s+(?!static\b)([\w.]+)\s*;/g)) {
    visible.add(match[1]);
  }
  const parts = namespace.split(".");
  parts.forEach((_, index) => visible.add(parts.slice(0, index + 1).join(".")));
  return visible;
}

function describeUnitDetails(unit: Unit, namespace: string, project: ProjectModel | undefined): string[] {
  const { declaration, masked, method, target } = unit;
  const types = project ? new ProjectTypes(project) : undefined;
  const named: NamedText[] = [];

  // Un método estático que no nombra a su clase se prueba sin crearla: sus
  // constructores solo distraerían, y si son privados invitan a buscar una
  // fábrica que no hace falta.
  const withoutInstance =
    target.isStatic &&
    !isStaticClass(declaration) &&
    !mentions(masked.slice(method.start, method.end), declaration.name);
  const hidden = hiddenNestedTypes(unit, !withoutInstance);

  const sections = [
    withoutInstance ? [] : describeCreation(unit, named, types),
    describeTarget(unit, withoutInstance, hidden),
    describeHiddenTypes(unit, hidden),
    describeCalls(unit, named),
  ];

  if (types) {
    const stated = new Set([namespace]);
    sections.push(describeAbstractDependencies(unit, types, named, stated));
    sections.push(describeNamespaces(unit, types, named, stated));
  }
  sections.push(requiredComponentLines(declaration));

  return sections.filter((section) => section.length > 0).flatMap((section, index) =>
    index === 0 ? section : ["", ...section]
  );
}

// ── Cómo se crea ───────────────────────────────────────────────────────────

function describeCreation(unit: Unit, named: NamedText[], types: ProjectTypes | undefined): string[] {
  const { code, masked, declaration, visible } = unit;
  const { name, body } = declaration;

  if (isStaticClass(declaration)) {
    return [
      `\`${name}\` is a static class: it has no instances, and the test needs no GameObject for it.`,
      `These do not compile: a field or variable of type \`${name}\` (CS0723), \`new ${name}()\` (CS0712), \`AddComponent<${name}>()\` (CS0718).`,
    ];
  }

  const isAbstract = declaration.modifiers.includes("abstract");
  const isPlain = isCertainlyPlain(declaration, types);
  const constructors = findConstructors(masked, code, body, name);
  const allPrivate =
    constructors.length > 0 && constructors.every((constructor) => isPrivateMember(constructor.signature));
  const lines: string[] = [];

  if (isAbstract) {
    const members = findAbstractMembers(masked, body);
    lines.push(
      `\`${name}\` is abstract: \`new ${name}(...)\` does not compile. Declare a small concrete subclass inside the test file.`
    );
    if (members.length === 0) {
      lines.push(`It declares no abstract members: the subclass has nothing to override.`);
    } else {
      lines.push("The subclass must override these abstract members:", ...members.map((member) => `  ${member}`));
      named.push({ text: members.join(" "), visible });
    }
    if (isPlain) {
      lines.push(
        `\`${name}\` is not a Unity component: create that subclass with \`new\`. \`AddComponent<...>()\` does not compile for it (CS0311), and the test needs no GameObject for it.`
      );
    }
  } else if (isPlain) {
    const what =
      declaration.kind === "struct"
        ? `\`${name}\` is a struct, not a Unity component`
        : `\`${name}\` is not a Unity component`;
    // Sin un constructor declarado solo existe el que no lleva argumentos.
    const call = constructors.length === 0 ? `new ${name}()` : `new ${name}(...)`;
    const how = allPrivate ? "" : ` create it with \`${call}\`.`;
    lines.push(
      `${what}:${how} \`AddComponent<${name}>()\` does not compile (CS0311), and the test needs no GameObject for it.`
    );
  }

  if (constructors.length > 0) {
    lines.push(
      `Constructors of \`${name}\`:${isAbstract ? ` the subclass must call one of them with \`: base(...)\`.` : ""}`
    );
    for (const constructor of constructors) {
      lines.push(...codeLines(code, constructor.extent));
      named.push({ text: constructor.signature, visible });
    }
    if (allPrivate) {
      lines.push(`All constructors of \`${name}\` are private: \`new ${name}(...)\` does not compile from the test.`);
      const factories = findStaticFactories(masked, code, body, name);
      if (factories.length > 0) {
        lines.push("Static methods that create one:", ...factories.map((factory) => `  ${factory}`));
      }
    }
  }
  return lines;
}

function isStaticClass(declaration: TypeDeclaration): boolean {
  return declaration.modifiers.includes("static");
}

/**
 * Si se sabe que el tipo no es un componente de Unity, y por lo tanto se crea
 * con `new`. Es una certeza y no una sospecha: un «no» puede querer decir que es
 * un componente o que no se pudo averiguar, y en los dos casos la ficha calla,
 * porque mandar a usar `new` con un `MonoBehaviour` rompe la prueba al ejecutar.
 */
function isCertainlyPlain(declaration: TypeDeclaration, types: ProjectTypes | undefined): boolean {
  if (declaration.kind === "struct") {
    return true;
  }
  return declaration.kind === "class" && hasNoEngineBase(declaration, types, 0);
}

/**
 * Sube por la herencia mientras las clases sean del proyecto. De cada tipo solo
 * importa la primera base, la única que puede ser una clase: C# exige escribirla
 * antes de las interfaces.
 */
function hasNoEngineBase(
  declaration: TypeDeclaration,
  types: ProjectTypes | undefined,
  depth: number
): boolean {
  if (depth > MAX_INHERITANCE_DEPTH) {
    return false;
  }
  // Una clase parcial puede declarar su base en otro archivo: cuentan todas sus partes.
  const parts = declaration.modifiers.includes("partial")
    ? types?.find(declaration.name) ?? []
    : [declaration];

  return (
    parts.length > 0 &&
    parts.every((part) => {
      const [first] = part.bases;
      if (first === undefined) {
        return true;
      }
      const declared = types?.find(first) ?? [];
      if (declared.length === 0) {
        return PLAIN_DOTNET_BASES.has(first);
      }
      return declared.every(
        (type) => type.kind === "interface" || (type.kind === "class" && hasNoEngineBase(type, types, depth + 1))
      );
    })
  );
}

// ── Cómo se llama el método ────────────────────────────────────────────────

/**
 * Un método estático no necesita un objeto, y si no es público la prueba solo lo
 * alcanza por reflexión con `BindingFlags.Static`. La receta de reflexión del
 * perfil trae únicamente `BindingFlags.Instance` para los métodos: con ella
 * `GetMethod` devuelve `null`, y la prueba compila y falla al ejecutar. Por eso
 * aquí va el fragmento ya escrito, con los tipos de sus parámetros.
 */
function describeTarget(
  unit: Unit,
  withoutInstance: boolean,
  hidden: readonly TypeDeclaration[]
): string[] {
  const { declaration, methodName, target } = unit;
  if (!target.isStatic) {
    return [];
  }
  const owner = declaration.name;
  const noInstance = withoutInstance ? [`It needs no instance of \`${owner}\`: do not create one.`] : [];

  if (target.access === "public") {
    return [`\`${methodName}\` is static: call it as \`${owner}.${methodName}(...)\`.`, ...noInstance];
  }

  const lines = [
    `\`${methodName}\` is ${target.access} and static: the test reaches it only by reflection, and only with BindingFlags.Static.`,
    "With BindingFlags.Instance, GetMethod returns null and the test fails with NullReferenceException.",
  ];

  // Un tipo privado anidado no se puede escribir en `typeof(...)` ni en una conversión.
  const hiddenNames = new Set(hidden.map((type) => type.name));
  const nameable = (type: string) =>
    SIMPLE_TYPE.test(type) && unqualifiedIdentifiers(type).every((word) => !hiddenNames.has(word));
  const { parameters, returnType } = target;

  if (!parameters || !parameters.every((parameter) => nameable(parameter.type))) {
    return [
      ...lines,
      "In GetMethod use `BindingFlags.NonPublic | BindingFlags.Static` with the parameter types of its signature, and pass null as the first argument of Invoke: a static method has no instance.",
      ...noInstance,
    ];
  }

  const parameterTypes =
    parameters.length === 0
      ? "Type.EmptyTypes"
      : `new Type[] { ${parameters
          .map((parameter) => `typeof(${parameter.type})${parameter.passing === "value" ? "" : ".MakeByRefType()"}`)
          .join(", ")} }`;
  // Un `out` todavía no tiene valor al llamar; un `ref` sí.
  const values = parameters.map((parameter) => (parameter.passing === "out" ? "null" : parameter.name));
  const written = parameters
    .map((parameter, index) => ({ parameter, index }))
    .filter(({ parameter }) => parameter.passing === "ref" || parameter.passing === "out");
  const receive =
    returnType === "" || returnType === "void"
      ? ""
      : nameable(returnType)
        ? `${returnType} result = (${returnType})`
        : "object result = ";

  lines.push(
    `  MethodInfo method = typeof(${owner}).GetMethod("${methodName}",`,
    "      BindingFlags.NonPublic | BindingFlags.Static, null,",
    `      ${parameterTypes}, null);`
  );
  if (written.length === 0) {
    const passed = parameters.length === 0 ? "null" : `new object[] { ${values.join(", ")} }`;
    lines.push(`  ${receive}method.Invoke(null, ${passed});`);
  } else {
    lines.push(
      `  object[] arguments = new object[] { ${values.join(", ")} };`,
      `  ${receive}method.Invoke(null, arguments);`
    );
  }
  lines.push("The first argument of Invoke is null: a static method has no instance.");
  for (const { parameter, index } of written) {
    lines.push(`After Invoke, arguments[${index}] holds the value the method left in \`${parameter.name}\`.`);
  }
  return [...lines, ...noInstance];
}

// ── Tipos que la prueba no puede nombrar ───────────────────────────────────

/**
 * Los tipos privados declarados directamente dentro de la clase, de los que usa
 * la unidad: los que nombra y los de los campos que toca. Si la ficha muestra
 * los constructores, también los que nombra su código: es ahí donde el modelo
 * los ve escritos y los toma por tipos que puede usar.
 */
function hiddenNestedTypes(unit: Unit, withConstructors: boolean): TypeDeclaration[] {
  const { code, masked, declaration } = unit;
  const inside = findTypeDeclarations(masked).filter((type) => contains(declaration.body, type.start));
  const used = new Set(usedTypeNames(unit));
  if (withConstructors) {
    for (const { extent } of findConstructors(masked, code, declaration.body, declaration.name)) {
      for (const identifier of unqualifiedIdentifiers(masked.slice(extent.start, extent.end))) {
        used.add(identifier);
      }
    }
  }
  return inside
    .filter((type) => !inside.some((other) => other !== type && contains(other.body, type.start)))
    .filter((type) => isPrivateType(type) && used.has(type.name))
    .slice(0, MAX_HIDDEN_TYPES);
}

/**
 * El recortador deja la declaración del tipo sin sus constructores, y el modelo
 * lo usó como si fuera público: listas y diccionarios de un tipo que desde la
 * prueba no existe. Va con su código, que es lo que dice cómo se arma un valor.
 */
function describeHiddenTypes(unit: Unit, hidden: readonly TypeDeclaration[]): string[] {
  const { code, masked, declaration } = unit;
  const owner = declaration.name;
  const lines: string[] = [];

  for (const type of hidden) {
    const { name, kind } = type;
    if (lines.length > 0) {
      lines.push("");
    }
    lines.push(
      `\`${name}\` is a private ${kind} declared inside \`${owner}\`: the test cannot name it.`,
      `Neither \`${name}\` nor \`${owner}.${name}\` compiles there (CS0246, CS0122), not even inside List<> or Dictionary<>, and no \`using\` fixes it.`,
      `Let \`${owner}\` create its values, or reach the type by reflection only:`,
      `  Type nested = typeof(${owner}).GetNestedType("${name}", BindingFlags.NonPublic);`
    );
    if (kind === "enum") {
      const values = masked.slice(type.body.start, type.body.end).replace(/\[[^\]]*\]/g, " ");
      const first = /[A-Za-z_]\w*/.exec(values)?.[0];
      if (first) {
        lines.push(`  object value = Enum.Parse(nested, "${first}");`);
      }
    }
    lines.push("Its declaration:", ...codeLines(code, { start: type.start, end: type.body.end + 1 }));
  }
  return lines;
}

/** Sin modificador de acceso, un tipo anidado es privado. */
function isPrivateType(type: TypeDeclaration): boolean {
  const access = type.modifiers.filter((modifier) => ACCESS_MODIFIERS.has(modifier));
  return access.length === 0 || (access.length === 1 && access[0] === "private");
}

function contains(range: SourceRange, position: number): boolean {
  return range.start <= position && position < range.end;
}

/** Si un texto nombra un tipo, sin contar un miembro con ese nombre (`x.Tipo`). */
function mentions(text: string, typeName: string): boolean {
  return new RegExp(String.raw`(?<![\w.])${escapeForRegExp(typeName)}\b`).test(text);
}

// ── Qué llama la unidad ────────────────────────────────────────────────────

function describeCalls(unit: Unit, named: NamedText[]): string[] {
  const { code, masked, declaration, method, methodName, visible } = unit;
  const isAbstract = declaration.modifiers.includes("abstract");

  const called = calledNames(masked.slice(method.start, method.end), declaration.name, methodName)
    .flatMap((name) => findMethods(masked, code, declaration.body, name))
    .slice(0, MAX_CALLED_METHODS);
  if (called.length === 0) {
    return [];
  }

  const lines = [`Methods of \`${declaration.name}\` that \`${methodName}\` calls:`];
  for (const { declaration: found, extent } of called) {
    const { signature } = found;
    named.push({ text: signature, visible });

    const sealedForTest = isAbstract && !/\b(?:virtual|abstract|override|static)\b/.test(signature);
    const lineCount = code.slice(extent.start, extent.end).split("\n").length;
    const showCode = isPrivateMember(signature) || lineCount <= SHORT_CODE_LINES;
    const note = sealedForTest ? " — not virtual: a subclass cannot override it (CS0506), and it runs as written." : "";
    lines.push(...(showCode ? codeLines(code, extent, note) : [`  ${signature}${note}`]));
  }
  return lines;
}

/**
 * Nombres que el código llama sin calificar, o con `this`, `base` o la propia
 * clase. Una llamada sobre otro objeto es de ese objeto y no cuenta.
 */
function calledNames(text: string, className: string, methodName: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/([A-Za-z_]\w*)\s*(?:<[^()<>;]*>)?\s*\(/g)) {
    const name = match[1];
    if (NOT_A_CALL.has(name) || name === methodName) {
      continue;
    }
    const before = text.slice(0, match.index ?? 0).trimEnd();
    if (before.endsWith(".")) {
      const qualifier = /([A-Za-z_]\w*)\s*$/.exec(before.slice(0, -1).trimEnd())?.[1];
      if (qualifier !== "this" && qualifier !== "base" && qualifier !== className) {
        continue;
      }
    } else if (/(?:^|\W)new$/.test(before)) {
      continue;
    }
    names.add(name);
  }
  return [...names];
}

// ── Dependencias abstractas ────────────────────────────────────────────────

function describeAbstractDependencies(
  unit: Unit,
  types: ProjectTypes,
  named: NamedText[],
  stated: Set<string>
): string[] {
  const dependencies = usedTypeNames(unit)
    .flatMap((name) => types.find(name))
    .filter(
      (type) =>
        type.kind === "class" &&
        type.modifiers.includes("abstract") &&
        (type.namespace === "" || unit.visible.has(type.namespace))
    )
    .slice(0, MAX_ABSTRACT_DEPENDENCIES);

  const lines: string[] = [];
  for (const dependency of dependencies) {
    if (lines.length > 0) {
      lines.push("");
    }
    lines.push(...describeAbstractDependency(dependency, types, named, stated));
  }
  return lines;
}

/**
 * Los tipos que usa la unidad: los que nombra, los de los campos que toca y los
 * de los parámetros de sus constructores.
 */
function usedTypeNames(unit: Unit): string[] {
  const { code, masked, declaration, method } = unit;
  const used = new Set<string>();
  const memberTypes = findMemberTypes(masked, declaration.body);

  for (const identifier of unqualifiedIdentifiers(masked.slice(method.start, method.end))) {
    used.add(identifier);
    for (const typeName of unqualifiedIdentifiers(memberTypes.get(identifier) ?? "")) {
      used.add(typeName);
    }
  }
  for (const constructor of findConstructors(masked, code, declaration.body, declaration.name)) {
    for (const identifier of unqualifiedIdentifiers(constructor.signature)) {
      used.add(identifier);
    }
  }

  used.delete(declaration.name);
  return [...used];
}

function describeAbstractDependency(
  dependency: ProjectType,
  types: ProjectTypes,
  named: NamedText[],
  stated: Set<string>
): string[] {
  const { name, namespace, body, masked, bases } = dependency;
  const members = findAbstractMembers(masked, body);
  const using = namespace === "" ? "" : ` (needs: using ${namespace};)`;
  if (namespace !== "") {
    stated.add(namespace);
  }

  const lines = [
    `\`${name}\`${using} is abstract and the method under test uses it.`,
    members.length === 0
      ? "It declares no abstract members."
      : `A subclass written in the test must override all ${members.length} of its abstract members:`,
    ...members.slice(0, MAX_ABSTRACT_MEMBERS).map((member) => `  ${member}`),
  ];
  if (members.length > MAX_ABSTRACT_MEMBERS) {
    lines.push(`  … and ${members.length - MAX_ABSTRACT_MEMBERS} more.`);
  }
  named.push({ text: members.join(" "), visible: visibleNamespaces(masked, namespace) });

  if (bases.some((base) => types.find(base).length > 0)) {
    lines.push(`Abstract members that \`${name}\` inherits are not listed: if the compiler reports one, implement exactly that one.`);
  }

  const subclasses = types.concreteSubclassesOf(name).slice(0, MAX_SUBCLASSES);
  if (subclasses.length > 0) {
    lines.push(
      `Concrete subclasses already in the project: ${subclasses
        .map((type) => (type.namespace === "" ? type.name : `${type.name} (using ${type.namespace};)`))
        .join(", ")}.`
    );
  }
  lines.push(...requiredComponentLines(dependency));
  return lines;
}

function requiredComponentLines(declaration: TypeDeclaration): string[] {
  if (declaration.requiredComponents.length === 0) {
    return [];
  }
  return [
    `\`${declaration.name}\` has [RequireComponent] for: ${declaration.requiredComponents.join(", ")}.`,
    `Unity adds a required component by itself only if it is concrete. If one is abstract (Collider2D, Collider or Renderer, for example), first add a concrete subclass of it to the GameObject (BoxCollider2D, BoxCollider, MeshRenderer): otherwise AddComponent returns null.`,
  ];
}

// ── Espacios de nombres ────────────────────────────────────────────────────

function describeNamespaces(
  unit: Unit,
  types: ProjectTypes,
  named: readonly NamedText[],
  stated: ReadonlySet<string>
): string[] {
  const byNamespace = new Map<string, Set<string>>();
  for (const { text, visible } of named) {
    for (const name of unqualifiedIdentifiers(text)) {
      if (name === unit.declaration.name) {
        continue;
      }
      const namespace = uniqueNamespace(types.find(name).filter((type) => visible.has(type.namespace)));
      if (namespace && !stated.has(namespace)) {
        byNamespace.set(namespace, (byNamespace.get(namespace) ?? new Set<string>()).add(name));
      }
    }
  }
  if (byNamespace.size === 0) {
    return [];
  }
  return [
    "Other project types named above need these using lines if the test writes them:",
    ...[...byNamespace].map(([namespace, names]) => `  using ${namespace}; // ${[...names].join(", ")}`),
  ];
}

// ── Utilidades ─────────────────────────────────────────────────────────────

function unqualifiedIdentifiers(text: string): string[] {
  return text.match(UNQUALIFIED_IDENTIFIER) ?? [];
}

/** En C#, un miembro sin modificador de acceso es privado. */
function isPrivateMember(signature: string): boolean {
  return !/\b(?:public|protected|internal)\b/.test(signature);
}

/** El código de un miembro sin su sangría común. La nota va junto a su firma. */
function codeLines(code: string, extent: SourceRange, note = ""): string[] {
  const lines = code.slice(extent.start, extent.end).split(/\r?\n/);
  const base = lines.length > 1 ? leadingSpace(lines[lines.length - 1]) : 0;
  const shown = lines
    .slice(0, MAX_CODE_LINES)
    .map((line, index) => `  ${index === 0 ? `${line}${note}` : line.slice(Math.min(base, leadingSpace(line)))}`.trimEnd());
  if (lines.length > MAX_CODE_LINES) {
    shown.push(`  … (${lines.length - MAX_CODE_LINES} more lines)`);
  }
  return shown;
}

function leadingSpace(line: string): number {
  return /^[ \t]*/.exec(line)?.[0].length ?? 0;
}
