# MediaPipe Pose Landmarker

The workspace panel loads these files from the same site when the user starts the camera.

- MediaPipe Tasks Vision JS and WebAssembly, Google LLC, Apache-2.0. Unmodified files from the [official npm package, version 0.10.35](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.35). This version predates the Web SDK's usage telemetry. The default classic loader selects the matching SIMD or non-SIMD binary for the browser. [Upstream privacy discussion](https://github.com/google-ai-edge/mediapipe/issues/6306) · [Upstream repository](https://github.com/google-ai-edge/mediapipe) · [License](LICENSE.txt)
- BlazePose GHUM Lite pose landmarker bundle, Google, Apache-2.0. [Original model card and license](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20BlazePose%20GHUM%203D.pdf) · [Original version 1 model](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) · [Pose Landmarker documentation](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker?tab=Web)

| File | SHA-256 |
|---|---|
| vision_bundle.mjs | 55d7ab624fbb70dcc5adc4ae6d7ea9cfcb569139d3dbfbf2b1deafcb966bc0fe |
| wasm/vision_wasm_internal.js | e7fd9858e8e8f221d9b96eddc11f8e077f263e0b7bbd79d3cbe882b134274f8c |
| wasm/vision_wasm_internal.wasm | 6a5c64584c2ab61c763b6e204afbdbc7ce1caf7f5216187322bca8df94f646bc |
| wasm/vision_wasm_nosimd_internal.js | 438d1fe8ff7f4d946025bc211c291543c037d8a3785ed4eee60f1f521b236296 |
| wasm/vision_wasm_nosimd_internal.wasm | 8a3092d34c79d3f57e6ba8592105e8a90f6b07c27891ffecd14cca428bfd3e31 |
| pose_landmarker_lite.task | 59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a |
