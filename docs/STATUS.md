# Test status (v0.2.3)

Everything below was run on a GitHub Actions windows-latest runner (4 vCPU, 16 GB RAM, no GPU, so the CPU tier) with the real stable-diffusion.cpp engine (master-1187-5fdf590). Nothing was run on a GPU.

## Verified by running it
- Core pipeline (BK-SDM Tiny): txt2img, seeds, batch, img2img, inpaint, history, cancel, error messages, 4x ESRGAN upscale. 15/15 checks.
- Adult content management: 27/27 checks in CI (real-person and minor blocks, adult-only OC profiles, no bundled explicit models). These are text and profile checks, not image recognition.
- Model importer: architecture detection 21/21 on real model headers; 38 unit tests pass (v0.2.3).
- Packaged app launches on Windows and finds the bundled engine.

## Real model load tests (images viewed by eye)
| Architecture | Result | Time (CPU) |
|---|---|---|
| SD 1.5, 384px | PASS, good image | 229 s |
| SD 1.5 + LCM-LoRA | PASS | 118 s |
| SD 1.5 + textual inversion embedding | PASS | 214 s |
| SD 1.5 + ControlNet canny | PASS, output follows the control image | 283 s |
| SDXL-Turbo GGUF Q8, 512px | PASS, good image | 133 s |
| Pony (SDXL tensors) | PASS, good image | about 525 s |
| NoobAI-XL v1.1 (SDXL tensors) | PASS at 20 steps, cfg 6, tag-style prompt: coherent sunset lake scene, somewhat artifacty. At 8 steps it produced garbage. | 1475 s |
| Illustrious-XL v0.1 | 8 steps produced garbage. The 20-step rerun (run 47341432373, 2026-12-04) was cancelled at the 70-minute job time limit and produced no image. Illustrious is NOT proven to generate. | not run |
| FLUX schnell GGUF Q2_K | Import and detection PASS (FLUX detected from GGUF tensors, 16-channel VAE, encoders sorted). Generation NOT tested: the CI job was cancelled at its time limit during model downloads (about 70 min), before generating. FLUX is NOT proven to generate. | not run |

### Why that run shows red
Run 47341432373 is marked failure, but neither job is a test failure. The noobai job printed "6/6 checks passed for noobai" and then exited 1 in the same step, so the red status is a bug in the load-test script's exit code. The illustrious job was cancelled at the 70-minute job time limit. Neither job has a green run to point at, so treat the load-test table as evidence from the logs and the saved images, not from the check marks.

## Known issues
- v0.2.0 had a UI bug: the Create panel stopped rendering after the Model field, so there was no Generate button. Fixed in v0.2.1 (the button is now also pinned to the bottom of the panel). Found by running the UI, which the earlier CI tests did not cover; all 7 views now load without errors in a headless browser check.
- Illustrious and NoobAI need many steps (20+) and booru-style prompts. With few steps the output is noise. On CPU that is 20+ minutes per image, which is why Illustrious at 20 steps runs past the CI job limit.
- v0.2.2 and v0.2.3 fixed safeguard false positives. A character's fixed description saying "do not recreate, resemble, or attempt to identify any real person" was being blocked as a real-person prompt. A negated soft term (real person, real people, celebrity, famous actor) in the same sentence is now ignored, and the check runs only on positive text (prompt, extra text, character prompt, character name), not the negative prompt or notes. Deepfake, face swap, nudify, "my coworker" and "photo of a real person" are still blocked in every case. 38 unit tests cover this (tests/safeguards.test.mjs). These are text and profile checks, not image recognition.
- Pony, Illustrious and NoobAI lineage is guessed from file name, metadata and tags. By tensors they are all SDXL.
- The app is unsigned. Windows SmartScreen will warn: choose "More info" then "Run anyway".
- The installer's install/uninstall flow was not tested.

## Not verified
- CUDA and Vulkan builds, low-VRAM flags on a real GPU
- IP-Adapter generation (the engine has none)
- ComfyUI, A1111 and OpenAI-compatible backends against real servers (mock protocol tests only)
- LyCORIS generation, SD 2.x, SD3, other architectures (detect-only)
- Colab and Kaggle notebooks

## v0.2.4: model quality, presets and first-run setup
- New per-architecture presets (`core/quality.js`): SDXL 1024/30/CFG 6/DPM++ 2M, SD 1.5 512/28/CFG 7, FLUX schnell 4/CFG 1, turbo/LCM 6 steps/CFG 1.5, and a negative prompt filled in by default. Applied by the Create view when a model is chosen, and used as the fallback for API callers that leave the fields out.
- New GPU-class catalog entries with real sizes and licenses: SDXL base fp16 (6.6 GB), SDXL base Q8_0 (4.8 GB), SDXL base Q4_0 (3.7 GB), RealVisXL V4.0 fp16 (6.6 GB), FLUX schnell Q3_K_S (4.9 GB).
- First-run setup downloads the model that fits the detected card by itself, with a progress bar (`POST /api/setup/auto`, `GET /api/setup`). No usable GPU still gets the small CPU model, labelled as rough.
- 44 unit tests pass (6 new: presets, turbo handling, hardware size clamp, catalog integrity, starter picker).
- Not tested here: generation on a real RTX 3060. The comparison images were produced on a GitHub Actions CPU runner; timings there are not timings on his machine.

## v0.2.5: preset detection for files the inspector cannot classify
The v0.2.4 comparison run exposed a real bug: the SDXL Q8 GGUF came back from the inspector as an unidentified file, so it was given the generic preset (768px, 24 steps, CFG 7, euler_a) instead of the SDXL preset. The image was still good, which is exactly how this kind of bug survives unnoticed. `inferFamily()` in `core/quality.js` now falls back to the file name when the detector returns nothing, and the family `unknown` is no longer accepted as an answer. Regression test added: an undetected `sdxl-base-1.0-Q8_0.gguf` must get 1024 / 30 steps / CFG 6 / DPM++ 2M. 45 unit tests pass.
