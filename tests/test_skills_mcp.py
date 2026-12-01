"""
skills-mcp/select_skills.py が「何を配るか」を正しく選ぶかを検証する（ADR 0030）。

「配れるか」（イメージが起動し、MCP で skill を読めるか）は、
.github/workflows/skills-mcp-image.yml の build-and-verify ジョブが確かめる。
"""

import importlib.util
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).parent.parent
SELECT_PY = ROOT / "skills-mcp" / "select_skills.py"

# Claude Code が skill に課す上限（ADR 0030 の CI の節）
MAX_FILE_BYTES = 100 * 1024
MAX_SKILL_BYTES = 400 * 1024


def _load():
    spec = importlib.util.spec_from_file_location("select_skills", SELECT_PY)
    module = importlib.util.module_from_spec(spec)
    sys.modules["select_skills"] = module
    spec.loader.exec_module(module)
    return module


select_skills = _load()


def _local_packages(root: Path) -> set[str]:
    data = yaml.safe_load((root / "apm.yml").read_text())
    return {
        p["name"]
        for p in data["marketplace"]["packages"]
        if str(p.get("source", "")).startswith("./packages/")
    }


@pytest.fixture(scope="module")
def selected(tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("skills")
    select_skills.select(ROOT, out)
    return out


def test_selects_exactly_the_local_marketplace_packages(selected):
    """APM で配る集合と MCP で配る集合をずらさない。外部を参照するパッケージは配らない。"""
    assert {p.name for p in selected.iterdir()} == _local_packages(ROOT)
    assert not (selected / "skill-creator").exists()


def test_every_skill_has_skill_md(selected):
    for skill in selected.iterdir():
        assert (skill / "SKILL.md").is_file(), skill.name


def test_no_symlinks_or_binaries(selected):
    """SDK は symlink を含む skill を丸ごと読み飛ばし、Claude Code はバイナリを読まない。"""
    for path in selected.rglob("*"):
        assert not path.is_symlink(), path
        if path.is_file():
            assert select_skills.is_text(path.read_bytes()), path
    assert not list(selected.rglob("__pycache__"))


def test_within_claude_code_limits(selected):
    for skill in selected.iterdir():
        files = [p for p in skill.rglob("*") if p.is_file()]
        for f in files:
            assert f.stat().st_size <= MAX_FILE_BYTES, f
        assert sum(f.stat().st_size for f in files) <= MAX_SKILL_BYTES, skill.name


def test_excludes_symlinks_caches_and_binaries(tmp_path):
    """手元の作業ツリーには __pycache__ などが残りうるので、選び出しの段階で必ず除く。"""
    repo = tmp_path / "repo"
    skill = repo / "packages" / "demo" / ".apm" / "skills" / "demo"
    (skill / "scripts" / "__pycache__").mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: demo\ndescription: d\n---\n")
    (skill / "scripts" / "run.py").write_text("print('ok')\n")
    (skill / "scripts" / "__pycache__" / "run.cpython-312.pyc").write_bytes(b"\x00\x01")
    (skill / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00")
    (skill / "link.md").symlink_to(skill / "SKILL.md")
    (repo / "apm.yml").write_text(
        yaml.safe_dump(
            {
                "marketplace": {
                    "packages": [
                        {"name": "demo", "source": "./packages/demo"},
                        {"name": "remote", "source": "someone/else"},
                    ]
                }
            }
        )
    )
    out = tmp_path / "out"
    select_skills.select(repo, out)
    files = sorted(str(p.relative_to(out)) for p in out.rglob("*") if p.is_file())
    assert files == ["demo/SKILL.md", "demo/scripts/run.py"]


def test_missing_skill_dir_fails(tmp_path):
    """構成が変わって skill が見つからないときは、黙って減らさずに失敗する。"""
    repo = tmp_path / "repo"
    (repo / "packages" / "ghost").mkdir(parents=True)
    (repo / "apm.yml").write_text(
        yaml.safe_dump({"marketplace": {"packages": [{"name": "ghost", "source": "./packages/ghost"}]}})
    )
    with pytest.raises(SystemExit):
        select_skills.select(repo, tmp_path / "out")
