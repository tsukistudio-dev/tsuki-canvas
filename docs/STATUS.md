# Test status (v0.2.1)

Everything below was run on a GitHub Actions windows-latest runner (4 vCPU, 16 GB RAM, no GPU, so the CPU tier) with the real stable-diffusion.cpp engine (master-1187-5fdf590). Nothing was run on a GPU.

## Verified by running it
- Core pipeline (BK-SDM Tiny): txt2img, seeds, batch, img2img, inpaint, history, cancel, error messages, 4x ESRGAN upscale. 15/15 checks.
- Adult content management: 27/27 checks in CI (real-person and minor blocks, adult-only OC profiles, no bundled explicit models). These are text and profile checks, not image recognition.
- Model importer: architecture detection 21/21 on real model headers; 36 unit tests pass.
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
| Illustrious-XL v0.1 | 8 steps produced garbage. The 20-step rerun had not finished when v0.2.0 was cut: result unknown. | unknown |
| FLUX schnell GGUF Q2_K | Import and detection PASS (FLUX detected from GGUF tensors, 16-channel VAE, encoders sorted). Generation NOT tested: the CI job was cancelled at its time limit during model downloads (about 70 min), before generating. FLUX is NOT proven to generate. | not run |

## Known issues
- v0.2.0 had a UI bug: the Create panel stopped rendering after the Model field, so there was no Generate button. Fixed in v0.2.1 (the button is now also pinned to the bottom of the panel). Found by running the UI, which the earlier CI tests did not cover; all 7 views now load without errors in a headless browser check.
- Illustrious and NoobAI need many steps (20+) and booru-style prompts. With few steps the output is noise. On CPU that is 20+ minutes per image.
- Pony, Illustrious and NoobAI lineage is guessed from file name, metadata and tags. By tensors they are all SDXL.
- The app is unsigned. Windows SmartScreen will warn: choose "More info" then "Run anyway".
- The installer's install/uninstall flow was not tested.

## Not verified
- CUDA and Vulkan builds, low-VRAM flags on a real GPU
- IP-Adapter generation (the engine has none)
- ComfyUI, A1111 and OpenAI-compatible backends against real servers (mock protocol tests only)
- LyCORIS generation, SD 2.x, SD3, other architectures (detect-only)
- Colab and Kaggle notebooks
