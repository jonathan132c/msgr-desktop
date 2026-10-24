export const meta = {
  name: "domain-review",
  description: "Review the current diff across msgr-desktop's domains, adversarially verify each finding, then run the quality gate.",
  phases: [{ title: "Review" }, { title: "Verify" }, { title: "Gate" }],
};

// BEGIN PLAN-REVIEW MODEL FALLBACK
// Runtime 2.1.295 returns null on terminal API errors (including exhausted credits).
// It also uses null for a skipped/blocked spawn: the API exposes no reason to the script.
// Retry once with identical permissions/schema; guards run again and both-null stays failure.
// Only explicitly Fable-pinned planning/review calls participate. Never retry a thrown
// cancellation, policy/permission denial, schema error, or a successful negative verdict.
// Kept byte-identical across workflows and generated domain-review by the routing selftest.
const modelAgent = agent;
agent = async function modelFallback(prompt, opts = {}) {
  if (!["claude-fable-5", "claude-fable-5-1", "fable"].includes(opts.model)) return modelAgent(prompt, opts);
  try {
    const result = await modelAgent(prompt, opts);
    if (result !== null) return result;
  } catch (error) {
    const message = String(error && error.message || error);
    if (/abort|cancel|permission|policy|safety|classifier|budget|structuredoutput|schema/i.test(message) ||
        !/credit balance is too low|insufficient credits|credits? (?:exhausted|depleted)|overloaded|does not support this model|(?:model.*(?:unavailable|not available|not found|not supported|does not exist|may not exist|access)|(?:503|529)(?:$|[^0-9]))/i.test(message)) throw error;
  }
  log("Fable produced no usable result; retrying once on Opus: " + (opts.label || opts.phase || "review"));
  return modelAgent(prompt, { ...opts, model: "claude-opus-5-5" });
};
// END PLAN-REVIEW MODEL FALLBACK

// Domains generated from the project's subsystems — each reviews only its own paths.
const DOMAINS = [
  {
    "key": "electron-main-security",
    "paths": [
      "src/main/",
      "test/"
    ],
    "desc": "Electron main process and its security boundary. Hotspot and shared kernel: src/main/security.ts (most-central file by import PageRank). It defines windowPreferences() (sandbox, contextIsolation, no nodeIntegration, webSecurity, no insecure content, no webview) and mayNavigate() (exact-entrypoint match only). src/main/main.ts (second most central) is the app entry. It calls app.enableSandbox(), denies window.open, will-navigate, every permission request and permission check, and cancels every web request that is not file: or devtools:. test/security.test.mjs pins these guarantees against the compiled dist output, so security.ts, main.ts and that test should be reviewed together. Any widening of renderer authority (preload, IPC, network, new schemes, relaxed webPreferences) is a security-critical change. It needs a reviewed, typed boundary introduced by a ticket."
  },
  {
    "key": "renderer-shell",
    "paths": [
      "src/renderer/",
      "scripts/"
    ],
    "desc": "The static renderer UI: src/renderer/index.html (the placeholder link screen carrying a strict Content-Security-Policy: default-src 'none', connect-src 'none', no scripts) and shell.css (temporary platform defaults). scripts/copy-ui.mjs copies them into dist/renderer at build time. Changes here must keep the CSP at least as strict, add no remote origins, and source product styling from the shared design-system tokens rather than ad-hoc values."
  },
  {
    "key": "build-toolchain",
    "paths": [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      ".gitignore"
    ],
    "desc": "Build, type-check and gate configuration. package.json defines the npm scripts that form the quality gate (typecheck, lint, build, test, check, start) and pins electron 45.0.0 and typescript 7.0.2. tsconfig.json enforces strict mode and noUncheckedIndexedAccess with rootDir src and outDir dist. package-lock.json backs the reproducible `npm ci --ignore-scripts` install, and .gitignore keeps dist/ and secrets (.env) out of git. Because these files encode the strictness, ESM and gate invariants, a change to any of them is a gate change."
  },
  {
    "key": "product-spec",
    "paths": [
      "docs/",
      "README.md"
    ],
    "desc": "Product specification and planning docs that are the reference for feature tickets: docs/product/desktop-spec.md (platforms, linking/device lifecycle, iOS parity table), desktop-coverage.md, epic-12..16.md, and docs/signal-blueprint.md. The MSGR Jira board is the implementation source of truth. These docs must stay consistent with it and with the stated non-goals: no standalone desktop registration, no browser web client, and no holding of the backup recovery key."
  }
];

// Quality-gate command string — emitted as a JSON string literal so it is safe
// regardless of what characters the gate commands contain.
const GATE_CMDS = "npm run check";

const FINDINGS_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title:    { type: "string" },
          file:     { type: "string" },
          severity: { type: "string" },
          detail:   { type: "string" },
        },
        required: ["title", "file", "severity"],
      },
    },
  },
  required: ["findings"],
};

const VERDICT_SCHEMA = {
  type: "object",
  properties: { real: { type: "boolean" }, reason: { type: "string" } },
  required: ["real", "reason"],
};

if (!DOMAINS.length) {
  log("No domains configured for domain-review.js — nothing to review.");
  return { confirmed: [], gate: null, clean: true };
}

log("Reviewing the current diff across " + DOMAINS.length + " domain(s).");

phase("Review");
phase("Verify");

const results = await pipeline(
  DOMAINS,
  (d) => agent(
    "Review the current git diff (run git diff and git diff --staged; if both are empty, diff against the merge-base with the default branch) for changes under these paths: " + d.paths.join(", ") + ". Domain: " + d.desc + ". Report only real correctness, contract, or invariant defects in these paths — skip style. If the diff does not touch your paths, return an empty findings array.",
    { label: "review:" + d.key, phase: "Review", model: "claude-opus-5-5", schema: FINDINGS_SCHEMA }
  ),
  (review, d) => parallel((review && review.findings ? review.findings : []).map((f) => () =>
    agent(
      "Adversarially verify this review finding against the actual diff. Default to real=false unless you can confirm it from the diff. Finding: " + JSON.stringify(f),
      { label: "verify:" + d.key, phase: "Verify", model: "claude-opus-5-5", schema: VERDICT_SCHEMA }
    ).then((v) => ({ ...f, domain: d.key, verdict: v }))
  ))
);

const confirmed = results.flat().filter(Boolean).filter((f) => f.verdict && f.verdict.real);

phase("Gate");
const gate = await agent(
  "Run the project quality gate and report pass/fail with any failing output. Commands: " + GATE_CMDS + ". Do not fix anything — just report precisely.",
  { label: "quality-gate", phase: "Gate", model: "haiku", schema: { type: "object", properties: { passed: { type: "boolean" }, details: { type: "string" } }, required: ["passed"] } }
);

return { confirmed, gate, clean: confirmed.length === 0 && gate.passed };
