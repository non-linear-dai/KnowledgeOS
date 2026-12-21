"""Optional operator-provided local models. Paths never come from a search request."""
from functools import lru_cache
import math
import os
from pathlib import Path


@lru_cache(maxsize=2)
def _load(path, rerank):
    if not Path(path).is_absolute() or not Path(path).is_dir():
        raise ValueError("expected a local model directory")
    from sentence_transformers import CrossEncoder, SentenceTransformer
    cls = CrossEncoder if rerank else SentenceTransformer
    return cls(path, local_files_only=True, trust_remote_code=False)


class LocalModels:
    def __init__(self):
        self.embedding = os.environ.get("KNOWLEDGEOS_EMBEDDING_DIR")
        self.reranker = os.environ.get("KNOWLEDGEOS_RERANKER_DIR")
        self.cache = {}

    def similarities(self, query, documents):
        model = _load(self.embedding, False)
        missing = [key for key, text in documents.items() if self.cache.get(key, (None,))[0] != text]
        inputs = [query] + [documents[key] for key in missing]
        vectors = model.encode(inputs, normalize_embeddings=True, show_progress_bar=False)
        if len(vectors) != len(inputs):
            raise ValueError("embedding count mismatch")
        for key, vector in zip(missing, vectors[1:]):
            self.cache[key] = (documents[key], vector)
        scores = {key: float(vectors[0] @ self.cache[key][1]) for key in documents}
        if len(self.cache) > 10000:
            self.cache.clear()
        if not all(math.isfinite(value) for value in scores.values()):
            raise ValueError("invalid embedding")
        return scores

    def relevance(self, query, texts):
        scores = _load(self.reranker, True).predict([(query, text) for text in texts], show_progress_bar=False)
        if len(scores) != len(texts) or not all(math.isfinite(float(v)) for v in scores):
            raise ValueError("expected one finite score per document")
        return [float(v) for v in scores]
