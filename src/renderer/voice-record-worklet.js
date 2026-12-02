'use strict';
class VoiceInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(1024);
    this.used = 0;
    this.frames = 0;
    this.finishing = false;
    this.port.onmessage = ({ data }) => {
      if (data !== 'finish' || this.finishing) return;
      this.finishing = true;
      if (this.used) this.emit();
      this.port.postMessage(null);
    };
  }
  emit() {
    const samples = this.samples;
    this.samples = new Float32Array(1024); this.used = 0; this.frames++;
    this.port.postMessage(samples, [samples.buffer]);
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!this.finishing && channel && this.frames < 28125) {
      for (const sample of channel) {
        this.samples[this.used++] = sample;
        if (this.used === 1024) this.emit();
      }
    }
    return true;
  }
}
registerProcessor('voice-input', VoiceInput);
