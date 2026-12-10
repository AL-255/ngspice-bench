#!/usr/bin/env python3
"""Aggregate results/*.json into docs/data/leaderboard.json (single-core leaderboard)."""
from __future__ import annotations

import datetime as dt
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
RESULTS_DIR = REPO_ROOT / "results"
OUT_PATH = REPO_ROOT / "docs" / "data" / "leaderboard.json"
OUT_MT_PATH = REPO_ROOT / "docs" / "data" / "leaderboard_mt.json"

PROBE_DECKS = [
    "opa1k_pvt16",
    "sdm16_120cyc",
    "pll_ring_150m_4us",
    "ti12_full_300ns",
    "sar12_probe_2cyc",
]
TRAN_PROBE_DECKS = [
    "sdm16_120cyc",
    "pll_ring_150m_4us",
    "ti12_full_300ns",
    "sar12_probe_2cyc",
]
HERO_DECK = "sar12_hero_16cyc"
SCALING_DECKS = ["riscv_picorv32_120ns"]

DECK_META = {
    "opa1k_pvt16": {
        "title": "16,000 Scattered Op-Amp PVT Tasks (1k × 16)",
        "category": "probe",
        "reference_label": "Stock Sparse 1c",
        "eqns": 120,
        "iters_approx": 16000,
        "pdk": "GF180MCU D",
        "source": "aicdb/opa-gen-gemini4",
        "description": "1,000 distinct post-PEX GF180 op-amp designs (12 topologies, 1.8V/3.3V, 200fF/2pF, 50nA-500uA) x 16 PVT corners = 16,000 small scattered OP + AC + 10mV step Tran tasks in one single run (~10 min on stock ngspice-47 Sparse 1c).",
    },
    "sar12_hero_16cyc": {
        "title": "12-bit SAR ADC (16 Cycles, Hero)",
        "category": "hero",
        "reference_label": "Stock Sparse 1c",
        "eqns": 1559,
        "iters_approx": 202322,
        "pdk": "GF180MCU D",
        "source": "aicdb/sar-gen-gemini4",
        "description": "12-bit redundant post-PEX SAR ADC sampling a continuous 151.5 kHz sinewave over 16 full conversion cycles (>10 min on stock ngspice-47 Sparse 1c). Verified bit-exact on all 16 output codes (r=0.9999997).",
    },
    "sar12_probe_2cyc": {
        "title": "12-bit SAR ADC (2 Cycles)",
        "category": "probe",
        "reference_label": "Stock Sparse 1c",
        "eqns": 1559,
        "iters_approx": 25457,
        "pdk": "GF180MCU D",
        "source": "aicdb/sar-gen-gemini4",
        "description": "2-cycle probe of the 12-bit post-PEX redundant SAR ADC on a continuous 151.5 kHz sinewave.",
    },
    "ti12_full_300ns": {
        "title": "Full-Chip 3-ch TI 12b SAR + PLL (300 ns)",
        "category": "probe",
        "reference_label": "Stock Sparse 1c",
        "eqns": 7221,
        "iters_approx": 17619,
        "pdk": "GF180MCU D",
        "source": "aicdb/ti-gen-gemini4",
        "description": "7,221-equation post-PEX full-chip time-interleaved 12-bit ADC + PLL over 300 ns (17.6k Newton iterations).",
    },
    "pll_ring_150m_4us": {
        "title": "150 MHz Wide-Tuning Ring PLL Startup (4 µs)",
        "category": "probe",
        "reference_label": "Stock Sparse 1c",
        "eqns": 1015,
        "iters_approx": 153944,
        "pdk": "GF180MCU D",
        "source": "aicdb/pll-gen-opus5.5",
        "description": "Closed-loop Type-II charge-pump 7-stage ring PLL (3.3x wide tuning range: 65.8-218.6 MHz) starting from code 0, converging via 6-bit SAR AFC to half full-scale code 31, and phase-locking at 152.7 MHz.",
    },
    "sdm16_120cyc": {
        "title": "16-bit Switched-Cap SDM (120 Cycles)",
        "category": "probe",
        "reference_label": "Stock Sparse 1c",
        "eqns": 5345,
        "iters_approx": 66348,
        "pdk": "GF180MCU D",
        "source": "aicdb/sdm-gen-gemini4",
        "description": "Post-PEX 16-bit switched-capacitor CIFB sigma-delta modulator with non-overlapping clocks and SC-CMFB over 37.5 µs (120 clock cycles, ±0.80 V diff in-band sine, bit-exact on all 115 PDM bits, ideal-DAC + Sinc3 recovery r=0.9993).",
    },
    "riscv_picorv32_120ns": {
        "title": "Post-APR GF180 32-bit RISC-V CPU (PicoRV32, 120 ns)",
        "category": "scaling",
        "klu_only": True,
        "reference_label": "Stock KLU 1c",
        "eqns": 51670,
        "nnz": 2675926,
        "mosfets": 58320,
        "stdcells": 5896,
        "iters_approx": 4141,
        "pdk": "GF180MCU D",
        "source": "YosysHQ/picorv32 (LibreLane v3.0.2 + OpenRCX)",
        "description": "Post-APR 32-bit RV32I RISC-V SoC (PicoRV32 + 8-word RV32I ROM + MMIO GPIO) synthesized & routed on GF180MCU 7T5V0 (5,896 active stdcells, 58,320 BSIM4 MOSFETs, 16 antenna diodes, 21,955 R + 73,964 C = 52.3 pF OpenRCX parasitics; 51,670 MNA eqns / 2.68M KLU NNZ) over 120 ns (3 cycles @ 25 MHz, 5.0 V). Bit-exact across reset, release, and instruction fetch 0x00 (ADDI x1,x0,0x5A).",
    },
}

# Reference baseline (stock ngspice-47 pinned to cpu0 on AMD Ryzen 9 7940HX; Sparse 1c for probe/hero, KLU 1c for VLSI scaling)
REFERENCE_BASELINE_WALL_S = {
    "opa1k_pvt16": 626.47,
    "sar12_hero_16cyc": 626.75,
    "sar12_probe_2cyc": 81.46,
    "ti12_full_300ns": 464.51,
    "pll_ring_150m_4us": 232.14,
    "sdm16_120cyc": 144.92,
    "riscv_picorv32_120ns": 936.62,
}


HEX_SHA_RE = re.compile(r"^[0-9a-fA-F]{7,40}$")
GITHUB_REPO_RE = re.compile(r"^https?://github\.com/([^/\s]+)/([^/\s]+?)(?:\.git)?/?$")


def extract_commit_info(sub: Dict[str, Any]) -> Dict[str, Optional[str]]:
    """Extract normalized git commit SHA, short display string, and commit URL."""
    build = sub.get("build", {}) or {}
    repo = str(build.get("repo") or "").strip()
    git_ref = str(build.get("git_ref") or "").strip()

    raw_sha: Optional[str] = None
    branch_or_tag: Optional[str] = None

    for container in (build, sub):
        for key in ("git_commit", "git_sha", "ngspice_commit", "commit"):
            val = container.get(key)
            if isinstance(val, str) and HEX_SHA_RE.match(val.strip()):
                raw_sha = val.strip().lower()
                break
        if raw_sha:
            break

    if git_ref:
        if "@" in git_ref:
            ref_part, sha_part = git_ref.rsplit("@", 1)
            ref_part = ref_part.strip()
            sha_part = sha_part.strip()
            if ref_part:
                branch_or_tag = ref_part
            if not raw_sha and HEX_SHA_RE.match(sha_part):
                raw_sha = sha_part.lower()
        elif not raw_sha and HEX_SHA_RE.match(git_ref):
            raw_sha = git_ref.lower()

    if raw_sha:
        short_sha = raw_sha[:9] if len(raw_sha) > 9 else raw_sha
        commit_url: Optional[str] = None
        m_gh = GITHUB_REPO_RE.match(repo)
        if m_gh:
            owner, repo_name = m_gh.group(1), m_gh.group(2)
            commit_url = f"https://github.com/{owner}/{repo_name}/commit/{raw_sha}"
        return {
            "commit": raw_sha,
            "short_commit": short_sha,
            "commit_url": commit_url,
            "git_branch": branch_or_tag,
        }

    return {
        "commit": None,
        "short_commit": "N/A",
        "commit_url": None,
        "git_branch": None,
    }


def geomean(vals: List[float]) -> Optional[float]:
    if not vals or any(v <= 0 for v in vals):
        return None
    return math.exp(sum(math.log(v) for v in vals) / len(vals))


def _build_entry(
    sub: Dict[str, Any],
    commit_info: Dict[str, Optional[str]],
    solver: str,
    num_threads: int,
    deck_map: Dict[str, Dict[str, Any]],
    baseline_1t: Optional[Dict[str, Any]] = None,
    include_mt_fields: bool = False,
) -> Dict[str, Any]:
    probe_times = [deck_map[d]["wall_s"] for d in PROBE_DECKS if d in deck_map]
    probe_speedups = [
        REFERENCE_BASELINE_WALL_S[d] / deck_map[d]["wall_s"]
        for d in PROBE_DECKS
        if d in deck_map and deck_map[d]["wall_s"] > 0
    ]
    has_all_probes = len(probe_times) == len(PROBE_DECKS)
    probe_total_s = round(sum(probe_times), 4) if has_all_probes else None
    probe_geomean_s = round(geomean(probe_times), 4) if has_all_probes else None
    probe_geomean_speedup = round(geomean(probe_speedups), 3) if has_all_probes else None

    tran_probe_times = [deck_map[d]["wall_s"] for d in TRAN_PROBE_DECKS if d in deck_map]
    tran_probe_speedups = [
        REFERENCE_BASELINE_WALL_S[d] / deck_map[d]["wall_s"]
        for d in TRAN_PROBE_DECKS
        if d in deck_map and deck_map[d]["wall_s"] > 0
    ]
    has_all_tran_probes = len(tran_probe_times) == len(TRAN_PROBE_DECKS)
    tran_probe_geomean_s = round(geomean(tran_probe_times), 4) if has_all_tran_probes else None
    tran_probe_geomean_speedup = round(geomean(tran_probe_speedups), 3) if has_all_tran_probes else None

    hero_run = deck_map.get(HERO_DECK)
    hero_wall_s = hero_run["wall_s"] if hero_run else None
    hero_speedup = (
        round(REFERENCE_BASELINE_WALL_S[HERO_DECK] / hero_wall_s, 3)
        if hero_wall_s and hero_wall_s > 0
        else None
    )

    all_pass = all(
        (r.get("rc") == 0 and bool(r.get("accuracy", {}).get("pass", False)))
        for r in deck_map.values()
    )
    worst_rel_rms = max(
        (
            r.get("accuracy", {}).get("worst_rel_rms", 0.0)
            for r in deck_map.values()
        ),
        default=0.0,
    )

    base_decks = (baseline_1t.get("decks") or {}) if baseline_1t else {}

    decks_summary: Dict[str, Any] = {}
    for dname, r in deck_map.items():
        ru = r.get("rusage", {})
        ac = r.get("accuracy", {})
        ref_s = REFERENCE_BASELINE_WALL_S.get(dname)
        b1_wall = r.get("baseline_1t_wall_s") or base_decks.get(dname, {}).get("wall_s")
        scale_1t = (
            round(b1_wall / r["wall_s"], 3)
            if (b1_wall and b1_wall > 0 and r["wall_s"] > 0)
            else None
        )
        decks_summary[dname] = {
            "wall_s": r["wall_s"],
            "speedup_vs_ref": round(ref_s / r["wall_s"], 3) if (ref_s and r["wall_s"] > 0) else None,
            **({"baseline_1t_wall_s": b1_wall if num_threads > 1 else r["wall_s"], "scaling_vs_1t": (scale_1t if num_threads > 1 else 1.0)} if (num_threads > 1 or include_mt_fields) else {}),
            "tran_s": ru.get("tran_analysis_s"),
            "load_s": ru.get("tran_load_s"),
            "factor_s": ru.get("tran_factor_s"),
            "solve_s": ru.get("tran_solve_s"),
            "trunc_s": ru.get("tran_trunc_s"),
            "tot_iter": ru.get("tot_iter"),
            "eqns": ru.get("eqns"),
            "pass": (r.get("rc") == 0 and bool(ac.get("pass", False))),
            "rel_rms": ac.get("worst_rel_rms"),
            "exact_grid": ac.get("exact_grid"),
            "sar_codes_match": ac.get("sar_codes_match"),
            "sar_codes_count": len(ac.get("sar_codes_cand", [])),
            "eoc_max_dt_ps": ac.get("eoc_max_dt_ps"),
            "sdm_bits_match": ac.get("sdm_bits_match"),
            "sdm_bits_count": ac.get("sdm_bits_count", 0),
            "sdm_pdm_max_dt_ps": ac.get("sdm_pdm_max_dt_ps"),
            "sdm_dac_corr": ac.get("sdm_dac_corr"),
            "pll_code": ac.get("pll_code_cand"),
            "pll_code_match": ac.get("pll_code_match"),
            "pll_fout_mhz": ac.get("pll_fout_mhz"),
            "pll_vc_final_v": ac.get("pll_vc_final_v"),
            "opa_tasks_count": ac.get("opa_tasks_count", 0),
            "riscv_cycles_match": ac.get("riscv_cycles_match"),
            "riscv_cycles_count": ac.get("riscv_cycles_count", 0),
        }

    entry: Dict[str, Any] = {
        "entry_id": f"{sub['submission_id']}__{solver}" if num_threads == 1 else f"{sub['submission_id']}__{solver}__{num_threads}t",
        "submission_id": sub["submission_id"],
        "timestamp_utc": sub.get("timestamp_utc"),
        "solver": solver,
        "num_threads": num_threads,
        "all_pass": all_pass,
        "worst_rel_rms": worst_rel_rms,
        "host": sub["host"],
        "core_class": sub["core_class"],
        "build": sub["build"],
        "commit": commit_info["commit"],
        "short_commit": commit_info["short_commit"],
        "commit_url": commit_info["commit_url"],
        "git_branch": commit_info["git_branch"],
        "probe_total_s": probe_total_s,
        "probe_geomean_s": probe_geomean_s,
        "probe_geomean_speedup": probe_geomean_speedup,
        "hero_wall_s": hero_wall_s,
        "hero_speedup": hero_speedup,
        "decks": decks_summary,
    }
    if num_threads > 1 or include_mt_fields:
        b1_probe_gm = baseline_1t.get("probe_geomean_s") if baseline_1t else (probe_geomean_s if num_threads == 1 else None)
        b1_hero = baseline_1t.get("hero_wall_s") if baseline_1t else (hero_wall_s if num_threads == 1 else None)
        b1_tran_times = [base_decks[d]["wall_s"] for d in TRAN_PROBE_DECKS if d in base_decks]
        b1_tran_gm = geomean(b1_tran_times) if len(b1_tran_times) == len(TRAN_PROBE_DECKS) else (tran_probe_geomean_s if num_threads == 1 else None)
        entry.update({
            "tran_probe_geomean_s": tran_probe_geomean_s,
            "tran_probe_geomean_speedup": tran_probe_geomean_speedup,
            "baseline_1t_entry_id": baseline_1t.get("entry_id") if baseline_1t else (entry["entry_id"] if num_threads == 1 else None),
            "probe_geomean_scaling_vs_1t": 1.0 if (num_threads == 1 and probe_geomean_s) else (round(b1_probe_gm / probe_geomean_s, 3) if (b1_probe_gm and probe_geomean_s) else None),
            "tran_probe_geomean_scaling_vs_1t": 1.0 if (num_threads == 1 and tran_probe_geomean_s) else (round(b1_tran_gm / tran_probe_geomean_s, 3) if (b1_tran_gm and tran_probe_geomean_s) else None),
            "hero_scaling_vs_1t": 1.0 if (num_threads == 1 and hero_wall_s) else (round(b1_hero / hero_wall_s, 3) if (b1_hero and hero_wall_s) else None),
        })
    return entry


def build() -> None:
    submissions_1c: List[Dict[str, Any]] = []
    entries_1c: List[Dict[str, Any]] = []
    mt_raw_subs: List[Dict[str, Any]] = []

    for path in sorted(RESULTS_DIR.glob("*.json")):
        sub = json.loads(path.read_text())
        if sub.get("build", {}).get("pdk_mode") == "precompiled_uselib":
            continue
        mode = sub.get("mode", "single_core")
        if mode == "multi_thread":
            mt_raw_subs.append(sub)
            continue
        if mode != "single_core":
            continue

        submissions_1c.append(sub)
        commit_info = extract_commit_info(sub)

        # Group single-core runs within a submission by solver (klu vs sparse)
        by_solver: Dict[str, Dict[str, Dict[str, Any]]] = {}
        for r in sub.get("runs", []):
            if r.get("num_threads", 1) != 1:
                continue
            by_solver.setdefault(r["solver"], {})[r["deck"]] = r

        for solver, deck_map in sorted(by_solver.items()):
            entries_1c.append(_build_entry(sub, commit_info, solver, 1, deck_map))

    # Default sort (single-core): fastest probe_geomean_s (or hero_wall_s) first
    entries_1c.sort(
        key=lambda e: (
            0 if e["all_pass"] else 1,
            e["probe_geomean_s"] if e["probe_geomean_s"] is not None else 1e9,
            e["hero_wall_s"] if e["hero_wall_s"] is not None else 1e9,
        )
    )

    # Index 1-core baselines by (cpu_model, build.name, solver) for MT scaling comparison
    baseline_1t_map: Dict[tuple, Dict[str, Any]] = {}
    for e in entries_1c:
        key = (e["host"].get("cpu_model"), e["build"].get("name"), e["solver"])
        if key not in baseline_1t_map:
            baseline_1t_map[key] = e

    # Also allow multi_thread 1t reference submissions (e.g. external simulators) to seed baseline_1t_map
    for sub in mt_raw_subs:
        commit_info = extract_commit_info(sub)
        by_1t: Dict[str, Dict[str, Dict[str, Any]]] = {}
        for r in sub.get("runs", []):
            nt = int(r.get("num_threads") or sub.get("num_threads") or 1)
            if nt == 1:
                by_1t.setdefault(r["solver"], {})[r["deck"]] = r
        for solver, deck_map in sorted(by_1t.items()):
            key = (sub["host"].get("cpu_model"), sub["build"].get("name"), solver)
            if key not in baseline_1t_map:
                baseline_1t_map[key] = _build_entry(sub, commit_info, solver, 1, deck_map)

    # Build multi-thread entries separately (never mixed into leaderboard.json),
    # including 1t (core_count=1) points so MT scaling curves start cleanly at 1t!
    entries_mt: List[Dict[str, Any]] = []
    for sub in mt_raw_subs:
        commit_info = extract_commit_info(sub)
        by_key: Dict[tuple, Dict[str, Dict[str, Any]]] = {}
        for r in sub.get("runs", []):
            nt = int(r.get("num_threads") or sub.get("num_threads") or 1)
            by_key.setdefault((r["solver"], nt), {})[r["deck"]] = r
        for (solver, nt), deck_map in sorted(by_key.items()):
            b1 = baseline_1t_map.get((sub["host"].get("cpu_model"), sub["build"].get("name"), solver))
            entries_mt.append(_build_entry(sub, commit_info, solver, nt, deck_map, baseline_1t=b1, include_mt_fields=True))

    # For MT series whose 1t baseline lives in single-core leaderboard.json, add a matching 1t point
    import copy as _copy
    mt_has_1t = {
        (e["host"].get("cpu_model"), e["build"].get("name"), e.get("short_commit") or "", e["solver"])
        for e in entries_mt if e.get("num_threads") == 1
    }
    mt_series_rep: Dict[tuple, Dict[str, Any]] = {}
    for e in entries_mt:
        skey = (e["host"].get("cpu_model"), e["build"].get("name"), e.get("short_commit") or "", e["solver"])
        if skey not in mt_series_rep or e["num_threads"] < mt_series_rep[skey]["num_threads"]:
            mt_series_rep[skey] = e

    extra_1t: List[Dict[str, Any]] = []
    for skey, rep in mt_series_rep.items():
        if skey in mt_has_1t:
            continue
        b1 = baseline_1t_map.get((rep["host"].get("cpu_model"), rep["build"].get("name"), rep["solver"]))
        if not b1:
            continue
        e1 = _copy.deepcopy(b1)
        e1["entry_id"] = f"{rep['submission_id'].rsplit('-', 1)[0]}_1t__{rep['solver']}__1t"
        e1["num_threads"] = 1
        e1["host"] = _copy.deepcopy(rep["host"])
        e1["build"] = _copy.deepcopy(rep["build"])
        e1["commit"] = rep["commit"]
        e1["short_commit"] = rep["short_commit"]
        e1["commit_url"] = rep.get("commit_url")
        e1["git_branch"] = rep.get("git_branch")
        e1["solver"] = rep["solver"]
        e1["baseline_1t_entry_id"] = b1["entry_id"]
        e1["probe_geomean_scaling_vs_1t"] = 1.0 if e1.get("probe_geomean_s") else None
        t_walls = [e1["decks"][d]["wall_s"] for d in TRAN_PROBE_DECKS if d in e1.get("decks", {}) and e1["decks"][d].get("wall_s")]
        t_sps = [e1["decks"][d]["speedup_vs_ref"] for d in TRAN_PROBE_DECKS if d in e1.get("decks", {}) and e1["decks"][d].get("speedup_vs_ref")]
        if len(t_walls) == len(TRAN_PROBE_DECKS):
            e1["tran_probe_geomean_s"] = round(geomean(t_walls), 4)
            e1["tran_probe_geomean_speedup"] = round(geomean(t_sps), 3) if len(t_sps) == len(TRAN_PROBE_DECKS) else None
            e1["tran_probe_geomean_scaling_vs_1t"] = 1.0
        else:
            e1["tran_probe_geomean_s"] = None
            e1["tran_probe_geomean_speedup"] = None
            e1["tran_probe_geomean_scaling_vs_1t"] = None
        e1["hero_scaling_vs_1t"] = 1.0 if e1.get("hero_wall_s") else None
        for dval in (e1.get("decks") or {}).values():
            if isinstance(dval, dict) and dval.get("wall_s") is not None:
                dval["baseline_1t_wall_s"] = dval["wall_s"]
                dval["scaling_vs_1t"] = 1.0
        extra_1t.append(e1)
    entries_mt.extend(extra_1t)

    entries_mt.sort(
        key=lambda e: (
            0 if e["all_pass"] else 1,
            e["hero_wall_s"] if e["hero_wall_s"] is not None else 1e9,
            e["tran_probe_geomean_s"] if e.get("tran_probe_geomean_s") is not None else 1e9,
        )
    )

    now_utc = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    ref_block = {
        "description": "Stock ngspice-47 (Sparse 1-core) on AMD Ryzen 9 7940HX (Zen 4)",
        "wall_s": REFERENCE_BASELINE_WALL_S,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(
        json.dumps(
            {
                "generated_utc": now_utc,
                "mode": "single_core",
                "reference_baseline": ref_block,
                "probe_decks": PROBE_DECKS,
                "hero_deck": HERO_DECK,
                "scaling_decks": SCALING_DECKS,
                "deck_meta": DECK_META,
                "entry_count": len(entries_1c),
                "entries": entries_1c,
            },
            indent=2,
        )
        + "\n"
    )
    print(f"Built leaderboard: {OUT_PATH} ({len(entries_1c)} single-core entries from {len(submissions_1c)} submissions)")

    OUT_MT_PATH.write_text(
        json.dumps(
            {
                "generated_utc": now_utc,
                "mode": "multi_thread",
                "reference_baseline": ref_block,
                "probe_decks": PROBE_DECKS,
                "tran_probe_decks": TRAN_PROBE_DECKS,
                "hero_deck": HERO_DECK,
                "scaling_decks": SCALING_DECKS,
                "deck_meta": DECK_META,
                "entry_count": len(entries_mt),
                "entries": entries_mt,
            },
            indent=2,
        )
        + "\n"
    )
    print(f"Built multi-thread leaderboard: {OUT_MT_PATH} ({len(entries_mt)} multi-thread entries from {len(mt_raw_subs)} submissions)")


if __name__ == "__main__":
    build()
