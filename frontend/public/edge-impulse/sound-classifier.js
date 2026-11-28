var Module = {
  onRuntimeInitialized() {
    if (Module.init() !== 0) throw new Error("Edge Impulse initialization failed");
    const properties = Module.get_properties();
    const { frequency, frame_sample_count: frameSize, slice_size: hopSize } = properties;
    const threshold = Math.max(0.9, properties.classification_threshold);
    properties.delete();

    const pointer = Module._malloc(frameSize * Float32Array.BYTES_PER_ELEMENT);
    if (!pointer) throw new Error("Edge Impulse audio buffer allocation failed");

    self.onmessage = ({ data: samples }) => {
      Module.HEAPF32.set(samples, pointer / Float32Array.BYTES_PER_ELEMENT);
      const result = Module.run_classifier(pointer, frameSize, false);
      let detection = null;
      try {
        if (result.result !== 0) throw new Error(`Edge Impulse classification failed: ${result.result}`);
        let label = "";
        let confidence = -Infinity;
        for (let i = 0; i < result.size(); i++) {
          const score = result.get(i);
          if (score.value > confidence) {
            label = score.label;
            confidence = score.value;
          }
          score.delete();
        }
        if (label === "screams" && confidence >= threshold) detection = { label, confidence };
      } finally {
        result.delete();
      }
      self.postMessage({ detection });
    };
    self.postMessage({ frequency, frameSize, hopSize });
  },
};

importScripts("edge-impulse-standalone.js");
