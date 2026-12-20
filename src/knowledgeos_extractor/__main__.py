"""Command-line host for scheduled and local runs. Never accepts credentials as arguments."""
import argparse
import base64
import json
import sys
from pathlib import Path

from knowledgeos_assistant.config import GatewayConfig
from .client import ExtractionError
from .runner import Runner


def material(path, concept):
    if path.stat().st_size > 5 * 1024**2:
        raise ExtractionError("单份样本上限 5 MiB")
    if path.suffix.lower() == ".json":
        item = {"source": json.loads(path.read_text(encoding="utf-8"))}
    else:
        item = {"filename": path.name, "content_base64": base64.b64encode(path.read_bytes()).decode()}
    if concept:
        item["concept"] = concept
    return item


def main(argv=None):
    parser = argparse.ArgumentParser(prog="knowledgeos-extractor", description="KnowledgeOS 抽取 Agent，默认只读")
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("check", help="用合成请求验证 Agent 身份与真实模型连接")
    for name in ("extract", "recipe", "optimize"):
        cmd = commands.add_parser(name)
        if name != "optimize":
            cmd.add_argument("file", type=Path)
        if name == "recipe":
            cmd.add_argument("holdout", type=Path, help="另一份不同内容的同类文件")
        if name == "extract":
            cmd.add_argument("--metadata", type=Path, help="正式提交原件所需的来源 document 元数据 JSON")
        cmd.add_argument("--concept", required=name == "optimize")
        cmd.add_argument("--propose", metavar="REASON", help="显式授权提交变更单并说明原因，实例提案同时登记来源")
    args = parser.parse_args(argv)
    try:
        runner = Runner(GatewayConfig.from_env())
        reason = (getattr(args, "propose", None) or "").strip()
        code = 0
        if args.action == "check":
            result = runner.check()
        elif args.action == "optimize":
            result = runner.optimize(args.concept, reason)
            if reason and not result.get("proposal"):
                code = 3
        elif args.action == "recipe":
            result = runner.recipe(material(args.file, args.concept), material(args.holdout, args.concept), reason)
            if "check" in result and (reason or not result["check"]["valid"]):
                code = 3
        else:
            sample = material(args.file, args.concept)
            data, _ = runner.run(sample)
            result = {k: data[k] for k in ("agent", "groups", "totals", "recipe", "report", "execution_plan")}
            result["instances"] = data["submission"]["instances"]
            if not data["agent"]["ready"]:
                code = 3
            elif reason:
                meta = json.loads(args.metadata.read_text(encoding="utf-8")) if args.metadata else None
                result["proposal"] = runner.propose(sample, data, reason, meta)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return code
    except ExtractionError as exc:
        print(str(exc), file=sys.stderr)
    except (ValueError, OSError, TypeError, KeyError, AttributeError):
        print("配置、输入文件或模型响应格式无效，请检查后重试", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
