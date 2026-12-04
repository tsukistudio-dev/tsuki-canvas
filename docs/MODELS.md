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
