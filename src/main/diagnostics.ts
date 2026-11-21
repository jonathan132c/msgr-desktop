import type { CapabilityHandlers } from './security.js';

/**
 * Private diagnostics policy (MSGR-16.15-DESKTOP). Pure functions with no Electron import, so node:test asserts the
 * exact production policy; main.ts only wires them. Three guarantees live here:
 * - logs: the ONLY sanctioned log line is redactedRecord(), exactly {ts, event, errorName, errorCode}. The event is
 *   from a frozen allowlist, errorName from a frozen list of built-in error names, errorCode only when it is an
 *   errno/ERR_* identifier. Messages, stacks, causes, paths and payloads are never read into a record.
 * - crash payloads: a crash report is a crashRecord(), built from the same identifiers plus an allowlisted process
 *   type, exit reason, integer exit code and crashExtra() build facts. Electron's crashReporter (Crashpad minidumps,
 *   a memory snapshot no builder can scrub) is NEVER started, so no crash payload can carry process memory.
 * - consent: crash records are written only while the persisted consent is an explicit opt-in, and nothing is ever
 *   uploaded (no reviewed upload endpoint exists on the MSGR board), so reports stay on this device in every state.
 */
export const diagnosticEvents = Object.freeze(['consent.changed', 'consent.save-failed', 'main.uncaught-exception',
  'main.unhandled-rejection', 'renderer.gone', 'child.gone', 'window.load-failed'] as const);
export type DiagnosticEvent = (typeof diagnosticEvents)[number];
export const errorNames = Object.freeze(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError',
  'URIError', 'AggregateError', 'AbortError', 'TimeoutError'] as const);
export interface DiagnosticRecord {
  ts: string; event: DiagnosticEvent | 'unregistered-event'; errorName: string | null; errorCode: string | null;
}
export type DiagnosticLog = (event: DiagnosticEvent, error?: unknown) => void;

const listed = (list: readonly string[], value: unknown): value is string => typeof value === 'string' && list.includes(value);
const isError = (value: unknown): value is Error => value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
const read = (value: object, field: string): unknown => { try { return (value as Record<string, unknown>)[field]; } catch { return undefined; } };
/** An own DATA property only (never an accessor, inherited value or a throwing proxy trap). */
const ownValue = (value: unknown, field: string): unknown => {
  if (typeof value !== 'object' || value === null) return undefined;
  try { const own = Object.getOwnPropertyDescriptor(value, field); return own && 'value' in own ? own.value : undefined; } catch { return undefined; }
};
const errorCodeShape = /^(?:E[A-Z]{2,15}|ERR_[A-Z0-9_]{2,60})$/;

/** The redacted record for one event: identifiers only, never a message, stack, cause, path or payload. */
export function redactedRecord(event: unknown, error?: unknown, now: Date = new Date()): DiagnosticRecord {
  let errorName: string | null = null, errorCode: string | null = null;
  if (error !== undefined) {
    if (isError(error)) {
      const name = read(error, 'name'), code = read(error, 'code');
      errorName = listed(errorNames, name) ? name : 'Error';
      errorCode = typeof code === 'string' && errorCodeShape.test(code) ? code : null;
    } else errorName = 'NonError';
  }
  return { ts: now.toISOString(), event: listed(diagnosticEvents, event) ? event as DiagnosticEvent : 'unregistered-event', errorName, errorCode };
}
/** A logger writing one JSON line per redacted record to `sink`; a failing sink never throws into the caller. */
export function createDiagnosticLog(sink: (line: string) => void, clock: () => Date = () => new Date()): DiagnosticLog {
  return (event, error) => { try { sink(JSON.stringify(redactedRecord(event, error, clock()))); } catch { /* never rethrow */ } };
}

const extraShapes: Readonly<Record<string, RegExp>> = Object.freeze({
  appVersion: /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)(?:\.\d{1,4})?)?$/,
  platform: /^(?:darwin|win32|linux)$/, arch: /^(?:arm64|x64|ia32)$/,
});
/** Crash-report extra parameters: allowlisted keys whose values match their identifier shape; everything else is dropped. */
export function crashExtra(input: unknown): Record<string, string> {
  const extra: Record<string, string> = {};
  for (const [field, shape] of Object.entries(extraShapes)) {
    const value = ownValue(input, field);
    if (typeof value === 'string' && shape.test(value)) extra[field] = value;
  }
  return extra;
}

/** Process types Electron reports for a gone process ('main' is this process), and the exit reasons it reports. */
export const crashProcessTypes = Object.freeze(['main', 'renderer', 'GPU', 'Utility', 'Zygote', 'Sandbox helper',
  'Pepper Plugin', 'Pepper Plugin Broker', 'Unknown'] as const);
export const crashReasons = Object.freeze(['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed',
  'integrity-failure', 'memory-eviction'] as const);
export interface CrashRecord extends DiagnosticRecord {
  processType: string | null; reason: string | null; exitCode: number | null; extra: Record<string, string>;
}
/**
 * One crash payload: the redacted identifiers, plus an allowlisted process type and reason and an integer exit code
 * read from `details` (own data properties only), plus crashExtra(extra). Process names, service names, messages,
 * stacks and memory are never read, so nothing private can reach a crash payload.
 */
export function crashRecord(event: unknown, details: unknown, error: unknown, extra: unknown, now: Date = new Date()): CrashRecord {
  const type = ownValue(details, 'type'), reason = ownValue(details, 'reason'), exitCode = ownValue(details, 'exitCode');
  return { ...redactedRecord(event, error, now), processType: listed(crashProcessTypes, type) ? type : null,
    reason: listed(crashReasons, reason) ? reason : null,
    exitCode: typeof exitCode === 'number' && Number.isSafeInteger(exitCode) && Math.abs(exitCode) <= 0xffffffff ? exitCode : null,
    extra: crashExtra(extra) };
}

export interface DiagnosticsConsent { readonly optIn: boolean }
export const consentSchemaVersion = 1;
export type CrashCollectionSettings = Readonly<{
  uploadToServer: false; memoryDumps: false; crashReporter: false; extra: Readonly<Record<string, string>>;
}>;
/**
 * The crash-collection settings for a consent value, or null (nothing is collected) unless consent is an explicit
 * opt-in. uploadToServer is false in EVERY state and no endpoint exists, so opting in never uploads an old or new
 * report; memoryDumps/crashReporter are false in every state because Crashpad minidumps cannot be scrubbed.
 */
export function crashCollectionSettings(consent: unknown, extra: unknown): CrashCollectionSettings | null {
  if (ownValue(consent, 'optIn') !== true) return null;
  return Object.freeze({ uploadToServer: false, memoryDumps: false, crashReporter: false, extra: Object.freeze(crashExtra(extra)) });
}

type ConsentHandlers = Pick<CapabilityHandlers, 'diagnostics.consent' | 'diagnostics.setConsent'>;
/**
 * The diagnostics.* capability handlers. Consent is persisted through `save` before it is reported or applied; a
 * failed save is logged redacted and refused (the dispatcher hides the detail), and the reported state stays the
 * persisted one. `onChange` applies a saved change to crash collection at once, for every process of this launch;
 * collectingThisSession reports what collection is doing now.
 */
export function createDiagnosticsHandlers(deps: { initial: DiagnosticsConsent; save: (consent: DiagnosticsConsent) => void;
  log: DiagnosticLog; onChange?: (optIn: boolean) => void }): ConsentHandlers {
  let optIn = deps.initial.optIn === true;
  const state = () => ({ schemaVersion: consentSchemaVersion, optIn, collectingThisSession: optIn });
  return Object.freeze({
    'diagnostics.consent': () => state(),
    'diagnostics.setConsent': (request: { optIn: boolean }) => {
      try { deps.save({ optIn: request.optIn }); } catch (error) { deps.log('consent.save-failed', error); throw new Error('consent not saved'); }
      optIn = request.optIn; deps.onChange?.(optIn); deps.log('consent.changed');
      return state();
    },
  });
}

export type CrashRecorder = (event: DiagnosticEvent, details?: unknown, error?: unknown) => void;
/** The process events the wiring listens on (node's `process` satisfies it through EventEmitter.on). */
export interface DiagnosticsProcess { on(event: string, listener: (...args: any[]) => void): unknown }
export interface PrivateDiagnostics {
  readonly log: DiagnosticLog; readonly recordCrash: CrashRecorder; readonly handlers: ConsentHandlers; readonly collecting: () => boolean;
}
/**
 * The production diagnostics wiring main.ts runs (and test/fixtures/diagnostics/crash-child.mjs runs in a real
 * crashing process): the redacting log on `sink`, the consent handlers, and a crash recorder that appends one
 * crashRecord() line through `appendCrash` only while consent is an explicit opt-in. A main-process uncaught
 * exception is logged, recorded and exits(1); an unhandled rejection is logged and recorded. Recording never throws.
 * `available` is false when no diagnostics cipher could be opened (unavailable OS encryption, a Linux basic_text
 * backend, or a store awaiting recovery): consent can then never be saved, so BOTH diagnostics.* handlers refuse and
 * the renderer shows the setting as unavailable instead of an opted-out toggle whose every change fails.
 * With `early` (main.ts) the process handlers are guardProcessEarly()'s, already registered, and this composition is
 * attached to them; with `proc` (test/fixtures/diagnostics/crash-child.mjs) it registers its own.
 */
export function startPrivateDiagnostics(deps: ({ proc: DiagnosticsProcess } | { early: EarlyProcessGuard }) & { consent: unknown;
  extra: unknown; available: boolean; save: (consent: DiagnosticsConsent) => void; sink: (line: string) => void;
  appendCrash: (line: string) => void; exit: (code: number) => void; clock?: () => Date }): PrivateDiagnostics {
  const clock = deps.clock ?? (() => new Date());
  const log = createDiagnosticLog(deps.sink, clock);
  let settings = crashCollectionSettings(deps.consent, deps.extra);
  const recordCrash: CrashRecorder = (event, details, error) => {
    if (settings === null) return;
    try { deps.appendCrash(JSON.stringify(crashRecord(event, details, error, settings.extra, clock()))); } catch { /* never rethrow */ }
  };
  const unavailable = (): never => { throw new Error('diagnostics unavailable'); };
  const handlers: ConsentHandlers = deps.available === true
    ? createDiagnosticsHandlers({ initial: { optIn: settings !== null }, save: deps.save, log,
      onChange: (optIn) => { settings = crashCollectionSettings({ optIn }, deps.extra); } })
    : Object.freeze({ 'diagnostics.consent': unavailable, 'diagnostics.setConsent': unavailable });
  const composed: PrivateDiagnostics = Object.freeze({ log, recordCrash, handlers, collecting: () => settings !== null });
  if ('early' in deps) deps.early.attach(composed);
  else {
    deps.proc.on('uncaughtException', (error) => {
      log('main.uncaught-exception', error); recordCrash('main.uncaught-exception', { type: 'main' }, error); deps.exit(1);
    });
    deps.proc.on('unhandledRejection', (reason) => { log('main.unhandled-rejection', reason); recordCrash('main.unhandled-rejection', { type: 'main' }, reason); });
  }
  return composed;
}

/** The most main-process events seen before composition that are kept for recording once consent is known. */
export const maxEarlyCrashes = 8;
export interface EarlyProcessGuard { attach(diagnostics: PrivateDiagnostics): void }
/**
 * The main-process uncaughtException / unhandledRejection handlers, registered ONCE and synchronously at the app entry,
 * before the diagnostics composition (the OS keychain unwrap) settles. Until attach(), each event is logged through the
 * redacting logger on `sink` (an uncaught exception then exits(1)) and at most maxEarlyCrashes are kept, since consent
 * is unknown; attach() records the kept ones through the composition's consent-gated recordCrash, and every later event
 * goes to the composition's log and recordCrash. Nothing here throws into the caller.
 */
export function guardProcessEarly(deps: { proc: DiagnosticsProcess; sink: (line: string) => void; exit: (code: number) => void;
  clock?: () => Date }): EarlyProcessGuard {
  const early = createDiagnosticLog(deps.sink, deps.clock);
  let attached: PrivateDiagnostics | null = null;
  const pending: Array<{ event: DiagnosticEvent; error: unknown }> = [];
  const seen = (event: DiagnosticEvent, error: unknown): void => {
    if (attached !== null) { attached.log(event, error); attached.recordCrash(event, { type: 'main' }, error); return; }
    early(event, error);
    if (pending.length < maxEarlyCrashes) pending.push({ event, error });
  };
  deps.proc.on('uncaughtException', (error) => { seen('main.uncaught-exception', error); deps.exit(1); });
  deps.proc.on('unhandledRejection', (reason) => { seen('main.unhandled-rejection', reason); });
  return Object.freeze({
    attach(diagnostics: PrivateDiagnostics) {
      if (attached !== null) return;
      attached = diagnostics;
      for (const { event, error } of pending.splice(0)) diagnostics.recordCrash(event, { type: 'main' }, error);
    },
  });
}
