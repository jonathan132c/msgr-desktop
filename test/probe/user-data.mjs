// Probe-only profile isolation (MSGR-16.15-DESKTOP). test/probe/launcher.mjs imports this BEFORE the production
// main process: dist/main/main.js reads the diagnostics consent from userData while it evaluates, so the path must be
// set first. The probe then starts from a never-configured profile and never reads or writes the operator's own.
import { app } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const probeProfile = mkdtempSync(join(tmpdir(), 'msgr-probe-profile-'));
app.setPath('userData', probeProfile);
