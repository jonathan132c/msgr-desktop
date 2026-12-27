// Where the MSGR-16.14-DESKTOP suites find the code they pin. By default this checkout; MSGR_RELEASE_SUBJECT=<dir> points them at a tree laid out like
// the repository root (dist/, scripts/, .github/, contracts/). test/fixtures/release/prefix-red-msgr-16-14.mjs uses it to run the same suites against the
// BASE tree, where none of these files exist, so the retained pre-fix log is the suites' own red run and not a claim.
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('../../../', import.meta.url));
const override = process.env.MSGR_RELEASE_SUBJECT;
export const checkout = here;
export const root = override ? (isAbsolute(override) ? override : join(here, override)) : here;
/** The absolute path of a repo-relative file in the subject tree. */
export const subjectPath = (relative) => join(root, relative);
/** Imports one compiled main-process module of the subject (dist/main/<name>). */
export const importDist = (name) => import(pathToFileURL(subjectPath(`dist/main/${name}`)).href);
/** Imports one script of the subject (scripts/<name>). */
export const importScript = (name) => import(pathToFileURL(subjectPath(`scripts/${name}`)).href);
