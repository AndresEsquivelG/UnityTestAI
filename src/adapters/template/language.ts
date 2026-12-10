/**
 * Reading the language: where classes and methods are declared.
 *
 * This is the only part of the scaffold that understands syntax. OP-05 uses it
 * (to locate the method) and so does OP-07 (to find the file that declares a
 * class). A full parser is not needed: it is enough to recognize declarations
 * line by line and not confuse them with comments, strings or calls.
 *
 * The sample language is written like this:
 *
 *     import Logger
 *
 *     class Calculator {
 *       function add(a, b) {       // a method: inside a class
 *         return a + b
 *       }
 *     }
 *
 *     function helper(x) { ... }   // a free function: outside every class
 *
 * Braces open and close blocks, `//` comments to the end of the line and
 * strings go between double quotes.
 */

// TODO-2: how a class and a method are declared in your language.
//
// Change the expressions below. The first group of each must be the name.
// Three things that are easy to forget:
//
//   · Modifiers in front (export, public, static, async…): allow them.
//   · If a method is recognized only by the shape `name(...) {`, as in
//     TypeScript or Java, `if (x) {` and `while (x) {` have the same shape:
//     exclude those words, for example with `(?!(?:if|for|while|switch|catch)\b)`
//     in front of the name.
//   · Strings: if your language also uses single quotes or backticks, add them
//     to `STRING_LITERAL`, or a brace inside a string throws the count off.
//
// If your language does not use braces for blocks but indentation, like
// Python, change `scanDeclarations` too: instead of counting braces, compare
// each line's indentation with that of the open class.

/** A line that declares a class. Group 1: the name. */
const CLASS_DECLARATION = /^\s*class\s+([A-Za-z_]\w*)\b/;

/**
 * A line that declares a method or a function. Group 1: the name.
 *
 * It must require what tells a declaration apart from a call: here, the word
 * `function` in front. In Java it would be the return type in front of the
 * name; in C#, the same plus the modifiers.
 */
const METHOD_DECLARATION = /^\s*function\s+([A-Za-z_]\w*)\s*\(/;

/** Line comment. E.g. "//" in C# and Java, "#" in Python. */
const LINE_COMMENT = "//";

/** A string between quotes, to blank it out before looking for declarations. */
const STRING_LITERAL = /"(?:[^"\\]|\\.)*"/g;

// ── What follows works the same for any language with braces ─────────────────

export interface MethodDeclaration {
  /** The class that declares it, or `null` if it is outside every class. */
  readonly className: string | null;
  readonly name: string;
  /** Line and column of the declaration, 1-based. */
  readonly line: number;
  readonly column: number;
  /** The declaration line, as it is in the file, without the trailing brace. */
  readonly signature: string;
}

export interface Declarations {
  readonly classes: readonly string[];
  readonly methods: readonly MethodDeclaration[];
}

/**
 * The classes and methods a file declares.
 *
 * A method counts if it is directly inside a class or outside all of them. A
 * function declared inside another one is local and does not count.
 */
export function scanDeclarations(content: string): Declarations {
  const classes: string[] = [];
  const methods: MethodDeclaration[] = [];
  /**
   * Open classes and methods, from the outermost to the innermost. `bodyDepth`
   * is the brace depth inside its body. A block with `started: false` is still
   * waiting for its brace, which may come on the next line.
   */
  const open: Block[] = [];
  let depth = 0;

  content.split(/\r?\n/).forEach((raw, index) => {
    const line = maskCommentsAndStrings(raw);
    const started = open.filter((block) => block.started);
    const innermost = started[started.length - 1];
    const insideMethod = started.some((block) => block.kind === "method");

    const declaredClass = insideMethod ? null : CLASS_DECLARATION.exec(line);
    const declaredMethod = METHOD_DECLARATION.exec(line);

    if (declaredMethod && !insideMethod) {
      const directlyInClass =
        innermost !== undefined && innermost.kind === "class" && depth === innermost.bodyDepth;
      if (directlyInClass || depth === 0) {
        methods.push({
          className: directlyInClass ? innermost.name : null,
          name: declaredMethod[1],
          line: index + 1,
          column: declaredMethod[0].length - declaredMethod[0].trimStart().length + 1,
          signature: raw.trim().replace(/\s*\{\s*$/, ""),
        });
      }
    }

    // A block that has been waiting for its brace since an earlier line:
    // either it opens it now, or it had none (a method without a body, for
    // example) and is dropped.
    const waiting = open.filter((block) => !block.started);
    if (line.trim().length > 0) {
      for (const block of waiting) {
        block.started = depth + count(line, "{") - count(line, "}") >= block.bodyDepth;
        if (!block.started) {
          open.splice(open.indexOf(block), 1);
        }
      }
    }

    const declared = declaredClass
      ? { kind: "class" as const, name: declaredClass[1] }
      : declaredMethod
        ? { kind: "method" as const, name: declaredMethod[1] }
        : undefined;
    if (declaredClass) {
      classes.push(declaredClass[1]);
    }
    if (declared) {
      open.push({ ...declared, bodyDepth: depth + 1, started: false });
    }

    depth = Math.max(0, depth + count(line, "{") - count(line, "}"));

    // The block declared on this line starts if its brace is on this line too.
    const last = open[open.length - 1];
    if (declared && last && !last.started && depth >= last.bodyDepth) {
      last.started = true;
    }

    // Close the blocks left outside the current depth.
    while (open.length > 0) {
      const top = open[open.length - 1];
      if (!top.started || depth >= top.bodyDepth) {
        break;
      }
      open.pop();
    }
  });

  return { classes, methods };
}

interface Block {
  readonly kind: "class" | "method";
  readonly name: string;
  readonly bodyDepth: number;
  started: boolean;
}

/** Blanks out strings and cuts the comment, without moving the columns. */
function maskCommentsAndStrings(line: string): string {
  const withoutStrings = line.replace(STRING_LITERAL, (literal) => `"${" ".repeat(literal.length - 2)}"`);
  const comment = withoutStrings.indexOf(LINE_COMMENT);
  return comment === -1 ? withoutStrings : withoutStrings.slice(0, comment);
}

function count(text: string, character: string): number {
  return text.split(character).length - 1;
}
