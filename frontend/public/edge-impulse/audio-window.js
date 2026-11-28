class EdgeImpulseAudioWindow extends AudioWorkletProcessor {
  constructor({ processorOptions: { frameSize, hopSize } }) {
    super();
    this.frame = new Float32Array(frameSize);
    this.hopSize = hopSize;
    this.offset = 0;
    this.blockSize = Math.round(sampleRate * 0.02);
    this.blockSamples = 0;
    this.blockEnergy = 0;
    this.baseline = 0;
    this.warmupBlocks = 25;
    this.loudBlocks = 0;
    this.samplesSinceSpike = Infinity;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (const sample of channel) {
      // The model expects PCM amplitudes in the signed 16-bit range.
      this.frame[this.offset++] = sample * 32768;
      this.samplesSinceSpike++;
      this.blockEnergy += sample * sample;
      if (++this.blockSamples === this.blockSize) {
        const rms = Math.sqrt(this.blockEnergy / this.blockSize);
        if (this.warmupBlocks > 0) {
          this.baseline += (rms - this.baseline) / (26 - this.warmupBlocks);
          this.warmupBlocks--;
        } else if (rms >= Math.max(0.18, this.baseline * 4)) {
          // Keep the pre-spike baseline and require 120 ms of sustained volume.
          if (++this.loudBlocks === 6) this.samplesSinceSpike = 0;
        } else {
          this.loudBlocks = 0;
          this.baseline += (rms - this.baseline) * 0.05;
        }
        this.blockSamples = 0;
        this.blockEnergy = 0;
      }
      if (this.offset === this.frame.length) {
        if (this.samplesSinceSpike + 6 * this.blockSize <= this.frame.length) {
          const window = this.frame.slice();
          this.port.postMessage(window, [window.buffer]);
        }
        this.frame.copyWithin(0, this.hopSize);
        this.offset -= this.hopSize;
      }
    }
    return true;
  }
}

registerProcessor("edge-impulse-audio-window", EdgeImpulseAudioWindow);
