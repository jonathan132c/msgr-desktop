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
    "key": "electron-security-kernel",
    "paths": [
      "src/main/security.ts",
      "src/main/main.ts",
      "src/main/*-security.ts",
      "src/main/*-boundary.ts",
      "src/main/native-boundary.ts",
      "src/preload/",
      "src/renderer/index.html",
      "test/security.test.mjs",
      "test/capabilities.test.mjs"
    ],
    "desc": "Electron hardening and the renderer trust boundary: windowPreferences, navigation/request/permission denial, the frozen preload bridge, the typed capability registry + dispatchCapability, and the renderer CSP."
  },
  {
    "key": "main-process-protocol-and-storage",
    "paths": [
      "src/main/",
      "test/"
    ],
    "desc": "Main-process messaging core: linking/unlinking/idle wipe, encrypted device store and secret store, libsignal sessions and prekeys, delivery socket and outbox, initial/account/history sync, messages, attachments, media worker, search, privacy, stories, groups, diagnostics and signed updates."
  },
  {
    "key": "renderer-ui",
    "paths": [
      "src/renderer/",
      "src/assets/",
      "test/layout/",
      "test/*-ui.test.mjs"
    ],
    "desc": "Authority-free static renderer: workspace, chat list, transcript, composer, settings, viewer, voice, stories and toasts, talking only through window.msgr.invoke with opaque refs."
  },
  {
    "key": "design-tokens",
    "paths": [
      "design/tokens/",
      "design/exports/",
      "scripts/render-tokens.mjs",
      "scripts/import-tokens.mjs",
      "src/renderer/tokens.css"
    ],
    "desc": "Versioned platform-neutral MSGR token artifact derived from verbatim board exports, and the generated renderer theme (tokens.css)."
  },
  {
    "key": "wire-contracts",
    "paths": [
      "contracts/",
      "docs/content-schema.md",
      "scripts/*-contract-receipts.mjs",
      "scripts/contract-receipt-helpers.mjs",
      "test/fixtures/contracts/"
    ],
    "desc": "Cross-repo wire contract proposals (contracts/*.yaml), the content schema transcribed from producer repos, and the contract_gate.py receipt collectors and their retained receipts."
  },
  {
    "key": "retained-evidence",
    "paths": [
      "test/evidence-dir.mjs",
      "scripts/source-evidence.mjs",
      "scripts/evidence-prune.mjs",
      ".github/workflows/evidence-prune.yml",
      "test/probe/",
      "test/perf/",
      "test/fixtures/",
      "scripts/search-bench.mjs"
    ],
    "desc": "Digest-bound, write-once retained evidence sets (probe, layout, voice-notes, profile, transcript, messages, search bench) and their heal/prune machinery."
  },
  {
    "key": "toolchain-build-release",
    "paths": [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      ".gitignore",
      "scripts/copy-ui.mjs",
      "scripts/check-syntax.mjs",
      "scripts/release-config.mjs",
      "scripts/server-config.mjs",
      "scripts/licenses.mjs",
      "scripts/release-notes.mjs",
      "scripts/installer.mjs",
      "release-notes.json",
      "build/",
      "tools/node-test.mjs",
      ".github/workflows/",
      "coverage-floors.json"
    ],
    "desc": "Pinned toolchain, build pipeline (tsc + copy/config/licenses/release-notes steps), test runner, CI workflows and signed per-OS installers."
  },
  {
    "key": "product-spec-docs",
    "paths": [
      "docs/product/",
      "docs/adr/",
      "docs/signal-blueprint.md",
      "docs/third-party.md",
      "docs/manual-tests.md",
      "docs/in-app-toasts.md",
      "README.md"
    ],
    "desc": "Desktop product spec, coverage table, epic drafts, ADRs and README; must match the MSGR board and never describe planned features as built."
  }
];

// Quality-gate command string — emitted as a JSON string literal so it is safe
// regardless of what characters the gate commands contain.
const GATE_CMDS = "npm run typecheck && npm run lint && npm run build && node tools/node-test.mjs";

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
