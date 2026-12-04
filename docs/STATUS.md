# Test status (v0.1.0)

Verified by running it (GitHub Actions, windows-latest, real stable-diffusion.cpp engine, real BK-SDM Tiny Q4 model from Hugging Face):
- text to image, seed reproducibility, batch seeds, image to image, inpaint with mask, history, cancel, error message, 4x ESRGAN upscale (15/15 checks, tests/e2e.mjs)
- packaged app launches on Windows, opens its window, finds the bundled engine ("Engine ready"), screenshot saved by CI
- 9 unit tests: hardware plans, model family detection, request validation, character merge, sd-cli argument building, ComfyUI workflow graph, ComfyUI and A1111 protocol against mock servers, HF parsing

Not verified yet:
- Output quality with real SD 1.5 / SDXL / FLUX models (only the tiny pipeline-test model was run)
- LoRA, ControlNet, outpaint, reference image and character consistency with a real model
- CUDA and Vulkan engine builds, low-VRAM flags on a real small GPU
- ComfyUI, A1111 and OpenAI-compatible backends against real servers (mock protocol tests only)
- Colab and Kaggle notebooks
- The installer's install/uninstall flow, SmartScreen behavior (exe is unsigned)
