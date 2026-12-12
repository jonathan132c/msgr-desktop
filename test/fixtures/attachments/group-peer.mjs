// TEST BUILD ONLY (MSGR-6.13-DESKTOP): the iOS producer of a group attachment, played by a real-libsignal peer device
// (fixtures/messages/peers.mjs) over the attachments harness: it hands this computer its sender key 1:1 (MSGR-6.3-IOS), then
// groupSeals a document in the shape of msgr-ios's "Group photo attachment" vector (docs/content-schema.md). Only the pointer values
// of the object it uploaded (attachmentId, digest, key, nonce, size) replace the vector's, so contentType, the declared width and
// height and the absence of a fileName stay exactly what iOS sends. Shared by the receive and UI suites.
import { readFile } from 'node:fs/promises';
import { bob, groupId } from '../messages/harness.mjs';

/** docs/content-schema.md's group-photo-attachment vector line (copied from msgr-ios; test/group-attachments-contract.test.mjs pins it to the codec). */
export const vectorLine = (await readFile(new URL('../../../docs/content-schema.md', import.meta.url), 'utf8')).match(/```json vector=group-photo-attachment[^\n]*\n([^\n]*)\n```/)[1];

/** The vector's document with the pointer values of a real upload of `bytes`; `body` null = no caption (the camera capture). */
export function iosShaped(a, bytes, { timestamp, body, group = groupId }) {
  const f = a.peerUpload(bytes, { timestamp }).attachments[0], doc = JSON.parse(vectorLine);
  Object.assign(doc.attachments[0], { attachmentId: f.attachmentId, digest: f.digest, key: f.key, nonce: f.nonce, size: f.size });
  doc.timestamp = timestamp; doc.groupId = group;
  if (body === null) delete doc.body; else if (body !== undefined) doc.body = body;
  return doc;
}
/** `aci`'s first device (Bob by default, an active member of Book club) pairs from this computer's prekeys and hands it his sender key 1:1. */
export async function memberHandsOff(a, aci = bob) {
  const device = a.f.device(aci, 1);
  await a.f.pairWith(device);
  await a.f.deliver([await a.f.frame(device, await device.distribution(groupId))]);
  return device;
}
/** One group copy of `doc` from `device`, delivered through the production receive path (options: harness groupPeerSend's). */
export const groupSend = async (a, device, doc, options) => a.f.deliver([await a.groupPeerSend(device, JSON.stringify(doc), options)]);
