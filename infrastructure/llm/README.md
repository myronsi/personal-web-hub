# Local model (placeholder)

The `llm` service in `compose.yaml` (profile `core`) runs the
[llama.cpp](https://github.com/ggml-org/llama.cpp) HTTP server, which offers an
OpenAI-compatible API at `http://llm:8080/v1` on the internal `backend` network. Only the
`ai` service talks to it. No port is published.

**Weights are never committed** (`*.gguf` and `infrastructure/llm/models/` are in
`.gitignore`). The model is chosen in phase 2 by measuring speed and extraction quality on
the VPS (open question in the document). Until then the container has no model to load.

## Setup on the VPS

1. Download a 3–4B instruct model in GGUF, 4-bit quantisation (≈ 2–3 GB), from its official
   source, and check its published checksum.
2. Put it into the directory set as `LLM_MODELS_DIR` (default `infrastructure/llm/models/`).
3. Set `LLM_MODEL_FILE` to the file name, and optionally `LLM_THREADS`, `LLM_CONTEXT_SIZE`,
   `LLM_MEMORY_LIMIT` (default 3500m; the VPS budget is ≈ 3 GB for the models).
4. Start it with `--profile llm`. The image is pinned in `compose.yaml` to build `server-b13681`
   and its digest; `LLAMA_CPP_IMAGE` overrides it with another build, always with its digest.

Without a model file the container exits and stops after three restarts
(`restart: on-failure:3`); the rest of the stack is unaffected.

The embedding model for memory and search (also local, ADR 019) will be a second llama.cpp
instance started with `--embeddings`; it is added together with the choice of model.

Alternative: Ollama (`ollama/ollama`) offers the same API with model management built in,
at a somewhat higher memory cost; the `ai` service only depends on the OpenAI-compatible API.
