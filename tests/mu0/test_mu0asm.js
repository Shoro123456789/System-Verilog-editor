// Checks SV Studio's MU0 assembler against output recorded from Bennett's own mu0asm
// (MU0 assembler v0.1.1, Bennett 1.2.16).  Run: node tests/mu0/test_mu0asm.js
const MU0 = require("../../static/mu0asm.js");
const cases = require("./mu0asm_golden.json");
let pass = 0, fail = 0;
for (const c of cases) {
  const r = MU0.assemble(c.src + "\n");
  let bad = null;
  if (!c.ok) { if (r.ok) bad = "Bennett rejects this, SV Studio accepts it"; }
  else if (!r.ok) bad = "SV Studio rejects: " + r.errors[0].message;
  else for (let a = 0; a < c.words.length; a++) if (r.image[a] !== c.words[a]) { bad = `word at ${a.toString(16)}: Bennett ${c.words[a].toString(16)}, SV Studio ${r.image[a].toString(16)}`; break; }
  if (bad) { fail++; console.log("FAIL:", bad, "\n" + c.src + "\n"); } else pass++;
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
