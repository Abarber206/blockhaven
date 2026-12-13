// Builds sound banks off the main thread for audio.js (pure math, no Web Audio needed here).
import { generate } from './audio.js';

self.onmessage = (e) => {
  const { names, sr } = e.data;
  for (const name of names) {
    const takes = generate(name, sr);
    self.postMessage({ name, takes }, takes.flat().map((d) => d.buffer));
  }
};
