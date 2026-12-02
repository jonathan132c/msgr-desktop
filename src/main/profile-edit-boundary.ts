import type { PictureChoice, ProfileEdit } from './profile-edit.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The own-profile editor's typed boundary (MSGR-15.1-DESKTOP): Settings > Profile and onboarding's profile step.
 *   profiles.editView {} -> {state ready | unavailable, name, about, picture none | set | unknown | picked}: the prefill;
 *   profiles.pickPicture {} -> {state picked | none | refused | unsupported | failed | unavailable}: the OS picker runs in
 *     the main process, the file is checked and stripped in the isolated media worker, the renderer gets a word only;
 *   profiles.editSave {name, about, picture keep | new | remove} -> {state saved | refused | picture | upload | rejected |
 *     offline | failed | unavailable}: the text goes to the shared codec as typed (it alone validates).
 * Strings and state words only: never a key, ciphertext, aci, path, URL, avatarKey or picture byte crosses. security.ts
 * refuses a request off its schema (and a picture word off the closed list) before any handler runs.
 */
type View = CapabilityContract['profiles.editView']['response'];
export function profileEditBoundary(service: () => ProfileEdit | null): CapabilityHandlersFor<'profiles.editView' | 'profiles.editSave' | 'profiles.pickPicture'> {
  return Object.freeze({
    'profiles.editView': (): View => {
      const view = service()?.view();
      return view ? { schemaVersion: 1, ...view } : { schemaVersion: 1, state: 'unavailable', name: '', about: '', picture: 'none' };
    },
    'profiles.pickPicture': async () => ({ schemaVersion: 1, state: (await service()?.pickPicture()) ?? 'unavailable' }),
    'profiles.editSave': async ({ name, about, picture }: { name: string; about: string; picture: string }) =>
      ({ schemaVersion: 1, state: (await service()?.save(name, about, picture as PictureChoice)) ?? 'unavailable' }),
  });
}
