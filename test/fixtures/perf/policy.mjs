// MSGR-16.16-DESKTOP: the one door from the perf evidence modules to the compiled policy (dist/main/performance-policy.js). The digest functions of
// the evidence modules must stay importable on a tree that is not built yet (scripts/source-evidence.mjs computes every digest BEFORE it builds),
// so the import is optional here (the same `await import(...).catch` the messages harness uses for dist modules); a function that needs the policy
// asks needPolicy() and fails LOUDLY when the build is missing, never with a made-up threshold.
export const policy = await import('../../../dist/main/performance-policy.js').catch(() => null);
export const needPolicy = () => {
  if (policy === null) throw new Error('dist/main/performance-policy.js is missing: run `npm run build` first');
  return policy;
};
/** The policy's target `id`, or null before the build. */
export const targetOf = (id) => policy?.performanceTargets.find((t) => t.id === id) ?? null;
