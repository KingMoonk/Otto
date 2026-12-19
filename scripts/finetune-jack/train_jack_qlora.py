"""
Otto — local QLoRA fine-tune on your own Otto traces (sized for an 8GB GPU).

Trains a LoRA on the secret-scrubbed JSONL traces Otto records
(~/.simpleagent/training-traces/dataset.jsonl, or the curated file the Training tab builds).
Traces include the turn's real tool calls, tool results and the tool schemas, so the model
learns Otto's call -> result -> answer loop. About 10% of examples are held out to measure
loss before and after training. The LoRA is merged and exported as a Q4_K_M GGUF with an
Ollama Modelfile.

Base models that fit 8GB VRAM with QLoRA (Unsloth's minimums: 4B ~4GB, 8B ~6GB, 9B ~6.5GB):
  - unsloth/Qwen3-4B-Instruct-2507-bnb-4bit   (default: fast, good tool calling)
  - unsloth/Qwen3-8B-bnb-4bit                  (stronger; use --max-seq-len 2048)
  - any Unsloth "-bnb-4bit" Qwen / Gemma repo up to ~9B
Pick the same family as the Ollama model you use day to day.

Machine-readable lines for the Otto app (stdout):
  OTTO_STAGE <name>            stage changes
  OTTO_PROGRESS <step> <total> training progress
  OTTO_RESULT <json>           final result (eval losses, gguf path, Modelfile path)

Optional preference pass (--dpo FILE): after the supervised pass, a short DPO pass on pairs of
a good answer and a weak answer (failed, rejected in review, or regenerated) to the same request.
"""

import argparse
import json
import os
import random
from pathlib import Path


def emit(kind: str, value) -> None:
    print(f"OTTO_{kind} {value}", flush=True)


def load_jsonl_dataset(path: str):
    rows = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            msgs = obj.get("messages", [])
            if len(msgs) >= 2 and obj.get("source") != "failed_turn":
                rows.append({"conversations": msgs, "tools": obj.get("tools") or None})
    return rows


def run_dpo(args, model, tokenizer, bf16) -> int:
    """Short DPO pass on (chosen, rejected) answers to the same request. Returns pairs used."""

    def render(msgs, tools, gen_prompt):
        kw = {"tokenize": False, "add_generation_prompt": gen_prompt}
        if tools:
            kw["tools"] = tools
        try:
            return tokenizer.apply_chat_template(msgs, **kw)
        except Exception:
            plain = [m for m in msgs if m.get("role") != "tool" and not m.get("tool_calls")]
            kw.pop("tools", None)
            return tokenizer.apply_chat_template(plain, **kw)

    pairs = []
    with open(args.dpo, "r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            obj = json.loads(line)
            chosen, rejected, tools = obj.get("chosen") or [], obj.get("rejected") or [], obj.get("tools")
            cut = next((i for i, m in enumerate(chosen) if m.get("role") == "user"), None)
            if cut is None:
                continue
            prompt_msgs = chosen[: cut + 1]
            prompt = render(prompt_msgs, tools, True)
            full_c = render(chosen, tools, False)
            r_cut = next((i for i, m in enumerate(rejected) if m.get("role") == "user"), None)
            if r_cut is None:
                continue
            full_r = render(prompt_msgs + rejected[r_cut + 1 :], tools, False)
            # Each answer must continue the shared prompt text exactly.
            if not (full_c.startswith(prompt) and full_r.startswith(prompt)):
                continue
            c, r = full_c[len(prompt) :], full_r[len(prompt) :]
            if c.strip() and r.strip() and c != r:
                pairs.append({"prompt": prompt, "chosen": c, "rejected": r})

    if len(pairs) < args.dpo_min_pairs:
        print(f"[Otto QLoRA] {len(pairs)} preference pairs; need {args.dpo_min_pairs} for a preference pass. Skipping it.", flush=True)
        return 0

    emit("STAGE", "preference")
    print(f"[Otto QLoRA] Preference pass (DPO) on {len(pairs)} pairs", flush=True)
    try:
        from unsloth import PatchDPOTrainer

        PatchDPOTrainer()
    except Exception:
        pass
    from datasets import Dataset
    from transformers import TrainerCallback
    from trl import DPOConfig, DPOTrainer

    class Progress(TrainerCallback):
        def on_step_end(self, a, state, control, **kw):
            emit("PROGRESS", f"{state.global_step} {state.max_steps}")

    base = dict(
        beta=0.1,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=4,
        num_train_epochs=1,
        learning_rate=5e-6,
        warmup_steps=2,
        logging_steps=1,
        optim="adamw_8bit",
        fp16=not bf16,
        bf16=bf16,
        output_dir=os.path.join(args.output_dir, "dpo"),
        report_to="none",
        seed=42,
        max_length=args.max_seq_len,
    )
    try:
        cfg = DPOConfig(max_prompt_length=args.max_seq_len // 2, **base)
    except TypeError:
        cfg = DPOConfig(**base)
    ds = Dataset.from_list(pairs)
    common = dict(model=model, ref_model=None, args=cfg, train_dataset=ds, callbacks=[Progress()])
    try:
        trainer = DPOTrainer(processing_class=tokenizer, **common)
    except TypeError:
        trainer = DPOTrainer(tokenizer=tokenizer, **common)
    trainer.train()
    return len(pairs)


def main():
    parser = argparse.ArgumentParser(description="Local QLoRA fine-tune of an Otto model")
    parser.add_argument(
        "--dataset",
        default=str(Path.home() / ".simpleagent" / "training-traces" / "dataset.jsonl"),
        help="Path to the Otto JSONL dataset",
    )
    parser.add_argument(
        "--base-model",
        default="unsloth/Qwen3-4B-Instruct-2507-bnb-4bit",
        help="Unsloth 4-bit base model (4B-9B fits 8GB VRAM)",
    )
    parser.add_argument("--output-dir", default="./out-otto-lora", help="Output folder for GGUF + Modelfile")
    parser.add_argument("--ollama-name", default="otto-tuned:4b", help="Target Ollama model tag")
    parser.add_argument("--max-seq-len", type=int, default=4096)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--eval-frac", type=float, default=0.1)
    parser.add_argument("--min-examples", type=int, default=20)
    parser.add_argument("--dpo", default="", help="JSONL of {chosen, rejected, tools} message lists for a DPO pass")
    parser.add_argument("--dpo-min-pairs", type=int, default=6)
    parser.add_argument("--no-export", action="store_true", help="Skip the GGUF export (for testing)")
    args = parser.parse_args()

    if not os.path.exists(args.dataset):
        raise SystemExit(f"Dataset not found: {args.dataset}\nUse Otto for a while (traces record automatically).")

    rows = load_jsonl_dataset(args.dataset)
    if len(rows) < args.min_examples:
        raise SystemExit(f"Found only {len(rows)} examples; need at least {args.min_examples} (100+ is better).")

    random.Random(42).shuffle(rows)
    n_eval = max(2, int(len(rows) * args.eval_frac)) if len(rows) >= 20 else 0
    eval_rows, train_rows = rows[:n_eval], rows[n_eval:]

    # The app re-asks these held-out requests to both models to compare tool choices.
    os.makedirs(args.output_dir, exist_ok=True)
    eval_file = os.path.abspath(os.path.join(args.output_dir, "eval.jsonl"))
    with open(eval_file, "w", encoding="utf-8") as f:
        for r in eval_rows:
            f.write(json.dumps({"messages": r["conversations"], "tools": r["tools"]}) + "\n")

    print(f"[Otto QLoRA] {len(train_rows)} training / {len(eval_rows)} held-out examples from {args.dataset}", flush=True)
    emit("STAGE", "loading")
    print(f"[Otto QLoRA] Loading 4-bit base model: {args.base_model}", flush=True)

    from unsloth import FastLanguageModel, is_bfloat16_supported  # noqa: E402  (must import before trl)
    from datasets import Dataset
    from transformers import TrainerCallback
    from trl import SFTConfig, SFTTrainer

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base_model,
        max_seq_length=args.max_seq_len,
        dtype=None,
        load_in_4bit=True,
    )

    model = FastLanguageModel.get_peft_model(
        model,
        r=args.rank,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_alpha=args.rank,
        lora_dropout=0,
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=42,
    )

    def format_row(example):
        kwargs = {"tokenize": False, "add_generation_prompt": False}
        if example.get("tools"):
            kwargs["tools"] = example["tools"]
        try:
            text = tokenizer.apply_chat_template(example["conversations"], **kwargs)
        except Exception:
            # Template without tool support: keep only the plain user/assistant text.
            plain = [m for m in example["conversations"] if m.get("role") != "tool" and not m.get("tool_calls")]
            text = tokenizer.apply_chat_template(plain, tokenize=False, add_generation_prompt=False)
        return {"text": text}

    cols = ["conversations", "tools"]
    train_ds = Dataset.from_list(train_rows).map(format_row, remove_columns=cols)
    eval_ds = Dataset.from_list(eval_rows).map(format_row, remove_columns=cols) if eval_rows else None

    class ProgressCallback(TrainerCallback):
        def on_step_end(self, a, state, control, **kw):
            emit("PROGRESS", f"{state.global_step} {state.max_steps}")

    bf16 = is_bfloat16_supported()

    def make_config(**kw):
        # TRL renamed max_seq_length -> max_length; accept either version.
        try:
            return SFTConfig(max_seq_length=args.max_seq_len, **kw)
        except TypeError:
            return SFTConfig(max_length=args.max_seq_len, **kw)

    def make_trainer(cfg):
        common = dict(model=model, train_dataset=train_ds, eval_dataset=eval_ds, callbacks=[ProgressCallback()], args=cfg)
        try:
            return SFTTrainer(tokenizer=tokenizer, **common)
        except TypeError:
            return SFTTrainer(processing_class=tokenizer, **common)

    trainer = make_trainer(
        make_config(
            dataset_text_field="text",
            dataset_num_proc=1,
            packing=False,
            per_device_train_batch_size=1,
            per_device_eval_batch_size=1,
            gradient_accumulation_steps=8,
            warmup_steps=5,
            num_train_epochs=args.epochs,
            learning_rate=args.lr,
            fp16=not bf16,
            bf16=bf16,
            logging_steps=5,
            optim="adamw_8bit",
            weight_decay=0.01,
            lr_scheduler_type="cosine",
            output_dir=args.output_dir,
            report_to="none",
            seed=42,
        )
    )

    loss_before = loss_after = None
    if eval_ds is not None:
        emit("STAGE", "evaluating")
        loss_before = float(trainer.evaluate()["eval_loss"])
        print(f"[Otto QLoRA] Held-out loss before training: {loss_before:.4f}", flush=True)

    emit("STAGE", "training")
    trainer.train()

    if eval_ds is not None:
        emit("STAGE", "evaluating")
        loss_after = float(trainer.evaluate()["eval_loss"])
        print(f"[Otto QLoRA] Held-out loss after training: {loss_after:.4f}", flush=True)

    dpo_pairs = 0
    dpo_error = None
    if args.dpo and os.path.exists(args.dpo):
        try:
            dpo_pairs = run_dpo(args, model, tokenizer, bf16)
            if dpo_pairs and eval_ds is not None:
                emit("STAGE", "evaluating")
                loss_after = float(trainer.evaluate()["eval_loss"])
                print(f"[Otto QLoRA] Held-out loss after the preference pass: {loss_after:.4f}", flush=True)
        except Exception as err:  # the supervised model is still good; keep it
            dpo_error = str(err)[:300]
            dpo_pairs = 0
            print(f"[Otto QLoRA] Preference pass skipped: {dpo_error}", flush=True)

    if args.no_export:
        emit("RESULT", json.dumps({"evalLossBefore": loss_before, "evalLossAfter": loss_after, "dpoPairs": dpo_pairs, "dpoError": dpo_error, "evalFile": eval_file}))
        return

    emit("STAGE", "exporting")
    os.makedirs(args.output_dir, exist_ok=True)
    gguf_dir = os.path.join(args.output_dir, "gguf")
    print(f"[Otto QLoRA] Exporting Q4_K_M GGUF to {gguf_dir}...", flush=True)
    model.save_pretrained_gguf(gguf_dir, tokenizer, quantization_method="q4_k_m")

    # Unsloth versions differ in where the .gguf lands: inside gguf/, or in a sibling such as
    # gguf_gguf/. Look in every export folder under the output dir (never the checkpoints).
    export_dirs = [d for d in Path(args.output_dir).iterdir() if d.is_dir() and d.name.startswith("gguf")]
    gguf_files = [p for d in export_dirs for p in d.rglob("*.gguf") if "mmproj" not in p.name.lower()]
    gguf_files.sort(key=lambda p: p.stat().st_size, reverse=True)
    if not gguf_files:
        raise SystemExit("GGUF export produced no .gguf file.")
    gguf_file = str(gguf_files[0].resolve())
    gguf_home = gguf_files[0].parent

    # The merged 16-bit weights are only an intermediate step (several GB): drop them.
    for d in export_dirs:
        for f in d.glob("*.safetensors"):
            try:
                f.unlink()
            except OSError:
                pass

    modelfile_path = Path(args.output_dir) / "Modelfile"
    unsloth_modelfile = next(iter(gguf_home.glob("Modelfile")), None) or next(
        (m for d in export_dirs for m in d.rglob("Modelfile")), None
    )
    if unsloth_modelfile is not None:
        # Unsloth writes a Modelfile with the right chat TEMPLATE (keeps tool calling working).
        text = unsloth_modelfile.read_text(encoding="utf-8")
        lines = [l for l in text.splitlines() if not l.startswith("FROM ")]
        modelfile_path.write_text(f'FROM "{gguf_file}"\n' + "\n".join(lines) + "\n", encoding="utf-8")
    else:
        # Ollama reads the chat template from the GGUF itself for known families (Qwen, Gemma, Llama).
        modelfile_path.write_text(f'FROM "{gguf_file}"\nPARAMETER num_ctx 8192\n', encoding="utf-8")

    emit(
        "RESULT",
        json.dumps(
            {
                "evalLossBefore": loss_before,
                "evalLossAfter": loss_after,
                "gguf": gguf_file,
                "modelfile": str(modelfile_path.resolve()),
                "trainExamples": len(train_rows),
                "evalExamples": len(eval_rows),
                "evalFile": eval_file,
                "dpoPairs": dpo_pairs,
                "dpoError": dpo_error,
            }
        ),
    )
    print("\n[Otto QLoRA] Complete!")
    print(f"Modelfile written to: {modelfile_path.resolve()}")
    print(f"Register in Ollama with:\n  ollama create {args.ollama_name} -f \"{modelfile_path.resolve()}\"")


if __name__ == "__main__":
    main()
