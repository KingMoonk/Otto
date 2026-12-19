# Otto local fine-tune: trains a QLoRA on your Otto traces and imports the result into Ollama.
# Needs an NVIDIA GPU (8GB is enough for 4B-9B bases) and Python 3.10-3.12.
param(
  [string]$BaseModel = "unsloth/Qwen3-4B-Instruct-2507-bnb-4bit",
  [string]$OllamaTag = "otto-tuned:4b",
  [string]$Dataset = "$env:USERPROFILE\.simpleagent\training-traces\dataset.jsonl",
  [int]$Epochs = 2
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

if (-not (Test-Path $Dataset)) {
  Write-Host "No dataset found at $Dataset" -ForegroundColor Yellow
  Write-Host "Use Otto for a while (traces record automatically), or export them from Settings -> Training."
  exit 1
}

if (-not (Test-Path ".\.venv\Scripts\python.exe")) {
  Write-Host "Creating a private Python venv for Unsloth (system Python is untouched)..." -ForegroundColor Cyan
  python -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw "python -m venv failed. Install Python 3.10-3.12 first." }
  .\.venv\Scripts\python.exe -m pip install --upgrade pip
  # CUDA build of PyTorch first (the default Windows wheel is CPU-only), then Unsloth.
  .\.venv\Scripts\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cu128
  .\.venv\Scripts\python.exe -m pip install unsloth trl datasets transformers accelerate bitsandbytes
  if ($LASTEXITCODE -ne 0) { throw "Installing Unsloth failed. See README.md for the Unsloth Studio alternative." }
}

Write-Host "Starting QLoRA fine-tune on $BaseModel..." -ForegroundColor Green
.\.venv\Scripts\python.exe .\train_jack_qlora.py `
  --dataset "$Dataset" `
  --base-model "$BaseModel" `
  --ollama-name "$OllamaTag" `
  --epochs $Epochs
if ($LASTEXITCODE -ne 0) { throw "Training failed." }

$Modelfile = Join-Path $ScriptDir "out-otto-lora\Modelfile"
if (Test-Path $Modelfile) {
  Write-Host "Importing $OllamaTag into Ollama..." -ForegroundColor Green
  ollama create $OllamaTag -f $Modelfile
  Write-Host "Done. Open Otto -> Models and pick '$OllamaTag'." -ForegroundColor Green
}
