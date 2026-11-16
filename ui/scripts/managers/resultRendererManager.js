/**
 * Muestra la prueba generada, resaltada en el lenguaje del adaptador activo.
 *
 * @param {string} raw - Respuesta del modelo o código de la prueba.
 * @param {HTMLElement} resultContainer
 * @param {HTMLButtonElement} copyBtn
 * @param {string} [languageId] - Lenguaje de la prueba (`csharp`, `java`, `python`…).
 */
export function renderResult(raw, resultContainer, copyBtn, languageId) {
  // Un bloque con cercas, con el nombre del lenguaje o sin él. El nombre solo
  // cuenta si después viene un salto de línea: si no, es código.
  const regex = /```(?:[\w#+.-]+[ \t]*(?=\r?\n))?([\s\S]*?)```/g;
  const languageClass = languageId ? `language-${languageId}` : "";
  const segments = [];
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", content: raw.slice(lastIndex, match.index) });
    }
    segments.push({ type: "code", content: match[1] });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < raw.length) {
    segments.push({ type: "text", content: raw.slice(lastIndex) });
  }

  // Si el LLM no devolvió fences (```), todo el contenido es código:
  // lo tratamos como un único bloque de código en lugar de texto plano.
  const hasCode = segments.some((s) => s.type === "code");
  if (!hasCode) {
    segments.length = 0;
    segments.push({ type: "code", content: raw });
  }

  let html = "";
  segments.forEach((seg) => {
    if (seg.type === "code") {
      html += `
        <div class="code-block">
          <pre><code class="${languageClass}">${seg.content
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")}</code></pre>
        </div>`;
    } else {
      const text = seg.content.trim();
      if (text) {
        html += `<div class="text-block">${text
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</div>`;
      }
    }
  });

  resultContainer.innerHTML = html;
  hljs.highlightAll();

  const codeOnly = segments.filter(s => s.type === "code").map(s => s.content).join("\n\n");

  copyBtn.onclick = () => {
    navigator.clipboard.writeText(codeOnly);
    copyBtn.textContent = "Copiado!";
    setTimeout(() => (copyBtn.textContent = "Copiar"), 2000);
  };
}
