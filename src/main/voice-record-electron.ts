import * as electron from 'electron';
import { createElectronRecording } from './voice-record-host.js';

export { voiceRecordPartition } from './voice-record-host.js';
export const { capture: electronCapture, list: electronMicrophones } = createElectronRecording(electron);
