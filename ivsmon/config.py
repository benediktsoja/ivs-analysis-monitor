from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = ROOT / "config" / "monitor.yaml"


@dataclass
class Config:
    start_date: date
    session_types: dict[str, re.Pattern]
    analysis_centres: dict[str, str]
    combined_ac: str
    eop_params: dict[str, dict]
    ccivs_residual_url: str
    sources: dict[str, dict] = field(default_factory=dict)
    check_ac: str = "chk"  # ACo check combination (pseudo-AC), see combine.py
    ac_aliases: dict[str, str] = field(default_factory=dict)
    trf: dict = field(default_factory=dict)
    intensive_types: dict[str, re.Pattern] = field(default_factory=dict)
    reports: dict = field(default_factory=dict)
    ac_roles: dict = field(default_factory=dict)  # ac key -> "operational" / "associate" (IVS)
    intensive_names: dict[str, str] = field(default_factory=dict)
    intensive_codes: dict[str, str] = field(default_factory=dict)  # from the master schedule, set by build

    def session_type(self, code: str) -> str | None:
        """Session type for an IVS session code, or None if the type is not monitored."""
        code = code.strip().lower()
        for name, pattern in self.session_types.items():
            if pattern.match(code):
                return name
        return None

    def intensive_type(self, code: str) -> str | None:
        """Intensive programme for an IVS session code (master schedule, else code prefix)."""
        code = code.strip().lower()
        if code in self.intensive_codes:
            return self.intensive_codes[code]
        for name, pattern in self.intensive_types.items():
            if pattern.match(code):
                return name
        return None

    def intensive_order(self) -> list[str]:
        """Programme names in display order."""
        return list(dict.fromkeys([*self.intensive_names.values(), *self.intensive_types]))

    def ac_key(self, name: str) -> str | None:
        """Config key for an AC name in any ccivs spelling ('DGF', 'DGFI-TUM', 'COMBI', ...)."""
        k = name.strip().lower()
        k = self.ac_aliases.get(k, k)
        return k if k in self.analysis_centres else None


def load(path: Path | str = DEFAULT_CONFIG) -> Config:
    raw = yaml.safe_load(Path(path).read_text())
    start = raw["start_date"]
    return Config(
        start_date=start if isinstance(start, date) else date.fromisoformat(str(start)),
        session_types={k: re.compile(v, re.I) for k, v in raw["session_types"].items()},
        ac_roles={k.lower(): str(v) for k, v in (raw.get("ac_roles") or {}).items()},
        analysis_centres={k.lower(): v for k, v in raw["analysis_centres"].items()},
        combined_ac=raw["combined_ac"].lower(),
        check_ac=str(raw.get("check_ac", "chk")).lower(),
        eop_params=raw["eop_params"],
        ccivs_residual_url=raw["ccivs_residual_url"],
        sources=raw.get("sources", {}),
        ac_aliases={k.lower(): v.lower() for k, v in raw.get("ac_aliases", {}).items()},
        trf=raw.get("trf", {}),
        intensive_types={k: re.compile(v, re.I) for k, v in raw.get("intensive_types", {}).items()},
        intensive_names=raw.get("intensive_names", {}),
        reports=raw.get("reports", {}),
    )
