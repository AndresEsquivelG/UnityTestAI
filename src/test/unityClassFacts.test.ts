import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { describeUnityUnit } from "../adapters/unity/classFacts";
import {
  findAbstractMembers,
  findConstructors,
  findEnclosingNamespace,
  findMemberTypes,
  findTypeDeclarations,
  maskCommentsAndStrings,
} from "../adapters/unity/csharpSource";
import type { ProjectModel, SymbolCandidate } from "../core/contracts";

/**
 * Ficha de la clase en Unity (OP-18). El caso que la originó es
 * `NodeReader.GetAreaIdFromIndexes`, de SanAndreasUnity: el recortador quitó el
 * espacio de nombres, ningún agente lo vio y la prueba no compiló.
 */

/** La posición de `text`, como la devolvería OP-05. */
function locationOf(code: string, text: string): SymbolCandidate {
  const before = code.slice(0, code.indexOf(text)).split("\n");
  return {
    filePath: "Assets/Scripts/Archivo.cs",
    line: before.length,
    column: before[before.length - 1].length + 1,
    signature: text,
  };
}

function namespaceAt(code: string, text: string): string {
  const { line, column } = locationOf(code, text);
  return findEnclosingNamespace(maskCommentsAndStrings(code), line, column);
}

const NODE_FILE = [
  "using System;",
  "using UGameCore.Utilities;",
  "using UnityEngine;",
  "",
  "namespace SanAndreasUnity.Importing.Paths",
  "{",
  "    public static class NodeReader",
  "    {",
  "        public static int GetAreaIdFromIndexes(Vector2Int areaIndexes)",
  "        {",
  "            return areaIndexes.y * 8 + areaIndexes.x;",
  "        }",
  "    }",
  "}",
].join("\n");

const TARGET = { className: "NodeReader", methodName: "GetAreaIdFromIndexes" };

describe("ficha de la clase en Unity (OP-18)", () => {
  describe("espacio de nombres que envuelve una posición", () => {
    it("lee uno compuesto", () => {
      assert.equal(namespaceAt(NODE_FILE, "GetAreaIdFromIndexes"), "SanAndreasUnity.Importing.Paths");
    });

    it("une los anidados", () => {
      const code = "namespace A\n{\n  namespace B.C\n  {\n    class D { void M() { } }\n  }\n}\n";
      assert.equal(namespaceAt(code, "M()"), "A.B.C");
    });

    it("con dos en el archivo, elige el que envuelve la posición", () => {
      const code = "namespace A\n{\n  class X { void M() { } }\n}\nnamespace B\n{\n  class Y { void N() { } }\n}\n";
      assert.equal(namespaceAt(code, "M()"), "A");
      assert.equal(namespaceAt(code, "N()"), "B");
    });

    it("funciona con todo en una sola línea", () => {
      assert.equal(namespaceAt("namespace A { class B { void M() { } } }", "M()"), "A");
    });

    it("una posición fuera de todo bloque no tiene espacio de nombres", () => {
      const code = "namespace A\n{\n  class X { }\n}\nclass Y { void M() { } }\n";
      assert.equal(namespaceAt(code, "M()"), "");
    });

    it("no se confunde con uno escrito en un comentario", () => {
      const code = "// namespace Viejo {\nclass X { void M() { } }\n// }\n";
      assert.equal(namespaceAt(code, "M()"), "");
    });

    it("no se confunde con uno escrito en una cadena", () => {
      const code = 'class X { string a = "namespace Texto {"; void M() { } string b = "}"; }';
      assert.equal(namespaceAt(code, "M()"), "");
    });

    it("cuenta bien las líneas de un archivo con saltos de Windows", () => {
      assert.equal(
        namespaceAt(NODE_FILE.replace(/\n/g, "\r\n"), "GetAreaIdFromIndexes"),
        "SanAndreasUnity.Importing.Paths"
      );
    });
  });

  describe("texto de la ficha", () => {
    it("da el espacio de nombres y la línea que necesita la prueba", () => {
      const facts = describeUnityUnit(NODE_FILE, TARGET, locationOf(NODE_FILE, "GetAreaIdFromIndexes"));

      assert.match(facts, /`NodeReader` is declared inside `namespace SanAndreasUnity\.Importing\.Paths \{ \}`\./);
      assert.match(facts, /^The test file needs: using SanAndreasUnity\.Importing\.Paths;$/m);
      assert.match(facts, /GetType\("NodeReader"\) finds nothing/);
    });

    it("no copia los demás using del archivo, que pueden volver ambiguo un nombre", () => {
      const facts = describeUnityUnit(NODE_FILE, TARGET, locationOf(NODE_FILE, "GetAreaIdFromIndexes"));
      assert.ok(!facts.includes("UGameCore.Utilities"));
    });

    it("un componente sin espacio de nombres no tiene ficha, y su prompt no cambia", () => {
      const code = [
        "using UnityEngine;",
        "",
        "public class ShapesManager : MonoBehaviour",
        "{",
        "    private int score;",
        "    public void IncreaseScore(int amount) { score += amount; }",
        "    private void ShowScore() { }",
        "}",
      ].join("\n");

      for (const methodName of ["IncreaseScore", "ShowScore"]) {
        const target = { className: "ShapesManager", methodName };
        assert.equal(describeUnityUnit(code, target, locationOf(code, `${methodName}(`)), "");
      }
    });

    it("una clase estática sin espacio de nombres solo dice cómo se usa (MatchThreeGame)", () => {
      const code = [
        "using UnityEngine;",
        "",
        "public static class Utilities",
        "{",
        "    public static bool AreVerticalOrHorizontalNeighbors(Shape s1, Shape s2) { return true; }",
        "}",
      ].join("\n");
      const target = { className: "Utilities", methodName: "AreVerticalOrHorizontalNeighbors" };
      const facts = describeUnityUnit(code, target, locationOf(code, target.methodName));

      assert.match(facts, /`Utilities` is a static class/);
      assert.ok(!facts.includes("namespace"));
    });

    it("un espacio de nombres escrito en un comentario no genera ficha", () => {
      const code = "// namespace Viejo {\nclass X : MonoBehaviour { void M() { } }\n// }\n";
      const target = { className: "X", methodName: "M" };

      assert.equal(describeUnityUnit(code, target, locationOf(code, "M()")), "");
    });

    it("sin clase no hay nada que decir", () => {
      const target = { className: null, methodName: "GetAreaIdFromIndexes" };
      assert.equal(describeUnityUnit(NODE_FILE, target, locationOf(NODE_FILE, target.methodName)), "");
    });

    it("un componente sin más que su espacio de nombres no agrega detalles", () => {
      const code = "namespace Juego\n{\n    public class Enemigo : MonoBehaviour\n    {\n        public int Vida() { return 1; }\n    }\n}\n";
      const facts = describeUnityUnit(code, { className: "Enemigo", methodName: "Vida" }, locationOf(code, "Vida()"));

      assert.match(facts, /The test file needs: using Juego;/);
      assert.ok(!facts.includes("These facts are exact"));
    });

    it("pone la ficha por encima de la lista del analizador, como en Java y Python", () => {
      const facts = describeUnityUnit(NODE_FILE, TARGET, locationOf(NODE_FILE, "GetAreaIdFromIndexes"));
      assert.match(
        facts,
        /^These facts are exact\. Where anything else in this prompt disagrees with them — the PRE-FLIGHT CHECKLIST, the code analysis or a sliced context — follow these facts\.$/m
      );
    });
  });

  describe("clase abstracta bajo prueba (ItemBase.GetUnityVec3)", () => {
    const ITEM_FILE = [
      "using System.IO;",
      "namespace SanAndreasUnity.Importing.Items",
      "{",
      "    public abstract class ItemBase",
      "    {",
      "        private readonly string[] _parts;",
      "",
      "        protected ItemBase(string line, bool commaSeparated = true)",
      "        {",
      "            _parts = line.Split(',');",
      "        }",
      "",
      "        protected ItemBase(BinaryReader reader)",
      "        {",
      "        }",
      "",
      "        public float GetSingle(int index)",
      "        {",
      "            return float.Parse(_parts[index]);",
      "        }",
      "",
      "        public UnityEngine.Vector3 GetUnityVec3(ref int index, bool invertYAndZ)",
      "        {",
      "            float x = GetSingle(index++);",
      "            return new UnityEngine.Vector3(x, x, x);",
      "        }",
      "    }",
      "}",
    ].join("\n");
    const target = { className: "ItemBase", methodName: "GetUnityVec3" };
    const facts = () => describeUnityUnit(ITEM_FILE, target, locationOf(ITEM_FILE, "GetUnityVec3"));

    it("dice que es abstracta y que no hay nada que sobrescribir", () => {
      assert.match(facts(), /`ItemBase` is abstract: `new ItemBase\(\.\.\.\)` does not compile/);
      assert.match(facts(), /It declares no abstract members: the subclass has nothing to override\./);
    });

    it("da los constructores que la subclase tiene que llamar, con su código", () => {
      assert.match(facts(), /the subclass must call one of them with `: base\(\.\.\.\)`/);
      assert.match(facts(), /protected ItemBase\(string line, bool commaSeparated = true\)/);
      assert.match(facts(), /protected ItemBase\(BinaryReader reader\)/);
      assert.match(facts(), /_parts = line\.Split\(','\);/);
    });

    it("avisa que lo que llama no se puede sobrescribir, que es el CS0506", () => {
      assert.match(
        facts(),
        /public float GetSingle\(int index\) — not virtual: a subclass cannot override it \(CS0506\)/
      );
      assert.match(facts(), /return float\.Parse\(_parts\[index\]\);/);
    });

    it("no lista la llamada a un constructor como un método", () => {
      assert.ok(!facts().includes("Vector3 Vector3"));
    });

    it("no repite la firma encima de su propio código", () => {
      assert.equal(facts().split("public float GetSingle(int index)").length - 1, 1);
    });
  });

  describe("otras formas de crear la clase", () => {
    it("con constructores privados, muestra las fábricas estáticas", () => {
      const code = [
        "namespace A",
        "{",
        "    public class Archivo",
        "    {",
        "        private Archivo(System.IO.Stream s) { }",
        "        static Archivo() { }",
        "        public static Archivo Abrir(string ruta) { return null; }",
        "        public string Nombre(int i) { return null; }",
        "    }",
        "}",
      ].join("\n");
      const facts = describeUnityUnit(code, { className: "Archivo", methodName: "Nombre" }, locationOf(code, "Nombre(int"));

      assert.match(facts, /All constructors of `Archivo` are private/);
      assert.match(facts, /public static Archivo Abrir\(string ruta\)/);
      assert.ok(!facts.includes("static Archivo()"));
    });

    it("una clase sin espacio de nombres también tiene ficha si hay algo que decir", () => {
      const code = "public abstract class X\n{\n    public int M() { return 1; }\n}\n";
      const facts = describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()"));

      assert.match(facts, /`X` is abstract/);
      assert.ok(!facts.includes("namespace"));
    });

    it("muestra el código de un auxiliar privado, y la firma sola de uno público largo", () => {
      const largo = Array.from({ length: 15 }, (_, i) => `        int v${i} = ${i};`).join("\n");
      const code = [
        "public class X",
        "{",
        "    int Ayudante() { return 2; }",
        "    public void Largo()",
        "    {",
        largo,
        "    }",
        "    public int M() { Largo(); otro.Ayudante2(); return Ayudante(); }",
        "}",
      ].join("\n");
      const facts = describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()"));

      assert.match(facts, /int Ayudante\(\) \{ return 2; \}/);
      assert.match(facts, /public void Largo\(\)/);
      assert.ok(!facts.includes("int v14"));
      assert.ok(!facts.includes("Ayudante2"));
    });
  });

  describe("dependencia abstracta (Eye.SetupPupil)", () => {
    const EYE = [
      "using RedRunner.Characters;",
      "namespace RedRunner.Enemies",
      "{",
      "    public class Eye : MonoBehaviour",
      "    {",
      "        [SerializeField]",
      "        protected Character m_LatestCharacter;",
      "        protected virtual void SetupPupil()",
      "        {",
      "            if (m_LatestCharacter != null) { var dead = m_LatestCharacter.IsDead; }",
      "        }",
      "    }",
      "}",
    ].join("\n");
    const CHARACTER = [
      "using Otro;",
      "namespace RedRunner.Characters",
      "{",
      "    [RequireComponent(typeof(Rigidbody2D))]",
      "    [RequireComponent(typeof(Collider2D))]",
      "    public abstract class Character : MonoBehaviour",
      "    {",
      "        public delegate void DeadHandler();",
      "        #pragma warning disable 0067",
      "        public virtual event DeadHandler OnDead;",
      "        #pragma warning restore 0067",
      "        public abstract float MaxRunSpeed { get; }",
      "        public abstract string[] Actions { get; }",
      "        public abstract Skeleton Skeleton { get; }",
      "        public abstract void Die(bool blood);",
      "        public virtual bool IsDead { get; set; }",
      "    }",
      "}",
    ].join("\n");
    const RED = "namespace RedRunner.Characters\n{\n    public class RedCharacter : Character { }\n}\n";
    const SKELETON = "namespace RedRunner\n{\n    public class Skeleton : MonoBehaviour { }\n}\n";

    let root: string;
    const proyecto = (archivos: Record<string, string>): ProjectModel => {
      for (const [relativo, contenido] of Object.entries(archivos)) {
        const destino = path.join(root, relativo);
        fs.mkdirSync(path.dirname(destino), { recursive: true });
        fs.writeFileSync(destino, contenido, "utf8");
      }
      return {
        rootPath: root,
        ecosystemId: "unity",
        sourceRoots: [{ relativePath: "Assets", kind: "main" }],
        sources: Object.keys(archivos).map((relativePath) => ({
          relativePath,
          name: path.basename(relativePath),
          sourceRoot: "main" as const,
        })),
      } as ProjectModel;
    };
    const TODOS = {
      "Assets/Eye.cs": EYE,
      "Assets/Character.cs": CHARACTER,
      "Assets/RedCharacter.cs": RED,
      "Assets/Skeleton.cs": SKELETON,
    };
    const fichaDe = (archivos: Record<string, string>) =>
      describeUnityUnit(
        EYE,
        { className: "Eye", methodName: "SetupPupil" },
        locationOf(EYE, "SetupPupil"),
        proyecto(archivos)
      );

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "utia-ficha-"));
    });
    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    it("encuentra la dependencia por el tipo del campo que usa el método", () => {
      assert.match(fichaDe(TODOS), /`Character` \(needs: using RedRunner\.Characters;\) is abstract/);
    });

    it("lista todos sus miembros abstractos, sin los preprocesadores ni lo que no es abstracto", () => {
      const facts = fichaDe(TODOS);
      assert.match(facts, /must override all 4 of its abstract members:/);
      assert.match(facts, /^ {2}public abstract float MaxRunSpeed \{ get; \}$/m);
      assert.match(facts, /^ {2}public abstract string\[\] Actions \{ get; \}$/m);
      assert.match(facts, /^ {2}public abstract void Die\(bool blood\);$/m);
      assert.ok(!facts.includes("#pragma"));
      assert.ok(!facts.includes("IsDead"));
    });

    it("nombra las clases concretas que ya existen", () => {
      assert.match(fichaDe(TODOS), /Concrete subclasses already in the project: RedCharacter \(using RedRunner\.Characters;\)\./);
    });

    it("da el using de un tipo que aparece en esas firmas", () => {
      assert.match(fichaDe(TODOS), /^ {2}using RedRunner; \/\/ Skeleton$/m);
    });

    it("no sugiere el using de un nombre repetido en dos espacios de nombres", () => {
      const facts = fichaDe({
        ...TODOS,
        "Assets/Otro.cs": "namespace Otro\n{\n    public class Skeleton { }\n}\n",
      });
      assert.ok(!facts.includes("using RedRunner; //"));
      assert.ok(!facts.includes("using Otro;"));
    });

    it("no toma por tipo a un nombre de otro espacio que ese archivo no ve", () => {
      const facts = fichaDe({
        ...TODOS,
        "Assets/Actions.cs": "namespace Terreno\n{\n    public class Actions { }\n}\n",
      });
      assert.ok(!facts.includes("using Terreno;"));
    });

    it("no toma una dependencia abstracta de un espacio que la unidad no ve", () => {
      const facts = describeUnityUnit(
        EYE,
        { className: "Eye", methodName: "SetupPupil" },
        locationOf(EYE, "SetupPupil"),
        proyecto({
          "Assets/Eye.cs": EYE,
          "Assets/Character.cs": CHARACTER.replace("RedRunner.Characters", "OtroJuego.Personajes"),
        })
      );
      assert.ok(!facts.includes("is abstract"));
    });

    it("explica RequireComponent, con la advertencia de los tipos abstractos", () => {
      const facts = fichaDe(TODOS);
      assert.match(facts, /`Character` has \[RequireComponent\] for: Rigidbody2D, Collider2D\./);
      assert.match(facts, /first add a concrete subclass of it to the GameObject/);
    });

    it("sin la clase abstracta en el proyecto no inventa nada", () => {
      const facts = fichaDe({ "Assets/Eye.cs": EYE });
      assert.ok(!facts.includes("is abstract"));
    });

    it("no toma en cuenta el código de terceros", () => {
      const facts = fichaDe({
        "Assets/Eye.cs": EYE,
        "Assets/Plugins/Character.cs": CHARACTER,
      });
      assert.ok(!facts.includes("is abstract"));
    });
  });

  /**
   * Los cuatro casos que la ronda de qwen del 2026-11-10 mostró sin cubrir: el
   * perfil nació para un `MonoBehaviour`, y de los 20 métodos de SanAndreasUnity
   * ninguno lo es.
   */
  describe("clase que no es un componente", () => {
    let root: string;
    const proyecto = (archivos: Record<string, string>): ProjectModel => {
      for (const [relativo, contenido] of Object.entries(archivos)) {
        const destino = path.join(root, relativo);
        fs.mkdirSync(path.dirname(destino), { recursive: true });
        fs.writeFileSync(destino, contenido, "utf8");
      }
      return {
        rootPath: root,
        ecosystemId: "unity",
        sourceRoots: [{ relativePath: "Assets", kind: "main" }],
        sources: Object.keys(archivos).map((relativePath) => ({
          relativePath,
          name: path.basename(relativePath),
          sourceRoot: "main" as const,
        })),
      } as ProjectModel;
    };
    /** La ficha de `X.M` con la clase declarada como diga `cabecera`. */
    const fichaDeX = (cabecera: string, otros: Record<string, string> = {}, conProyecto = true) => {
      const code = `namespace A\n{\n    ${cabecera}\n    {\n        public int M() { return 1; }\n    }\n}\n`;
      return describeUnityUnit(
        code,
        { className: "X", methodName: "M" },
        locationOf(code, "M()"),
        conProyecto ? proyecto({ "Assets/X.cs": code, ...otros }) : undefined
      );
    };
    const NO_ES_COMPONENTE = /`X` is not a Unity component/;

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "utia-creacion-"));
    });
    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    it("de una clase estática dice que no tiene instancias y qué no compila (CS0723)", () => {
      const facts = describeUnityUnit(NODE_FILE, TARGET, locationOf(NODE_FILE, "GetAreaIdFromIndexes"));

      assert.match(facts, /`NodeReader` is a static class: it has no instances/);
      assert.match(facts, /a field or variable of type `NodeReader` \(CS0723\)/);
      assert.match(facts, /`new NodeReader\(\)` \(CS0712\)/);
      assert.match(facts, /`AddComponent<NodeReader>\(\)` \(CS0718\)/);
      assert.ok(!facts.includes("is not a Unity component"));
    });

    it("una clase sin base se crea con new, nunca con AddComponent (CS0311)", () => {
      const facts = fichaDeX("public class X");

      assert.match(facts, /`X` is not a Unity component: create it with `new X\(\)`\./);
      assert.match(facts, /`AddComponent<X>\(\)` does not compile \(CS0311\)/);
      assert.match(facts, /needs no GameObject/);
    });

    it("si declara un constructor, el new lleva argumentos", () => {
      const code = "namespace A\n{\n    public class X\n    {\n        public X(int lado) { }\n        public int M() { return 1; }\n    }\n}\n";
      const facts = describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()"));

      assert.match(facts, /create it with `new X\(\.\.\.\)`\./);
    });

    it("de una abstracta dice que es la subclase la que se crea con new (ItemBase)", () => {
      const facts = fichaDeX("public abstract class X");

      assert.match(facts, /`X` is abstract/);
      assert.match(facts, /`X` is not a Unity component: create that subclass with `new`\./);
      assert.match(facts, /`AddComponent<\.\.\.>\(\)` does not compile for it \(CS0311\)/);
    });

    it("con constructores privados no manda a usar new (ImageArchive)", () => {
      const code = [
        "namespace A",
        "{",
        "    public class X",
        "    {",
        "        private X(int semilla) { }",
        "        public static X Abrir(int semilla) { return new X(semilla); }",
        "        public int M() { return 1; }",
        "    }",
        "}",
      ].join("\n");
      const facts = describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()"));

      assert.match(facts, /`X` is not a Unity component: `AddComponent<X>\(\)` does not compile \(CS0311\)/);
      assert.ok(!facts.includes("create it with `new X"));
      assert.match(facts, /All constructors of `X` are private/);
    });

    it("un struct tampoco es un componente", () => {
      assert.match(fichaDeX("public struct X"), /`X` is a struct, not a Unity component: create it with `new X\(\)`\./);
    });

    it("de un componente no dice nada", () => {
      assert.doesNotMatch(fichaDeX("public class X : MonoBehaviour"), NO_ES_COMPONENTE);
    });

    it("sigue la herencia dentro del proyecto hasta el componente, y entonces calla", () => {
      const facts = fichaDeX("public class X : Base", {
        "Assets/Base.cs": "namespace A\n{\n    public class Base : Raiz { }\n}\n",
        "Assets/Raiz.cs": "namespace A\n{\n    public class Raiz : MonoBehaviour { }\n}\n",
      });
      assert.doesNotMatch(facts, NO_ES_COMPONENTE);
    });

    it("sigue la herencia dentro del proyecto hasta una clase sin base, y lo dice", () => {
      const facts = fichaDeX("public class X : Base<int>", {
        "Assets/Base.cs": "namespace A\n{\n    public class Base<T> : Raiz { }\n}\n",
        "Assets/Raiz.cs": "namespace A\n{\n    public abstract class Raiz { }\n}\n",
      });
      assert.match(facts, NO_ES_COMPONENTE);
    });

    it("con una base que el proyecto no declara, calla: puede ser un componente de un paquete", () => {
      assert.doesNotMatch(fichaDeX("public class X : NetworkBehaviour"), NO_ES_COMPONENTE);
      assert.doesNotMatch(fichaDeX("public class X : IK"), NO_ES_COMPONENTE);
      assert.doesNotMatch(fichaDeX("public class X : ScriptableObject"), NO_ES_COMPONENTE);
    });

    it("sin el proyecto no puede seguir la herencia, y calla", () => {
      assert.doesNotMatch(fichaDeX("public class X : Base", {}, false), NO_ES_COMPONENTE);
    });

    it("una interfaz del proyecto como primera base no es una clase base (IArchive)", () => {
      const facts = fichaDeX("public class X : IArchivo, IDisposable", {
        "Assets/IArchivo.cs": "namespace A\n{\n    public interface IArchivo { }\n}\n",
      });
      assert.match(facts, NO_ES_COMPONENTE);
    });

    it("una base conocida de .NET no la vuelve componente (DecodingBinaryReader)", () => {
      assert.match(fichaDeX("public class X : BinaryReader"), NO_ES_COMPONENTE);
      assert.match(fichaDeX("public class X : IEquatable<X>"), NO_ES_COMPONENTE);
    });

    it("un nombre de .NET que el proyecto declara como componente no engaña", () => {
      const facts = fichaDeX("public class X : Stream", {
        "Assets/Stream.cs": "namespace A\n{\n    public class Stream : MonoBehaviour { }\n}\n",
      });
      assert.doesNotMatch(facts, NO_ES_COMPONENTE);
    });

    it("una clase parcial solo se da por normal si ninguna de sus partes hereda", () => {
      const otraParte = (base: string) => ({
        "Assets/X.Otra.cs": `namespace A\n{\n    public partial class X${base} { }\n}\n`,
      });

      assert.doesNotMatch(fichaDeX("public partial class X", otraParte(" : MonoBehaviour")), NO_ES_COMPONENTE);
      assert.match(fichaDeX("public partial class X", otraParte("")), NO_ES_COMPONENTE);
      assert.doesNotMatch(fichaDeX("public partial class X", {}, false), NO_ES_COMPONENTE);
    });
  });

  describe("método estático bajo prueba", () => {
    /** La ficha de `M`, declarado como diga `metodo` dentro de una clase que diga `cabecera`. */
    const fichaDe = (metodo: string, cabecera = "public static class X", extra = "") => {
      const code = `namespace A\n{\n    ${cabecera}\n    {\n${extra}        ${metodo}\n    }\n}\n`;
      return describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M("));
    };

    it("de uno público dice cómo se llama", () => {
      const facts = describeUnityUnit(NODE_FILE, TARGET, locationOf(NODE_FILE, "GetAreaIdFromIndexes"));
      assert.match(facts, /`GetAreaIdFromIndexes` is static: call it as `NodeReader\.GetAreaIdFromIndexes\(\.\.\.\)`\./);
    });

    it("de uno privado da la reflexión con BindingFlags.Static y el Invoke con null", () => {
      const facts = fichaDe("private static int M(float position, bool clamp) { return 0; }");

      assert.match(facts, /`M` is private and static: the test reaches it only by reflection/);
      assert.match(facts, /With BindingFlags\.Instance, GetMethod returns null/);
      assert.match(facts, /MethodInfo method = typeof\(X\)\.GetMethod\("M",$/m);
      assert.match(facts, /^\s+BindingFlags\.NonPublic \| BindingFlags\.Static, null,$/m);
      assert.match(facts, /^\s+new Type\[\] \{ typeof\(float\), typeof\(bool\) \}, null\);$/m);
      assert.match(facts, /^\s+int result = \(int\)method\.Invoke\(null, new object\[\] \{ position, clamp \}\);$/m);
      assert.ok(!facts.includes("call it as"));
    });

    it("sin modificador de acceso también es privado", () => {
      assert.match(fichaDe("static int M(int a) { return a; }"), /`M` is private and static/);
    });

    it("de uno interno o protegido dice lo que es, y usa la misma reflexión", () => {
      const facts = fichaDe("internal static int M(int a) { return a; }");
      assert.match(facts, /`M` is internal and static/);
      assert.match(facts, /BindingFlags\.NonPublic \| BindingFlags\.Static/);
    });

    it("escribe bien un arreglo, un ref y un valor por omisión, y no asigna un void", () => {
      const facts = fichaDe("private static void M(byte[] datos, ref int total, bool invertir = false) { }");

      assert.match(facts, /new Type\[\] \{ typeof\(byte\[\]\), typeof\(int\)\.MakeByRefType\(\), typeof\(bool\) \}, null\);/);
      assert.match(facts, /^\s+object\[\] arguments = new object\[\] \{ datos, total, invertir \};$/m);
      assert.match(facts, /^\s+method\.Invoke\(null, arguments\);$/m);
      assert.match(facts, /arguments\[1\]/);
      assert.ok(!facts.includes("result ="));
    });

    it("sin parámetros usa Type.EmptyTypes", () => {
      const facts = fichaDe("private static string M() { return null; }");

      assert.match(facts, /Type\.EmptyTypes, null\);/);
      assert.match(facts, /string result = \(string\)method\.Invoke\(null, null\);/);
    });

    it("lee un tipo genérico con comas sin partirlo", () => {
      const facts = fichaDe("private static int M(Dictionary<string, int> mapa, IList<int> lista) { return 0; }");
      assert.match(facts, /new Type\[\] \{ typeof\(Dictionary<string, int>\), typeof\(IList<int>\) \}, null\);/);
    });

    it("si un parámetro no se puede leer, no inventa el fragmento", () => {
      const facts = fichaDe("private static int M((int, int) par) { return 0; }");

      assert.match(facts, /`M` is private and static/);
      assert.match(facts, /BindingFlags\.NonPublic \| BindingFlags\.Static/);
      assert.ok(!facts.includes("new Type[]"));
      assert.ok(!facts.includes("MethodInfo method"));
    });

    it("en una clase con constructores no muestra cómo crearla: no hace falta (TextureDictionary)", () => {
      const facts = fichaDe(
        "private static byte[] M(byte[] datos) { return datos; }",
        "public class X",
        "        private X(int semilla) { }\n        public static X Abrir(string nombre) { return null; }\n"
      );

      assert.match(facts, /It needs no instance of `X`: do not create one\./);
      assert.ok(!facts.includes("Constructors of"));
      assert.ok(!facts.includes("Abrir"));
      assert.ok(!facts.includes("is not a Unity component"));
    });

    it("si recibe la propia clase, sí muestra cómo crearla", () => {
      const facts = fichaDe(
        "public static bool M(X a, X b) { return a == b; }",
        "public class X",
        "        public X(int lado) { }\n"
      );

      assert.match(facts, /Constructors of `X`:/);
      assert.ok(!facts.includes("needs no instance"));
    });

    it("de un método privado de instancia no dice nada: la plantilla ya lo cubre", () => {
      const code = "public class X : MonoBehaviour\n{\n    private int M() { return 1; }\n}\n";
      assert.equal(describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()")), "");
    });
  });

  describe("tipo anidado privado (ImageArchive.GetFileName)", () => {
    const fichaDe = (anidado: string, campo: string, cuerpo: string) => {
      const code = [
        "namespace A",
        "{",
        "    public class Archivo : MonoBehaviour",
        "    {",
        anidado,
        `        ${campo}`,
        `        public string Nombre(long posicion) { ${cuerpo} }`,
        "    }",
        "}",
      ].join("\n");
      return describeUnityUnit(code, { className: "Archivo", methodName: "Nombre" }, locationOf(code, "Nombre(long"));
    };
    const ENTRADA = [
      "        private struct Entrada",
      "        {",
      "            public readonly uint Clave;",
      "            public Entrada(BinaryReader lector) { Clave = lector.ReadUInt32() << 11; }",
      "        }",
    ].join("\n");
    const CAMPO = "private readonly List<Entrada> _entradas = new List<Entrada>();";
    const USA = "return _entradas.Count == 0 ? null : string.Empty;";

    it("dice que la prueba no puede nombrarlo, con los dos errores que da", () => {
      const facts = fichaDe(ENTRADA, CAMPO, USA);

      assert.match(facts, /`Entrada` is a private struct declared inside `Archivo`: the test cannot name it\./);
      assert.match(facts, /Neither `Entrada` nor `Archivo\.Entrada` compiles there \(CS0246, CS0122\)/);
    });

    it("da cómo alcanzarlo por reflexión y muestra su código, que el recorte quita", () => {
      const facts = fichaDe(ENTRADA, CAMPO, USA);

      assert.match(facts, /typeof\(Archivo\)\.GetNestedType\("Entrada", BindingFlags\.NonPublic\);/);
      assert.match(facts, /public readonly uint Clave;/);
      assert.match(facts, /Clave = lector\.ReadUInt32\(\) << 11;/);
    });

    it("sin modificador de acceso también es privado", () => {
      assert.match(fichaDe(ENTRADA.replace("private struct", "struct"), CAMPO, USA), /`Entrada` is a private struct/);
    });

    it("de uno público no dice nada", () => {
      const facts = fichaDe(ENTRADA.replace("private struct", "public struct"), CAMPO, USA);
      assert.ok(!facts.includes("cannot name it"));
    });

    it("de uno que el método no usa no dice nada", () => {
      const facts = fichaDe(ENTRADA, CAMPO, "return null;");
      assert.ok(!facts.includes("cannot name it"));
    });

    it("cuenta el que nombra un constructor que la ficha muestra (GetFileNamesWithExtension)", () => {
      const facts = fichaDe(
        `${ENTRADA}\n        public Archivo(BinaryReader lector) { var entrada = new Entrada(lector); }`,
        "private int _total;",
        "return _total.ToString();"
      );

      assert.match(facts, /Constructors of `Archivo`:/);
      assert.match(facts, /`Entrada` is a private struct declared inside `Archivo`: the test cannot name it\./);
    });

    it("no cuenta el del constructor si el método es estático y no hace falta crear la clase", () => {
      const code = [
        "namespace A",
        "{",
        "    public class Archivo",
        "    {",
        ENTRADA,
        "        public Archivo(BinaryReader lector) { var entrada = new Entrada(lector); }",
        "        public static int Doble(int valor) { return valor * 2; }",
        "    }",
        "}",
      ].join("\n");
      const facts = describeUnityUnit(code, { className: "Archivo", methodName: "Doble" }, locationOf(code, "Doble(int"));

      assert.ok(!facts.includes("cannot name it"));
      assert.ok(!facts.includes("Constructors of"));
    });

    it("de una enumeración privada da cómo obtener un valor", () => {
      const facts = fichaDe(
        "        private enum Estado { Espera, Listo }",
        "private Estado _estado;",
        "return _estado.ToString();"
      );

      assert.match(facts, /`Estado` is a private enum declared inside `Archivo`/);
      assert.match(facts, /Enum\.Parse\(/);
      assert.match(facts, /private enum Estado \{ Espera, Listo \}/);
    });

    it("no toma por anidado de la clase al que está dentro de otro anidado", () => {
      const facts = fichaDe(
        "        public class Caja\n        {\n            private struct Entrada { }\n        }",
        "private object _entradas;",
        "Entrada(); return null;"
      );
      assert.ok(!facts.includes("cannot name it"));
    });
  });

  describe("lectura de C#", () => {
    it("lee modificadores, bases sin genéricos y una restricción sin confundirla", () => {
      const [tipo] = findTypeDeclarations(
        "public sealed class A<T> : Base.B<T>, IC where T : class\n{\n}\n"
      );
      assert.equal(tipo.name, "A");
      assert.deepEqual(tipo.modifiers, ["public", "sealed"]);
      assert.deepEqual(tipo.bases, ["B", "IC"]);
    });

    it("no toma dos restricciones seguidas por un tipo llamado where", () => {
      const nombres = findTypeDeclarations(
        "class A { void M<T, U>() where T : class where U : struct { } }"
      ).map((tipo) => tipo.name);
      assert.deepEqual(nombres, ["A"]);
    });

    it("lee los atributos de RequireComponent aunque compartan corchetes", () => {
      const [tipo] = findTypeDeclarations(
        "[RequireComponent(typeof(UnityEngine.Rigidbody), typeof(Foo)), DisallowMultipleComponent]\nclass A { }"
      );
      assert.deepEqual(tipo.requiredComponents, ["Rigidbody", "Foo"]);
    });

    it("no confunde una propiedad con un arreglo al buscar miembros abstractos", () => {
      const masked = "abstract class A { public abstract int[] B { get; } public int C() { return 1; } }";
      const [tipo] = findTypeDeclarations(masked);
      assert.deepEqual(findAbstractMembers(masked, tipo.body), ["public abstract int[] B { get; }"]);
    });

    it("no lista una clase abstracta anidada como un miembro", () => {
      const masked = "class A { public abstract class B { } }";
      const [tipo] = findTypeDeclarations(masked);
      assert.deepEqual(findAbstractMembers(masked, tipo.body), []);
    });

    it("con un constructor que encadena con llaves, encuentra su cuerpo", () => {
      const code = "class A\n{\n    public A() : this(new[] { 1 })\n    {\n        var x = 1;\n    }\n    A(int[] v) { }\n}";
      const [tipo] = findTypeDeclarations(code);
      const [primero] = findConstructors(code, code, tipo.body, "A");
      assert.match(code.slice(primero.extent.start, primero.extent.end), /var x = 1;\n {4}\}$/);
    });

    it("un nombre calificado no pasa por un tipo del proyecto con ese nombre", () => {
      const code = [
        "namespace A.B",
        "{",
        "    public abstract class X",
        "    {",
        "        public abstract UnityEngine.Vector3 Pos();",
        "        public int M() { return 1; }",
        "    }",
        "}",
      ].join("\n");
      const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "utia-calificado-"));
      try {
        fs.writeFileSync(path.join(raiz, "V.cs"), "namespace A\n{\n    public class Vector3 { }\n}\n", "utf8");
        const facts = describeUnityUnit(code, { className: "X", methodName: "M" }, locationOf(code, "M()"), {
          rootPath: raiz,
          ecosystemId: "unity",
          sourceRoots: [{ relativePath: "", kind: "main" }],
          sources: [{ relativePath: "V.cs", name: "V.cs", sourceRoot: "main" }],
        } as ProjectModel);
        assert.ok(!facts.includes("using A;"));
      } finally {
        fs.rmSync(raiz, { recursive: true, force: true });
      }
    });

    it("lee el tipo de campos y propiedades, sin entrar en los cuerpos", () => {
      const code = "class A { [X] protected List<int> a = null;\n  public B b { get; set; }\n  void M() {\n    C c = null;\n  }\n}";
      const [tipo] = findTypeDeclarations(code);
      const tipos = findMemberTypes(code, tipo.body);
      assert.equal(tipos.get("b"), "B");
      assert.equal(tipos.has("c"), false);
    });
  });
});
