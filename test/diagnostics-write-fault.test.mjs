import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { openDiagnosticsCipher, diagnosticsCipher } from '../dist/main/diagnostics-crypto.js';
import test from 'node:test';
test('wrapped keys survive short filesystem writes and restart', async () => {
const fixture=diagnosticsCipher(Buffer.alloc(32,73));
const provider={isAsyncEncryptionAvailable:async()=>true, encryptStringAsync:async text=>Buffer.from(fixture.encrypt(text)), decryptStringAsync:async bytes=>({result:fixture.decrypt(bytes.toString())})};
const dir=mkdtempSync(join(tmpdir(),'diagnostics-short-write-'));
const original=fs.writeSync;
fs.writeSync=(fd,data,...args)=> {const offset=Buffer.isBuffer(data)?(args[0]??0):0;return original(fd,Buffer.isBuffer(data)?data.subarray(offset,offset+1):data.slice(0,1));};
syncBuiltinESMExports();
try {const first=await openDiagnosticsCipher(dir,provider,'darwin');fs.writeSync=original;syncBuiltinESMExports();const next=await openDiagnosticsCipher(dir,provider,'darwin');assert.equal(next.decrypt(first.encrypt('restart-proof')),'restart-proof');console.log('PASS: wrapped key survives forced short writes and restart');}
finally {fs.writeSync=original;syncBuiltinESMExports();rmSync(dir,{recursive:true,force:true});}

});
