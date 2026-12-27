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
    "key": "electron-security",
    "paths": [
      "src/main/security.ts",
      "src/main/main.ts",
      "src/main/*-security.ts",
      "src/main/*-boundary.ts",
      "src/main/diagnostics*.ts",
      "src/preload/",
      "src/renderer/index.html",
      "test/security.test.mjs",
      "test/diagnostics*.test.mjs",
      "test/capabilities.test.mjs"
    ],
    "desc": "Security kernel and renderer authority boundary: windowPreferences, navigation/request/permission denial, the frozen preload bridge, the capability registry + dispatchCapability, CSP, and private diagnostics."
  },
  {
    "key": "protocol-and-storage",
    "paths": [
      "src/main/link-native.ts",
      "src/main/link-codec.ts",
      "src/main/link-ports.ts",
      "src/main/provisioning.ts",
      "src/main/prekeys.ts",
      "src/main/prekey-ports.ts",
      "src/main/device-store.ts",
      "src/main/secret-store.ts",
      "src/main/identity-adapter.ts",
      "src/main/unlink*.ts",
      "src/main/idle-expiry.ts",
      "src/main/wipe.ts",
      "src/main/history-*.ts",
      "src/main/safety-numbers.ts",
      "docs/adr/"
    ],
    "desc": "Main-process native crypto and persistence: libsignal adapter, device linking/provisioning, prekeys, encrypted device store, OS secret store, unlink/idle wipe, history transfer import."
  },
  {
    "key": "messaging-and-sync",
    "paths": [
      "src/main/delivery*.ts",
      "src/main/outbox.ts",
      "src/main/sync*.ts",
      "src/main/account-sync*.ts",
      "src/main/messages*.ts",
      "src/main/message-*.ts",
      "src/main/receipts.ts",
      "src/main/typing.ts",
      "src/main/reactions.ts",
      "src/main/pins.ts",
      "src/main/quotes.ts",
      "src/main/disappearing.ts",
      "src/main/chat*.ts",
      "src/main/search*.ts",
      "src/main/privacy*.ts",
      "src/main/groups*.ts",
      "src/main/group-*.ts",
      "src/main/stories*.ts",
      "src/main/story-*.ts",
      "src/main/profile*.ts",
      "src/main/username*.ts",
      "src/main/nickname*.ts"
    ],
    "desc": "Delivery socket/outbox, own-device initial and account-state sync, 1:1 and group messaging, receipts, typing, edits, deletes, reactions, pins, quotes, disappearing messages, chats, search, privacy and stories in the main process."
  },
  {
    "key": "media-and-calls",
    "paths": [
      "src/main/media-*.ts",
      "src/main/image-*.ts",
      "src/main/attachment*.ts",
      "src/main/link-preview*.ts",
      "src/main/links.ts",
      "src/main/voice-*.ts",
      "src/main/call*.ts",
      "src/main/story-video*.ts",
      "src/main/screenshot-*.ts",
      "src/preload/*-media.cjs",
      "src/renderer/*-media.js",
      "src/renderer/*-media.html"
    ],
    "desc": "Isolated media worker (image/GIF sanitize, decode, link-preview HTML parse), media protection, attachments, voice notes/recording, story video and 1:1 voice calls with their sandboxed media hosts."
  },
  {
    "key": "renderer-ui",
    "paths": [
      "src/renderer/*.js",
      "src/renderer/*.css",
      "src/renderer/sounds/",
      "scripts/copy-ui.mjs",
      "test/*-ui.test.mjs",
      "test/layout/"
    ],
    "desc": "Authority-free renderer scripts and styles (chat list, transcript, composer, settings, viewer, stories, calls UI) that talk only through window.msgr.invoke."
  },
  {
    "key": "updater-and-release",
    "paths": [
      "src/main/update*.ts",
      "src/main/updater.ts",
      "src/main/release-config.ts",
      "scripts/installer.mjs",
      "scripts/release-config.mjs",
      "scripts/server-config.mjs",
      "scripts/licenses.mjs",
      "scripts/release-notes.mjs",
      "release-notes.json"
    ],
    "desc": "Signed update manifest, updater state machine, release/server config, installers, license and release-notes generation."
  },
  {
    "key": "design-tokens",
    "paths": [
      "design/",
      "scripts/render-tokens.mjs",
      "scripts/import-tokens.mjs",
      "src/renderer/tokens.css",
      "test/design-tokens.test.mjs"
    ],
    "desc": "Shared MSGR design token artifact, board exports and the generated renderer theme."
  },
  {
    "key": "wire-contracts",
    "paths": [
      "contracts/",
      "scripts/*-contract-receipts.mjs",
      "scripts/contract-receipt-helpers.mjs",
      "test/fixtures/contracts/",
      "docs/content-schema.md"
    ],
    "desc": "Cross-repo wire contract proposals, content schema and their pinned receipts."
  },
  {
    "key": "retained-evidence",
    "paths": [
      "test/evidence-dir.mjs",
      "scripts/source-evidence.mjs",
      "scripts/evidence-prune.mjs",
      "scripts/search-bench.mjs",
      ".github/workflows/evidence-prune.yml",
      "test/probe/",
      "test/fixtures/",
      "test/perf/"
    ],
    "desc": "Digest-bound, write-once retained evidence: producers, the source-evidence heal phase, benches and the weekly deletions-only prune."
  },
  {
    "key": "toolchain-and-ci",
    "paths": [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      ".gitignore",
      ".gitattributes",
      "scripts/check-syntax.mjs",
      "scripts/coverage*.mjs",
      "tools/node-test.mjs",
      "coverage-floors.json",
      ".github/workflows/claude-quality-gate.yml",
      ".github/workflows/nightly.yml",
      ".claude/gate-plan.json"
    ],
    "desc": "Package manifest, pinned toolchain, TS config, lint script, test runner, coverage floors and CI workflows (every change is a gate change)."
  },
  {
    "key": "product-spec",
    "paths": [
      "docs/product/",
      "README.md",
      "docs/manual-tests.md",
      "docs/signal-blueprint.md",
      "docs/third-party.md",
      "docs/in-app-toasts.md"
    ],
    "desc": "Desktop product spec, coverage table and epic drafts that must match the MSGR board and non-goals."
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
