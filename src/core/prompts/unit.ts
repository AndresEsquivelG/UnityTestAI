/**
 * How the unit under test is named in the prompts and in the events.
 *
 * The templates say `<unit>` where they used to say «`<method-name>` in class
 * `<class-name>`», and `<unit-scope>` where they said «class `<class-name>`».
 * The core fills them in: with a class, the same text as before comes out,
 * letter by letter; without a class, it says so, so that no agent looks for a
 * class that does not exist.
 */

/**
 * Lo que va en `<class-name>` sin clase. Ninguna plantilla ni ningún perfil
 * debería pedirlo en ese caso; si uno lo pide, el modelo lee que no hay clase
 * en lugar de un hueco.
 */
export const NO_CLASS = "(no class)";

/** Los marcadores de la unidad, con su valor, en el orden en que se sustituyen. */
export function unitPlaceholders(methodName: string, className: string | null): Record<string, string> {
  return {
    "<unit>":
      className === null
        ? `\`${methodName}\` (a function declared at module level, outside any class)`
        : `\`${methodName}\` in class \`${className}\``,
    "<unit-scope>":
      className === null ? `the module that declares \`${methodName}\`` : `class \`${className}\``,
    "<method-name>": methodName,
    "<class-name>": className ?? NO_CLASS,
  };
}

/** `Clase.método`, o solo el nombre de una función sin clase. */
export function unitLabel(className: string | null, methodName: string): string {
  return className === null ? methodName : `${className}.${methodName}`;
}
