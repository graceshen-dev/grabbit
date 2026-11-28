/// <reference types="vite/client" />

type Detection = { label: string; confidence: number };
type WorkerMessage =
  | { frequency: number; frameSize: number; hopSize: number }
  | { detection: Detection | null };

export function listenForAlertSounds(
  stream: MediaStream,
  onDetection: (detection: Detection) => Promise<void>,
  onError: (error: unknown) => void,
) {
  const assets = `${import.meta.env.BASE_URL}edge-impulse/`;
  const worker = new Worker(`${assets}sound-classifier.js`);
  let context: AudioContext | undefined;
  let stopped = false;
  let classifying = false;
  let triggering = false;
  let triggered = false;

  const stop = () => {
    stopped = true;
    worker.terminate();
    if (context) void context.close().catch(() => {});
  };

  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    onError(error);
  };

  worker.onerror = fail;
  worker.onmessage = async ({ data }: MessageEvent<WorkerMessage>) => {
    if (stopped) return;
    if ("detection" in data) {
      classifying = false;
      if (!data.detection || triggering || triggered) return;
      triggering = true;
      try {
        await onDetection(data.detection);
        triggered = true;
      } catch (error) {
        if (!stopped) onError(error);
      } finally {
        triggering = false;
      }
      return;
    }

    try {
      context = new AudioContext({ sampleRate: data.frequency });
      await context.audioWorklet.addModule(`${assets}audio-window.js`);
      if (stopped) return;

      const source = context.createMediaStreamSource(stream);
      const capture = new AudioWorkletNode(context, "edge-impulse-audio-window", {
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: data,
      });
      capture.onprocessorerror = fail;
      capture.port.onmessage = ({ data: frame }: MessageEvent<Float32Array>) => {
        if (stopped || classifying || triggering || triggered) return;
        classifying = true;
        worker.postMessage(frame, [frame.buffer]);
      };
      // Keep the processor active. Its output is silent.
      source.connect(capture).connect(context.destination);
      await context.resume();
    } catch (error) {
      fail(error);
    }
  };

  return stop;
}
