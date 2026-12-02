import { loadStoriesUi, storedStory } from './stories-ui.mjs';
import { storiesViewerBoundary } from '../../../dist/main/stories-viewer-boundary.js';
import { vector } from '../sync/phone.mjs';

export const now = 1_800_000_000_000, hour = 3_600_000;
export const mara = '00000000-0000-4000-8000-000000000001';
const snapshot = JSON.parse(vector.snapshot);
export const tenants = snapshot.groups[0].groupId;
export const other = snapshot.groups[0].members.find((member) => member.role === 'member').aci;
export const tomato = 'First tomatoes of the year. Bring a bag Saturday.';
export const maraSeed = () => {
  const seed = [3, 2, 1].map((age, i) => storedStory({ authorAci: mara, timestamp: now - age * hour, viewed: i === 0 }));
  seed[1].text.body = tomato;
  return seed;
};
export const names = { direct: new Map([[mara, 'Mara Okafor']]), groups: new Map([[tenants, 'Tenants Union']]) };
export async function opened({ seed = maraSeed(), ports, ...options } = {}) {
  let viewer;
  const ui = await loadStoriesUi({ seed, now, snapshot, titles: names, ...options, members: () => [mara, other].map((aci) => ({ aci, row: { kind: 'direct' } })),
    viewerHandlers: (stories, revokePixels, playbackNow) => {
      viewer = storiesViewerBoundary({ service: () => stories, members: () => [], allowed: () => true, revokePixels, playbackNow, ...ports });
      return viewer.handlers;
    } });
  await ui.link();
  const rail = ui.by('rail-stories');
  rail.focus();
  if (!ui.key('Enter', rail).defaultPrevented) ui.click(rail); // Native button activation, also driven in the Electron layout probe.
  await ui.idle('initial Stories selection');
  return { ...ui, viewer };
}
export const v = (ui, id) => ui.by(`story-viewer-${id}`);
export const position = (ui) => v(ui, 'subtitle').textContent;
export const selected = (ui) => [...ui.rows('stories-new'), ...ui.rows('stories-viewed')].filter((row) => row.getAttribute('aria-current') === 'true');

const privateAttachment = (contentType, duration) => ({
  attachmentId: tenants, contentType, key: Buffer.alloc(32, 5).toString('base64'), nonce: Buffer.alloc(12, 6).toString('base64'),
  digest: Buffer.alloc(32, 7).toString('base64'), viewOnce: false, size: 16, ...(duration === undefined ? {} : { duration }),
});
export const withMedia = (kind, duration) => {
  const seed = maraSeed();
  Object.assign(seed[1], { text: null, attachment: privateAttachment(kind, duration), caption: 'A caption' });
  return seed;
};
