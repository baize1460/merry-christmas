import { FilesetResolver, HandLandmarker } from './vision_bundle.mjs';
let detector;
self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      const files = await FilesetResolver.forVisionTasks(new URL('.', import.meta.url).href, true);
      detector = await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: new URL('./hand_landmarker.task', import.meta.url).href, delegate: 'CPU' },
        canvas: new OffscreenCanvas(640, 480), runningMode: 'VIDEO', numHands: 1,
        minHandDetectionConfidence: .6, minHandPresenceConfidence: .6, minTrackingConfidence: .65
      });
      self.postMessage({ type: 'ready' });
    } catch (error) { self.postMessage({ type: 'error', error: error.message }); }
  }
  if (data.type === 'frame') {
    try {
      if (!detector) throw new Error('Detector not ready');
      const start = performance.now();
      const result = detector.detectForVideo(data.bitmap, data.time);
      self.postMessage({ type: 'result', points: result.landmarks[0] || null, inferenceMs: performance.now() - start });
    } catch (error) { self.postMessage({ type: 'error', error: error.message }); }
    finally { data.bitmap.close(); }
  }
};
