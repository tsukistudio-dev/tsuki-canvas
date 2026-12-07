# Tsuki Canvas

A free, open-source, local-first desktop studio for AI image generation and editing. No account, no subscription, no paid API. Windows 11 desktop app (Electron) over a small Node core with swappable backends.

## What it does

| Area | Support |
|---|---|
| Models | SD 1.x/2.x, SDXL, SD3, FLUX (GGUF or safetensors) through the built-in engine; anything your ComfyUI or A1111 server has |
| Backends | **Built-in** (stable-diffusion.cpp: CPU, CUDA, Vulkan), **ComfyUI** (local or remote), **A1111/Forge API**, optional **OpenAI-compatible API** |
| Modes | Text to image, image to image, inpainting, outpainting, upscaling (ESRGAN), reference image |
| Control | Negative prompt, steps, CFG, sampler, scheduler, CLIP skip, seed (lock, reuse, auto-increment in batches), batch, LoRA stack with weights, ControlNet (model, control image, strength) |
| Characters | Saved description + negative + LoRAs + seed lock + optional reference start |
| Library | History with full parameters, favorites, search, "reuse settings", presets |
| Models tab | Scan local folders, import (copy or link), Hugging Face search and download (resumable, token for gated repos), one-click starter downloads with license shown |
| Hardware | Detects CPU, RAM, NVIDIA/AMD/Intel GPU and picks CUDA, Vulkan or CPU engine and low-VRAM flags (offload to RAM, tiled VAE, CLIP on CPU) |
| Cloud | Colab and Kaggle notebooks that start ComfyUI behind a tunnel; point the app at the URL |

The app adds no content filter of its own. Models keep their own licenses and any API backend keeps its provider's rules.

## Models and mature content
- Universal model importer with header-based architecture detection (SD 1.x/2.x, SDXL and its Pony/Illustrious/NoobAI lineages, FLUX, SD3, LoRA/LyCORIS, VAE, ControlNet, IP-Adapter, embeddings, GGUF), Hugging Face and Civitai import, ComfyUI workflow import: [docs/MODELS.md](docs/MODELS.md)
- Optional age-gated private workspace for adult original characters, with non-removable safeguards: [docs/MATURE.md](docs/MATURE.md)
- What was actually tested: [docs/STATUS.md](docs/STATUS.md)

## Install

Download `TsukiCanvas-*-nsis.exe` (installer) or `*-portable.exe` from the Releases page or the latest Actions run. The CPU engine is bundled. On first start, Settings > "Install / update engine" fetches the CUDA or Vulkan build that matches your GPU. Windows SmartScreen may warn because the exe is not code-signed.

On first launch the app picks a model that suits your graphics card and downloads it itself, with a progress bar: SDXL base (fp16 on 12 GB and up, Q8 or Q4 GGUF on smaller cards). On a machine with no usable GPU it installs a small CPU model instead, and says plainly that the images will be rough. You can also pick anything else in **Models**: RealVisXL (photoreal SDXL), FLUX.1 schnell (Q3 or Q4), or your own files.

## Run from source

```
npm install
npm run fetch-engine
npm start            # desktop app
npm run server       # headless: http://127.0.0.1:7861 (--host 0.0.0.0 --token SECRET for remote use)
npm test             # unit tests
TSUKI_HOME=/tmp/x TSUKI_SD_BIN=bin/sd-cli node tests/e2e.mjs --full   # real model, real engine
```

## Architecture

```
ui/            vanilla JS single page app (no build step)
electron/      window shell, file dialogs
core/server.js REST + SSE, localhost only (Host/Origin checked), optional bearer token for remote
core/engine.js job queue, request validation, character merge, history writes
core/providers sdcpp | comfyui | a1111 | openai (same interface: generate(req, ctx))
core/models.js folder scan, safetensors header family detection, catalog
core/downloader.js Hugging Face search/files/resumable download
core/hardware.js detection and plan
```

Add a backend: create `core/providers/<name>.js` exporting `generate(req, ctx)` and `test(settings)`, register it in `core/engine.js`.

## Honest limits

See `docs/STATUS.md` for what has been tested and what has not.
