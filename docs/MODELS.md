# Models: importing, detection, compatibility

Tsuki Canvas does not keep a fixed list of checkpoints. Any `.safetensors` or `.gguf` file can be imported. The app reads the file header (never the weights, and never a pickle) and works out what the file is.

## What can be imported
| Type | Folder | Notes |
|---|---|---|
| Checkpoints (SD 1.x/2.x, SDXL, SD3, FLUX, any fine-tune or merge) | `checkpoints` | full checkpoints, diffusion-model-only files and GGUF quantizations |
| LoRA, LyCORIS (LoHa, LoKr) | `loras` | base model and rank are read from tensor shapes |
| VAE | `vae` | 16-channel VAEs are identified as FLUX/SD3; 4-channel VAEs cannot be tied to a base from tensors |
| ControlNet | `controlnet` | |
| IP-Adapter | `ipadapter` | stored and detected. Generation with it needs ComfyUI. stable-diffusion.cpp has no IP-Adapter |
| Embeddings (textual inversion) | `embeddings` | |
| Text encoders (CLIP-L, CLIP-G, T5-XXL) | `encoders` | |
| Upscalers | `upscalers` | |
| ComfyUI workflows | Models > ComfyUI workflows | API-format JSON only |

Sources: a local file (copy or link), a Hugging Face repo or file URL, the Civitai catalog (public API), or any direct URL. Models > Hugging Face has an **Inspect** button that reads just the header over HTTP Range, so you can see the architecture, quantization and hardware fit before downloading gigabytes.

`.ckpt`, `.pt`, `.pth` and `.bin` are pickle files. Pickles can run code when loaded, so they are refused. Convert them to `.safetensors` first.

## How detection works
Rules look at tensor names and shapes, for example the cross-attention width of a UNet (768 = SD 1.x, 1024 = SD 2.x, 2048 = SDXL), `double_blocks`/`single_blocks` for FLUX, `lora_down`/`lora_A` for LoRA, `hada_`/`lokr_` for LyCORIS, `image_proj`/`ip_adapter` for IP-Adapter.

**Pony, Illustrious and NoobAI are SDXL.** Their tensors are identical in layout, so the app reports `SDXL` as the architecture (a tensor fact) and shows the lineage separately, taken from the file name, safetensors metadata or the Civitai base-model field. That line is labelled as not coming from tensors. Suggested settings (for example CLIP skip 2 for Pony-style models) are generic defaults for the lineage, not tested settings for your exact file.

If nothing matches, the file is reported as "unknown" with its top-level tensor prefixes. It is not guessed. You can still import it with a type you choose.

### Adding a new architecture without changing code
Drop a JSON file in `<data folder>/detectors/`:
```json
{ "id": "myarch", "kind": "checkpoints", "family": "myarch",
  "all": ["^blocks\\.\\d+\\.mixer"], "none": ["lora"], "label": "My architecture" }
```
`all` (every pattern must match some tensor name), `any`, `none` are regular expressions over tensor names. User rules run before the built-in ones. Whether a backend can actually run the new architecture is a separate question; the app only claims what it has verified (see below).

## What the app tells you about a file
Kind and architecture, confidence, precision and parameter count, GGUF quantization, companion files it needs (for example FLUX needs CLIP-L, T5-XXL and a 16-channel VAE unless the file is all-in-one), generic suggested steps/CFG/size/sampler/CLIP skip, license (from the file's metadata, else the base model's license, labelled as the base model's), an estimate of whether it fits this computer, and what each backend can do with it: `supported`, `unverified` or `no`, with the reason.

Content categories a model can produce are **not** detected. Nothing in a file header says that. The Models tab shows "not verified by this app" unless you add your own note.

## Compatibility checks
Before a local generation is queued, a LoRA or ControlNet whose base is definitely different from the chosen checkpoint (for example an SDXL LoRA on an SD 1.5 checkpoint) is refused with a clear message. If either file was not identified, no claim is made.

## Civitai
Uses the documented public REST API (`/api/v1/models`, versions, files, hashes). A free API key (Settings) is needed for many downloads. Preview images are never fetched. Listings Civitai marks mature are hidden unless you confirmed age in Settings > Mature content. After download the SHA-256 is checked against Civitai's hash and the file is deleted on mismatch. Only `.safetensors` and `.gguf` are imported.

## ComfyUI workflows
Export from ComfyUI with **Save (API Format)** and import it. The app finds the sampler, the positive and negative prompt nodes and every model the graph loads. On a run it replaces the prompt, negative prompt and seed and leaves the rest of your graph alone (tick the override option to also apply size, steps and CFG). "Check on ComfyUI server" lists custom nodes and model files the server is missing. The safeguards also read the text and images inside the workflow, so a workflow cannot be used to get around them.

## Test evidence
See [STATUS.md](STATUS.md) for which architectures were actually loaded and generated with, and which were only detected.

## Quality presets and the model the app picks for you
A model is only half of it: steps, CFG, sampler, resolution and the negative prompt have to suit the architecture, or even a good checkpoint produces mush. The app now keeps a preset per architecture (`core/quality.js`) and fills the form in as soon as a model is chosen.

| Architecture | Size | Steps | CFG | Sampler | Negative prompt |
|---|---|---|---|---|---|
| SD 1.5 class | 512 | 28 | 7 | DPM++ 2M | filled in |
| SDXL class (incl. Pony, Illustrious, NoobAI, RealVisXL, Juggernaut) | 1024 | 30 | 6 | DPM++ 2M | filled in |
| SD3 class | 1024 | 28 | 4.5 | Euler | none |
| FLUX schnell | 1024 | 4 | 1 | Euler | none (it ignores one) |
| Turbo / LCM / Lightning / Hyper / tiny distilled | per family | 6 | 1.5 | Euler a | filled in |

Rules worth knowing:
- The negative prompt is only filled when the box is still empty. Anything you type is never overwritten.
- If the model name says turbo, LCM, Lightning or Hyper, the step count drops to 6 and CFG to 1.5. Those models are distilled for that; running them for 30 steps at CFG 6 burns minutes and makes the image worse.
- On weak hardware the suggested size is reduced to what the machine can do and the reason is shown under the sampler.
- "Use recommended" next to that line resets the form to the preset after you have changed something.

### First run
With no checkpoint installed, the app offers the model that fits the machine and starts the download itself (Settings keeps `setup.startedAt` so it happens once). The picker: no usable GPU → the small CPU model; 12 GB VRAM and up → SDXL base fp16 (6.6 GB); 6 to 8 GB → SDXL base Q8_0 GGUF (4.8 GB); under 6 GB → SDXL base Q4_0 GGUF (3.7 GB). FLUX is offered but not installed automatically: it needs the diffusion model plus CLIP-L, T5-XXL and the 16-channel VAE, which is a bigger decision than one click should make.
