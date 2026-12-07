"""Vuelca el contrato de la versión Python a tests/golden/, que es lo que la versión TS debe cumplir.

Ejecutar desde el proyecto Python (no llama a ningún LLM):
  cd ~/_DEV/ai-engineering/estimador-cag
  OPENAI_API_KEY=fake PYTHONPATH=. uv run python ~/_DEV/ai-engineering-ts/estimador-cag/scripts/dump_python_contract.py
"""

import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app
from app.services import llm_service
from app.services.providers import Completion

GOLDEN = Path(__file__).resolve().parent.parent / "tests" / "golden"


class FakeProvider:
    async def complete(self, system_prompt: str, transcript: str) -> Completion:
        if transcript == "boom":
            raise RuntimeError("boom")
        return Completion(text="## Estimación", model="fake-model", input_tokens=10, output_tokens=5, cost_usd=0.001)


def json_type(value: object) -> str:
    return {bool: "boolean", int: "number", float: "number", str: "string", type(None): "null"}[type(value)]


def shape(body: dict) -> dict[str, str]:
    return {key: json_type(value) for key, value in body.items()}


llm_service._provider = lambda: FakeProvider()
client = TestClient(app)

estimate = client.post("/api/v1/estimate", json={"transcription": "transcripción A"})
cached = client.post("/api/v1/estimate", json={"transcription": "transcripción A"})
failure = client.post("/api/v1/estimate", json={"transcription": "boom"})
invalid = client.post("/api/v1/estimate", json={"transcription": ""})

contract = {
    "health": {"status": client.get("/health").status_code, "shape": shape(client.get("/health").json())},
    "estimate": {"status": estimate.status_code, "shape": shape(estimate.json()), "cached_again": cached.json()["cached"]},
    "llm_failure": {"status": failure.status_code, "body": failure.json()},
    "invalid": {"status": invalid.status_code, "loc": invalid.json()["detail"][0]["loc"]},
}

GOLDEN.mkdir(parents=True, exist_ok=True)
(GOLDEN / "system-prompt.md").write_text(llm_service.build_system_prompt(), encoding="utf-8")
(GOLDEN / "api-contract.json").write_text(json.dumps(contract, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"OK: golden escrito en {GOLDEN}")
