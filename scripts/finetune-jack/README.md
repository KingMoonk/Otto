# Otto local fine-tune kit (8GB GPU)

Turns your own Otto history into a model tuned to how you work: your tools, your codebase habits, your shell.

**Easiest:** open the **Training** tab in Otto (Ctrl+K → "Open Training"). It sets up the environment, trains, checks the result and adds it to Ollama, and can Auto Train while you're away. This folder is the same pipeline for running by hand.

## What it trains on
Otto records good turns to:
```
%USERPROFILE%\.simpleagent\training-traces\dataset.jsonl
```
Each trace has the request, the real tool calls Otto made, the tool results (trimmed), the tool schemas and the final answer. Keys, tokens and other secrets are redacted before writing. Turns that compiled clean and replies you thumbs-up count as good; failed turns are kept apart for preference (DPO) pairs.

Aim for 100+ good traces before training. Fewer than ~30 mostly teaches the model to copy a few answers.

## Run it
Needs an NVIDIA GPU (8GB fits 4B–9B bases), Python 3.10–3.12 and Ollama.
```powershell
cd <Otto repo>\scripts\finetune-jack

# Default: Qwen3 4B Instruct, imported as otto-tuned:4b
.\run-finetune.ps1

# Stronger 8B base (slower, ~6GB VRAM):
.\run-finetune.ps1 -BaseModel "unsloth/Qwen3-8B-bnb-4bit" -OllamaTag "otto-tuned:8b"
```
The first run creates a private `.venv` and installs CUDA PyTorch and Unsloth. If that install fails on Windows, use **Unsloth Studio** instead (`irm https://unsloth.ai/install.ps1 | iex`), load `dataset.jsonl`, train, export GGUF, then `ollama create otto-tuned:4b -f Modelfile`.

## Use it
Open Otto → **Models** and pick `otto-tuned:4b`. Otto applies the matching sampling profile automatically (it matches by family, e.g. `qwen3`), so name the tag after its family if you want that. You can delete `.venv` and `out-otto-lora` afterwards; the model lives in Ollama.

## Limits
- A fine-tune teaches habits (tool-call format, your project's conventions), not new raw ability. A small tuned model won't beat a much bigger untuned one.
- Pick the base from the same family you already run, so the chat template and tool calling match.
- Retrain after collecting a lot more traces; don't stack LoRAs.
