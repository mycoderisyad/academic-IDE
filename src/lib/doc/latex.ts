/**
 * A small LaTeX math parser for the Word export. It covers what academic
 * prose normally needs: fractions, roots, superscripts and subscripts, sums
 * and integrals with limits, accents, Greek letters and common operators.
 * Anything it does not know is kept as plain text, so nothing is dropped.
 */

export type MathNode =
  | { t: "run"; text: string }
  | { t: "row"; items: MathNode[] }
  | { t: "frac"; num: MathNode[]; den: MathNode[] }
  | { t: "sqrt"; body: MathNode[]; degree?: MathNode[] }
  | { t: "script"; base: MathNode[]; sub?: MathNode[]; sup?: MathNode[] }
  | { t: "nary"; op: "sum" | "int"; sub?: MathNode[]; sup?: MathNode[]; body: MathNode[] };

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ",
  upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  times: "×", div: "÷", cdot: "·", pm: "±", mp: "∓", ast: "∗", circ: "∘", bullet: "•",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "∼", propto: "∝",
  ll: "≪", gg: "≫", to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒",
  Leftrightarrow: "⇔", mapsto: "↦", infty: "∞", partial: "∂", nabla: "∇", in: "∈", notin: "∉", subset: "⊂",
  subseteq: "⊆", cup: "∪", cap: "∩", emptyset: "∅", forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨",
  ldots: "…", cdots: "⋯", dots: "…", degree: "°", prime: "′", angle: "∠", perp: "⊥", parallel: "∥",
  prod: "∏", quad: " ", qquad: "  ", lbrace: "{", rbrace: "}", langle: "⟨", rangle: "⟩", ell: "ℓ", hbar: "ℏ",
};
const ACCENTS: Record<string, string> = { bar: "̄", overline: "̄", hat: "̂", tilde: "̃", vec: "⃗", dot: "̇", ddot: "̈" };
const TEXT_COMMANDS = new Set(["text", "mathrm", "mathbf", "mathit", "mathsf", "operatorname", "textrm", "textbf", "textit"]);
const NARY: Record<string, "sum" | "int"> = { sum: "sum", int: "int" };

/** Plain text of a parsed fragment, for accents and fallbacks. */
export function mathText(nodes: MathNode[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case "run":
          return n.text;
        case "row":
          return mathText(n.items);
        case "frac":
          return `(${mathText(n.num)})/(${mathText(n.den)})`;
        case "sqrt":
          return `√(${mathText(n.body)})`;
        case "script":
          return mathText(n.base) + (n.sub ? `_${mathText(n.sub)}` : "") + (n.sup ? `^${mathText(n.sup)}` : "");
        case "nary":
          return (n.op === "sum" ? "∑" : "∫") + mathText(n.body);
      }
    })
    .join("");
}

export function parseLatex(source: string): MathNode[] {
  const tokens = source.match(/\\[a-zA-Z]+|\\[^a-zA-Z]|\s+|[\s\S]/g) ?? [];
  let i = 0;

  const skipSpace = () => {
    while (i < tokens.length && /^\s+$/.test(tokens[i])) i++;
  };
  const peek = () => {
    skipSpace();
    return tokens[i];
  };
  const next = () => {
    skipSpace();
    return tokens[i++];
  };

  /** The raw text of a `{...}` argument, spaces kept (for \text and friends). */
  const rawArg = (): string => {
    if (peek() !== "{") return next() ?? "";
    i++;
    let depth = 1;
    let out = "";
    while (i < tokens.length) {
      const tok = tokens[i++];
      if (tok === "{") depth++;
      else if (tok === "}" && --depth === 0) break;
      out += tok.startsWith("\\") && tok.length > 1 ? (SYMBOLS[tok.slice(1)] ?? tok.slice(1)) : tok;
    }
    return out;
  };

  const arg = (): MathNode[] => {
    if (peek() === "{") {
      i++;
      const items = group("}");
      if (peek() === "}") i++;
      return items;
    }
    return peek() === undefined ? [] : [atom()];
  };

  const atom = (): MathNode => {
    const tok = next();
    if (tok === undefined) return { t: "run", text: "" };
    if (tok === "{") {
      const items = group("}");
      if (peek() === "}") i++;
      return { t: "row", items };
    }
    if (!tok.startsWith("\\") || tok.length === 1) return { t: "run", text: tok };
    const name = tok.slice(1);
    if (name === "frac" || name === "dfrac" || name === "tfrac") return { t: "frac", num: arg(), den: arg() };
    if (name === "sqrt") {
      let degree: MathNode[] | undefined;
      if (peek() === "[") {
        i++;
        degree = group("]");
        if (peek() === "]") i++;
      }
      return { t: "sqrt", body: arg(), degree };
    }
    if (ACCENTS[name]) return { t: "run", text: mathText(arg()) + ACCENTS[name] };
    if (TEXT_COMMANDS.has(name)) return { t: "run", text: rawArg() };
    if (name === "left" || name === "right") {
      const delimiter = next() ?? "";
      if (delimiter === ".") return { t: "run", text: "" };
      return { t: "run", text: delimiter.startsWith("\\") ? (SYMBOLS[delimiter.slice(1)] ?? delimiter.slice(1)) : delimiter };
    }
    if (/^[a-zA-Z]+$/.test(name)) return { t: "run", text: SYMBOLS[name] ?? name };
    // \, \; \! \: and "\ " are spacing; \{ \% \$ and the like are the character itself.
    return { t: "run", text: ",;:! ".includes(name) ? (name === "!" ? "" : " ") : name === "\\" ? " " : name };
  };

  function group(stop: "}" | "]" | null): MathNode[] {
    const out: MathNode[] = [];
    for (;;) {
      const tok = peek();
      if (tok === undefined || tok === stop) break;
      if (tok === "}") {
        i++; // a stray closing brace
        continue;
      }
      const nary = tok.startsWith("\\") ? NARY[tok.slice(1)] : undefined;
      let base: MathNode | null = null;
      if (nary) i++;
      else if (tok !== "^" && tok !== "_") base = atom();

      let sub: MathNode[] | undefined;
      let sup: MathNode[] | undefined;
      while (peek() === "^" || peek() === "_") {
        if (next() === "^") sup = arg();
        else sub = arg();
      }
      if (!sub?.length) sub = undefined;
      if (!sup?.length) sup = undefined;
      if (nary) {
        out.push({ t: "nary", op: nary, sub, sup, body: group(stop) });
        break;
      }
      const items = base ? [base] : [];
      if (sub || sup) out.push({ t: "script", base: items, sub, sup });
      else if (base) out.push(base);
    }
    // Join neighbouring plain runs.
    return out.reduce<MathNode[]>((acc, node) => {
      const last = acc[acc.length - 1];
      if (node.t === "run" && last?.t === "run") last.text += node.text;
      else if (node.t !== "run" || node.text) acc.push(node);
      return acc;
    }, []);
  }

  return group(null);
}
