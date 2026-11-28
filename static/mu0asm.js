// SV Studio — MU0 assembler, compatible with Bennett's mu0asm (J. Garside, UoM).
// Syntax: [label] MNEMONIC operand ; comment.  Labels have no ':'; numeric local labels
// ("1  LDA x") are referenced as %b1 / %f1.  Directives: EQU, ORG, DEFW.  Operands are
// aasm-style expressions (&hex, $hex, 0x, @octal, 'c', AND/OR/SHL/MOD..., . = here).
// Needs riscv.js (shares its aasm expression evaluator).  Works in the browser and in node.
(function (root) {
"use strict";
const RV = typeof module !== "undefined" && module.exports ? require("./riscv.js") : root.RV;

const OPS = { lda: 0x0, sta: 0x1, add: 0x2, sub: 0x3, jmp: 0x4, jge: 0x5, jne: 0x6, stp: 0x7 };
const DIRS = ["equ", "org", "defw"];
const MNEMS = [...Object.keys(OPS), ...DIRS];
const DOC = {
  lda: "ACC = mem[S]", sta: "mem[S] = ACC", add: "ACC = ACC + mem[S]", sub: "ACC = ACC - mem[S]",
  jmp: "PC = S", jge: "if ACC >= 0 (N clear) PC = S", jne: "if ACC != 0 (Z clear) PC = S", stp: "stop",
  equ: "name EQU value — define a constant", org: "ORG address — continue assembling at address", defw: "DEFW values / \"string\" — 16-bit words",
};
class AsmError extends Error {}

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
    if (c === '"') { q = c; continue; }
    if (c === "'") { const m = /^'(\\x[0-9a-fA-F]{1,2}|\\.|[^\\'])'/.exec(line.slice(i)); if (m) { i += m[0].length - 1; continue; } q = c; continue; }
    if (c === ";") return line.slice(0, i);
  }
  return line;
}
function splitArgs(s) {
  const out = []; let cur = "", depth = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\") cur += s[++i] || ""; else if (c === q) q = null; continue; }
    if (c === '"') { q = c; cur += c; continue; }
    if (c === "'") { const m = /^'(\\x[0-9a-fA-F]{1,2}|\\.|[^\\'])'/.exec(s.slice(i)); if (m) { cur += m[0]; i += m[0].length - 1; continue; } }
    if (c === "(") depth++; else if (c === ")") depth--;
    if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}
function stringArg(a) {   // "abc" -> char codes (one word each), else null
  const t = a.trim();
  if (t.length < 2 || t[0] !== '"' || t[t.length - 1] !== '"') return null;
  const out = [];
  for (let i = 1; i < t.length - 1;) {
    if (t[i] === "\\") { const [c, n] = RV.unescapeChar(t, i + 1); out.push(c); i = n; } else { out.push(t.charCodeAt(i)); i++; }
  }
  return out;
}
function ev(expr, lookup, pc) {
  if (/^\s*#/.test(expr)) throw new AsmError("Operand expected — MU0 operands are plain numbers or labels (no '#')");
  // mu0asm also takes &hex (riscasm doesn't); rewrite it outside character constants
  const e2 = expr.replace(/('(?:\\.|[^\\'])')|&([0-9a-fA-F_]+)/g, (m, q, h) => q ? q : "0x" + h);
  try { return RV.evalExprB(e2, lookup, pc); }
  catch (e) { throw new AsmError(e.message.replace(/ — Bennett writes memory operands.*/, "")); }
}

function assemble(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let est = new Map(), P;
  for (let iter = 0; iter < 8; iter++) {     // repeat until label values settle (EQU/ORG may look ahead)
    P = pass(est, false);
    let same = P.symbols.size === est.size;
    if (same) for (const [k, v] of P.symbols) if (est.get(k) !== v) { same = false; break; }
    est = P.symbols;
    if (same) break;
  }
  P = pass(est, true);
  const image = new Uint16Array(4096);
  for (const [a, v] of P.words) image[a] = v;
  const errors = P.errors.sort((a, b) => a.line - b.line);
  return { ok: !errors.length, errors, warnings: P.warnings, image, words: P.words, symbols: P.symbols,
    addrToLine: P.addrToLine, lineToAddr: P.lineToAddr, size: P.top };

  function pass(est, final) {
    const errors = [], warnings = [], symbols = new Map(), locals = [], words = new Map();
    const addrToLine = new Map(), lineToAddr = new Map();
    let pc = 0, top = 0;
    const items = [];
    // ---- layout
    for (let li = 0; li < lines.length; li++) {
      const ln = li + 1;
      const s = stripComment(lines[li]).replace(/\s+$/, "");
      if (!s.trim()) continue;
      try {
        let rest = s, label = null;
        const m = /^\s*([A-Za-z_][\w]*|\d+)(:?)(?=\s|$)/.exec(s);
        if (m && !(MNEMS.includes(m[1].toLowerCase()) && !m[2])) {
          if (m[2]) throw new AsmError(`Mnemonic not found — MU0 labels are written without ':' (just "${m[1]}  LDA ...")`);
          label = m[1]; rest = s.slice(m[0].length);
        } else if (!m) {
          const t = /^\s*(\S+)/.exec(s);
          throw new AsmError(t && t[1].startsWith("#") ? "Comments start with ';', not '#'" : t && t[1].startsWith("//") ? "Comments start with ';', not '//'" : "Syntax error");
        }
        rest = rest.trim();
        const sp = rest.search(/\s/);
        const op = rest ? (sp < 0 ? rest : rest.slice(0, sp)).toLowerCase() : null;
        const argStr = sp < 0 ? "" : rest.slice(sp + 1).trim();
        if (op && !MNEMS.includes(op)) throw new AsmError(`Mnemonic not found: "${rest.split(/\s/)[0]}"` + (/^(nop|defs|defb|align|dcd|dcw|include|if)$/.test(op) ? " (MU0 only has LDA STA ADD SUB JMP JGE JNE STP and EQU ORG DEFW)" : ""));
        if (op === "equ") {
          if (!label) continue;
          let v; try { v = ev(argStr, (n) => est.get(n), pc); } catch (e) { if (final) throw e; v = 0; }
          if (symbols.has(label)) throw new AsmError(`label "${label}" is defined more than once`);
          symbols.set(label, v | 0);
          continue;
        }
        if (label) {
          if (/^\d+$/.test(label)) locals.push({ name: label, addr: pc, idx: items.length });
          else if (symbols.has(label)) throw new AsmError(`label "${label}" is defined more than once`);
          else symbols.set(label, pc);
        }
        if (!op) continue;
        if (op === "org") {
          let v; try { v = ev(argStr, (n) => est.get(n), pc); } catch (e) { if (final) throw e; v = 0; }
          pc = v & 0xFFF; continue;
        }
        if (op === "defw") {
          if (!argStr) throw new AsmError("Operand expected");
          const elems = [];
          for (const a of splitArgs(argStr)) { const str = stringArg(a); if (str) elems.push(...str.map(String)); else elems.push(a); }
          items.push({ ln, op, pc, args: elems, local: locals.length });
          pc += elems.length;
        } else {
          if (op === "stp") { if (argStr) throw new AsmError("Garbage — STP has no operand"); }
          else if (!argStr) throw new AsmError(`Operand expected — ${op.toUpperCase()} needs an address or label`);
          else if (splitArgs(argStr).length > 1) throw new AsmError("Garbage — one operand only");
          items.push({ ln, op, pc, args: argStr ? [argStr] : [], local: locals.length });
          pc += 1;
        }
        if (pc > 0x1000) throw new AsmError("Program runs past the end of memory (address FFF)");
      } catch (e) {
        if (e instanceof AsmError) errors.push({ line: ln, message: e.message, severity: "error" }); else throw e;
      }
    }
    // ---- encode
    for (const it of items) {
      const lookup = (n) => {
        const m = /^%([bf]?)(\d+)$/.exec(n);
        if (m) {
          if (m[1] !== "f") for (let j = it.local - 1; j >= 0; j--) if (locals[j].name === m[2]) return locals[j].addr;
          if (m[1] !== "b") for (let j = it.local; j < locals.length; j++) if (locals[j].name === m[2]) return locals[j].addr;
          return undefined;
        }
        return (final ? symbols : est).get(n) ?? symbols.get(n);
      };
      try {
        if (!lineToAddr.has(it.ln)) lineToAddr.set(it.ln, it.pc);
        if (it.op === "defw") {
          it.args.forEach((a, k) => {
            let v; try { v = ev(a, lookup, it.pc + k); } catch (e) { if (final) throw e; v = 0; }
            if (final && (v > 0xFFFF || v < -0x8000)) warnings.push({ line: it.ln, message: `value ${v} doesn't fit in 16 bits (only the low 16 bits are used)`, severity: "warning" });
            words.set((it.pc + k) & 0xFFF, v & 0xFFFF); addrToLine.set((it.pc + k) & 0xFFF, it.ln);
          });
        } else {
          let s = 0;
          if (it.args.length) { try { s = ev(it.args[0], lookup, it.pc); } catch (e) { if (final) throw e; s = 0; } }
          if (final && (s > 0xFFF || s < -0x800)) warnings.push({ line: it.ln, message: `address ${s} is more than 12 bits — Bennett keeps only the low 12 bits (0x${(s & 0xFFF).toString(16).toUpperCase()})`, severity: "warning" });
          words.set(it.pc, ((OPS[it.op] << 12) | (s & 0xFFF)) & 0xFFFF); addrToLine.set(it.pc, it.ln);
        }
        top = Math.max(top, it.pc + (it.op === "defw" ? it.args.length : 1));
      } catch (e) {
        if (e instanceof AsmError) errors.push({ line: it.ln, message: e.message, severity: "error" }); else throw e;
      }
    }
    return { errors, warnings, symbols, words, addrToLine, lineToAddr, top };
  }
}

// $readmemh text, like "mu0asm -v": 4096 lines of 4 hex digits
function toMem(image) { return Array.from(image, (v) => v.toString(16).toUpperCase().padStart(4, "0")).join("\n") + "\n"; }

const api = { assemble, toMem, MNEMS, DOC, OPS };
if (typeof module !== "undefined" && module.exports) module.exports = api; else root.MU0ASM = api;
})(typeof window !== "undefined" ? window : globalThis);
