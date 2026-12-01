"""
配る skill を選び出し、1 つのディレクトリに集める（ADR 0030）。

選ぶのは、ルートの apm.yml の marketplace.packages のうち、source が ./packages/ で始まるもの。
APM で配る集合と MCP で配る集合をずらさないためである。外部を参照するパッケージは配らない。

各パッケージの .apm/skills/<name>/ の中身を <out>/<name>/ に写す。このとき、symlink・__pycache__・
バイナリを除く。SDK の nodeSkillFiles は symlink を含む skill を丸ごと読み飛ばし、Claude Code は
バイナリを読まないためである。dotagents に固有の知識は、すべてこのスクリプトに集める。

使い方: python3 select_skills.py <dotagents のルート> <出力先>
"""

import shutil
import sys
from pathlib import Path

import yaml

EXCLUDED_DIRS = {"__pycache__", ".pytest_cache", ".ruff_cache"}


def is_text(data: bytes) -> bool:
    """NUL を含まず UTF-8 として読めるものをテキストとみなす。"""
    if b"\x00" in data:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def local_packages(root: Path) -> list[str]:
    data = yaml.safe_load((root / "apm.yml").read_text())
    return [
        p["name"]
        for p in data["marketplace"]["packages"]
        if str(p.get("source", "")).startswith("./packages/")
    ]


def _copy_skill(src: Path, dest: Path) -> None:
    for path in sorted(src.rglob("*")):
        rel = path.relative_to(src)
        if any(part in EXCLUDED_DIRS for part in rel.parts) or path.is_symlink():
            continue
        if path.is_dir():
            continue
        data = path.read_bytes()
        if not is_text(data):
            continue
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


def select(root: Path, out: Path) -> None:
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for name in local_packages(root):
        src = root / "packages" / name / ".apm" / "skills" / name
        if not (src / "SKILL.md").is_file():
            # 構成が変わったときに、配る skill を黙って減らさない
            sys.exit(f"skill が見つからない: {src}/SKILL.md")
        _copy_skill(src, out / name)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    select(Path(sys.argv[1]), Path(sys.argv[2]))
