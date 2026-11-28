#!/usr/bin/env python3
"""Generate warm light-theme MNA matrix sparsity SVG plots and print exact device counts."""
from __future__ import annotations

import base64
import html
import os
import re
import struct
import subprocess
import tempfile
import zlib
from collections import Counter
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DECKS_DIR = REPO_ROOT / "decks"
CIRCUITS_DIR = REPO_ROOT / "circuits"
PDK_DIR = REPO_ROOT / "pdk"
OUT_DIR = REPO_ROOT / "docs" / "img"
NGSPICE_BIN = Path(
    os.environ.get(
        "NGSPICE_BIN",
        "/Users/yukidama/openmpw/ngspice-opt/build-opt-apple-pgo/src/ngspice",
    )
)

# Warm stylesheet palette matching style.css and gen_waveform_plots.py
BG_CANVAS = "#fffaf6"
BG_PLOT = "#ffffff"
BORDER_COL = "#f0dccd"
TEXT_COL = "#2b1a17"
MUTED_COL = "#7a5c52"
COL_ORANGE = (0xFF, 0x7F, 0x0E)   # #ff7f0e
COL_BURNT = (0xC2, 0x41, 0x0C)    # #c2410c
COL_BRAND = (0xD9, 0x42, 0x3A)    # #d9423a
COL_DEEP = (0x7F, 0x1D, 0x1D)     # #7f1d1d
COL_BLUE = "#2f7fd1"


def encode_png_rgb(rgb: np.ndarray) -> bytes:
    """Encode an HxWx3 uint8 array to a lossless PNG byte string using stdlib zlib."""
    h, w, c = rgb.shape
    assert c == 3 and rgb.dtype == np.uint8

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(h))
    ihdr = struct.pack("!IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=9))
        + chunk(b"IEND", b"")
    )


def _lerp_rgb(c0: Tuple[int, int, int], c1: Tuple[int, int, int], t: float) -> Tuple[int, int, int]:
    return (
        int(round(c0[0] + (c1[0] - c0[0]) * t)),
        int(round(c0[1] + (c1[1] - c0[1]) * t)),
        int(round(c0[2] + (c1[2] - c0[2]) * t)),
    )


def density_to_rgb(t: float) -> Tuple[int, int, int]:
    """Map normalized log-density t in [0, 1] to warm orange -> burnt orange -> deep crimson."""
    t = max(0.0, min(1.0, t))
    if t < 0.5:
        return _lerp_rgb(COL_ORANGE, COL_BURNT, t * 2.0)
    return _lerp_rgb(COL_BURNT, COL_DEEP, (t - 0.5) * 2.0)


def extract_deck_mna_and_devices(deck_name: str) -> Tuple[int, np.ndarray, np.ndarray, np.ndarray, Counter]:
    """Run ngspice with KLU mdump + listing expand to get exact unfactored MNA matrix & device counts."""
    txt = (DECKS_DIR / f"{deck_name}.cir").read_text()
    txt = txt.replace("../pdk/", str(PDK_DIR.resolve()) + "/")
    txt = txt.replace("../circuits/", str(CIRCUITS_DIR.resolve()) + "/")

    lines: List[str] = []
    for l in txt.splitlines():
        ls = l.strip().lower()
        if ls.startswith("option ") and "sparse" in ls:
            continue
        if ls.startswith("tran "):
            lines.append("option klu")
            lines.append("tran 1p 1p uic")
            lines.append("mdump")
            lines.append("listing expand > expanded.txt")
        elif ls.startswith("write ") or ls.startswith("rusage"):
            continue
        else:
            lines.append(l)

    with tempfile.TemporaryDirectory(prefix="ngmna_") as tmp:
        wd = Path(tmp)
        (wd / ".spiceinit").write_text("set ngbehavior=hsa\nset num_threads=1\n")
        (wd / "run.cir").write_text("\n".join(lines) + "\n")
        env = os.environ.copy()
        env["OMP_NUM_THREADS"] = "1"
        r = subprocess.run(
            [str(NGSPICE_BIN), "-b", str(wd / "run.cir"), "-o", str(wd / "out.log")],
            cwd=str(wd),
            env=env,
            capture_output=True,
            text=True,
        )
        if r.returncode != 0:
            raise RuntimeError(f"ngspice failed for {deck_name}: {r.stderr}")

        rows_l: List[int] = []
        cols_l: List[int] = []
        vals_l: List[float] = []
        pat = re.compile(r"^Row:\s*(\d+)\s+Col:\s*(\d+)\s+Value:\s*([+-]?[0-9.eE+-]+)")
        for line in (wd / "out.log").read_text(errors="replace").splitlines():
            m = pat.match(line.strip())
            if m:
                rows_l.append(int(m.group(1)))
                cols_l.append(int(m.group(2)))
                vals_l.append(float(m.group(3)))

        cnt: Counter = Counter()
        for line in (wd / "expanded.txt").read_text(errors="replace").splitlines():
            m = re.match(r"^\s*\d+\s*:\s*([a-zA-Z])", line)
            if m:
                cnt[m.group(1).lower()] += 1

    rows = np.asarray(rows_l, dtype=np.int32)
    cols = np.asarray(cols_l, dtype=np.int32)
    vals = np.asarray(vals_l, dtype=np.float64)
    n = int(max(rows.max(), cols.max())) if len(rows) else 0
    return n, rows, cols, vals, cnt


def extract_opa_mna_and_stats() -> Tuple[str, int, np.ndarray, np.ndarray, np.ndarray, Counter, Dict[str, int]]:
    """Inspect all 1,000 opa1000 circuits and dump exact MNA of median-size post-PEX op-amp."""
    opa_files = sorted((CIRCUITS_DIR / "opa1000").glob("p_*.cir"))
    # First find median by raw element count (excluding top-level Xopamp_dut wrapper)
    sizes: List[Tuple[int, Path]] = []
    for p in opa_files:
        n_el = 0
        for line in p.read_text().splitlines():
            ls = line.strip()
            if not ls or ls.startswith("*") or ls.startswith("."):
                continue
            if ls.lower().startswith("xopamp") or ls.lower().startswith("xdut"):
                continue
            n_el += 1
        sizes.append((n_el, p))
    sizes.sort(key=lambda x: x[0])
    min_p = sizes[0][1]
    med_p = sizes[len(sizes) // 2][1]
    max_p = sizes[-1][1]

    def _run_opa_one(p: Path) -> Tuple[int, np.ndarray, np.ndarray, np.ndarray, Counter]:
        with tempfile.TemporaryDirectory(prefix="ngmna_opa_") as tmp:
            wd = Path(tmp)
            (wd / ".spiceinit").write_text("set ngbehavior=hsa\nset num_threads=1\n")
            pdk_inc = (DECKS_DIR / "pdk_opa.inc").read_text().replace("../pdk/", str(PDK_DIR.resolve()) + "/")
            (wd / "pdk_opa.inc").write_text(pdk_inc)
            cir_txt = p.read_text()
            cir_txt = re.sub(r"(?im)^\s*\.end\s*$", "", cir_txt)
            cir_txt += (
                "\n.control\n"
                "option klu\n"
                "op\n"
                "mdump\n"
                "listing expand > expanded.txt\n"
                "quit\n"
                ".endc\n"
                ".end\n"
            )
            (wd / "run.cir").write_text(cir_txt)
            env = os.environ.copy()
            env["OMP_NUM_THREADS"] = "1"
            r = subprocess.run(
                [str(NGSPICE_BIN), "-b", str(wd / "run.cir"), "-o", str(wd / "out.log")],
                cwd=str(wd),
                env=env,
                capture_output=True,
                text=True,
            )
            if r.returncode != 0:
                raise RuntimeError(f"ngspice failed for {p.name}: {r.stderr}")
            rows_l, cols_l, vals_l = [], [], []
            pat = re.compile(r"^Row:\s*(\d+)\s+Col:\s*(\d+)\s+Value:\s*([+-]?[0-9.eE+-]+)")
            for line in (wd / "out.log").read_text(errors="replace").splitlines():
                m = pat.match(line.strip())
                if m:
                    rows_l.append(int(m.group(1)))
                    cols_l.append(int(m.group(2)))
                    vals_l.append(float(m.group(3)))
            cnt: Counter = Counter()
            for line in (wd / "expanded.txt").read_text(errors="replace").splitlines():
                m = re.match(r"^\s*\d+\s*:\s*([a-zA-Z])", line)
                if m:
                    cnt[m.group(1).lower()] += 1
        rows = np.asarray(rows_l, dtype=np.int32)
        cols = np.asarray(cols_l, dtype=np.int32)
        vals = np.asarray(vals_l, dtype=np.float64)
        n = int(max(rows.max(), cols.max())) if len(rows) else 0
        return n, rows, cols, vals, cnt

    n_min, _, _, _, c_min = _run_opa_one(min_p)
    n_med, r_med, c_med, v_med, cnt_med = _run_opa_one(med_p)
    n_max, _, _, _, c_max = _run_opa_one(max_p)

    # Extract design title from first comment line of med_p
    hdr = med_p.read_text().splitlines()[0].lstrip("* ").strip()
    stats = {
        "min_devs": sum(c_min.values()),
        "med_devs": sum(cnt_med.values()),
        "max_devs": sum(c_max.values()),
        "min_n": n_min,
        "med_n": n_med,
        "max_n": n_max,
        "total_1k_approx": sum(s for s, _ in sizes),
    }
    return hdr, n_med, r_med, c_med, v_med, cnt_med, stats


def fmt_dev_breakdown(cnt: Counter) -> str:
    order = [
        ("m", "MOS"),
        ("r", "R"),
        ("c", "C"),
        ("b", "B"),
        ("e", "E"),
        ("g", "G"),
        ("v", "V"),
        ("i", "I"),
        ("d", "D"),
    ]
    parts = [f"{cnt[k]:,} {lbl}" for k, lbl in order if cnt.get(k, 0) > 0]
    other = sum(v for k, v in cnt.items() if k not in {x[0] for x in order})
    if other:
        parts.append(f"{other:,} other")
    return " · ".join(parts)


_SPICE_FILE_CACHE: Dict[str, List[List[str]]] = {}


def _tokenize_spice_line(line: str) -> List[str]:
    toks: List[str] = []
    i, n = 0, len(line)

    def _read_tok(pos: int) -> Tuple[str, int]:
        in_q = False
        qch = ""
        cur = pos
        while cur < n:
            ch = line[cur]
            if in_q:
                if ch == qch:
                    in_q = False
                cur += 1
            else:
                if ch.isspace():
                    break
                if ch in ("'", '"', "{"):
                    in_q = True
                    qch = "}" if ch == "{" else ch
                cur += 1
        return line[pos:cur], cur

    while i < n:
        while i < n and line[i].isspace():
            i += 1
        if i >= n:
            break
        tok, i = _read_tok(i)
        if tok == "=" and toks:
            while i < n and line[i].isspace():
                i += 1
            rhs, i = _read_tok(i)
            toks[-1] = toks[-1] + "=" + rhs
        elif tok.endswith("=") and i < n:
            while i < n and line[i].isspace():
                i += 1
            rhs, i = _read_tok(i)
            toks.append(tok + rhs)
        elif tok.startswith("=") and toks:
            toks[-1] = toks[-1] + tok
        else:
            toks.append(tok)
    return toks


def _get_spice_file_tokens(p: Path) -> List[List[str]]:
    key = str(p)
    if key in _SPICE_FILE_CACHE:
        return _SPICE_FILE_CACHE[key]
    logical: List[str] = []
    for raw in p.read_text(errors="replace").splitlines():
        s = raw.strip()
        if not s or s.startswith("*"):
            continue
        in_q = False
        qch = ""
        cut = len(s)
        for idx, ch in enumerate(s):
            if in_q:
                if ch == qch:
                    in_q = False
            elif ch in ("'", '"', "{"):
                in_q = True
                qch = "}" if ch == "{" else ch
            elif ch == ";":
                cut = idx
                break
        s = s[:cut].strip()
        if not s:
            continue
        if s.startswith("+") and logical:
            logical[-1] = logical[-1] + " " + s[1:].strip()
        else:
            logical.append(s)
    res = [t for t in (_tokenize_spice_line(l) for l in logical) if t]
    _SPICE_FILE_CACHE[key] = res
    return res


def extract_static_mna_and_devices(deck_name: str) -> Tuple[int, np.ndarray, np.ndarray, np.ndarray, Counter]:
    """Statically expand hierarchical SPICE netlist and stamp exact unfactored MNA sparsity without running transient."""
    deck_path = DECKS_DIR / f"{deck_name}.cir"
    subckts: Dict[str, Tuple[List[str], Dict[str, str], List[List[str]]]] = {}
    models: Dict[str, Tuple[str, str]] = {}
    top_lines: List[List[str]] = []
    visited_libs = set()

    def parse_tok_lines(tok_lines: List[List[str]], base_dir: Path) -> None:
        in_ctrl = False
        sub_stack: List[Tuple[str, List[str], Dict[str, str], List[List[str]]]] = []
        for toks in tok_lines:
            t0 = toks[0].lower()
            if t0 == ".control":
                in_ctrl = True
                continue
            if t0 == ".endc":
                in_ctrl = False
                continue
            if in_ctrl:
                continue
            if t0 == ".include":
                inc_p = (base_dir / toks[1].strip("'\"")).resolve()
                parse_tok_lines(_get_spice_file_tokens(inc_p), inc_p.parent)
            elif t0 == ".lib" and len(toks) >= 3:
                lib_p = (base_dir / toks[1].strip("'\"")).resolve()
                sec = toks[2].strip("'\"").lower()
                lkey = (str(lib_p), sec)
                if lkey not in visited_libs:
                    visited_libs.add(lkey)
                    sec_t: List[List[str]] = []
                    in_sec = False
                    depth = 0
                    for st in _get_spice_file_tokens(lib_p):
                        s0 = st[0].lower()
                        if s0 == ".lib" and len(st) == 2:
                            if not in_sec and st[1].strip("'\"").lower() == sec:
                                in_sec = True
                                depth = 1
                                continue
                            elif in_sec:
                                depth += 1
                        elif s0 == ".endl" and in_sec:
                            depth -= 1
                            if depth == 0:
                                in_sec = False
                                break
                        if in_sec:
                            sec_t.append(st)
                    parse_tok_lines(sec_t, lib_p.parent)
            elif t0 == ".subckt":
                sname = toks[1].lower()
                ports: List[str] = []
                defaults: Dict[str, str] = {}
                in_params = False
                for tk in toks[2:]:
                    tl = tk.lower()
                    if tl == "params:":
                        in_params = True
                        continue
                    if "=" in tl:
                        in_params = True
                        k, v = tl.split("=", 1)
                        defaults[k] = v.strip("'\"{}")
                    elif not in_params:
                        ports.append(tl)
                sub_stack.append((sname, ports, defaults, []))
            elif t0 == ".ends":
                if sub_stack:
                    sname, ports, defaults, body = sub_stack.pop()
                    subckts[sname] = (ports, defaults, body)
            elif t0 == ".model":
                mname = toks[1].lower()
                mtype = toks[2].lower().split("(")[0] if len(toks) > 2 else ""
                models[mname] = (mtype, " ".join(toks).lower())
            elif t0.startswith("."):
                if not sub_stack:
                    top_lines.append(toks)
            else:
                if sub_stack:
                    sub_stack[-1][3].append(toks)
                else:
                    top_lines.append(toks)

    parse_tok_lines(_get_spice_file_tokens(deck_path), deck_path.parent)

    has_shunt_diag = False
    for toks in top_lines:
        if toks[0].lower().startswith(".opt"):
            joined = " ".join(toks[1:]).lower()
            for opt_k in ("cshunt=", "rshunt="):
                m = re.search(rf"{opt_k}([0-9.eE+-]+)", joined)
                if m and float(m.group(1)) > 0:
                    has_shunt_diag = True

    node_map: Dict[str, int] = {"0": 0, "gnd": 0}
    next_node = 1
    next_br = 1

    def get_nid(name: str) -> int:
        nonlocal next_node
        nl = name.lower()
        nid = node_map.get(nl)
        if nid is None:
            nid = next_node
            node_map[nl] = nid
            next_node += 1
        return nid

    def alloc_anon() -> int:
        nonlocal next_node
        nid = next_node
        next_node += 1
        return nid

    def alloc_br() -> int:
        nonlocal next_br
        b = -next_br
        next_br += 1
        return b

    buf_r: List[int] = []
    buf_c: List[int] = []
    chunks: List[Tuple[np.ndarray, np.ndarray]] = []

    def flush_buf() -> None:
        if buf_r:
            chunks.append((np.asarray(buf_r, dtype=np.int32), np.asarray(buf_c, dtype=np.int32)))
            buf_r.clear()
            buf_c.clear()

    def stamp(r: int, c: int) -> None:
        if r != 0 and c != 0:
            buf_r.append(r)
            buf_c.append(c)
            if len(buf_r) >= 2_000_000:
                flush_buf()

    def stamp_block(nodes: Tuple[int, ...]) -> None:
        nz = [x for x in nodes if x != 0]
        for r in nz:
            for c in nz:
                buf_r.append(r)
                buf_c.append(c)
        if len(buf_r) >= 2_000_000:
            flush_buf()

    dev_cnt: Counter = Counter()
    compiled_subs = {
        sname: (ports, defaults, [(t[0][0].lower(), t) for t in body])
        for sname, (ports, defaults, body) in subckts.items()
    }

    def resolve_node(tok: str, prefix: str, port_env: Dict[str, int]) -> int:
        tl = tok.lower()
        if tl in ("0", "gnd"):
            return 0
        nid = port_env.get(tl)
        if nid is not None:
            return nid
        return get_nid(f"{prefix}.{tl}" if prefix else tl)

    def eval_pos_param(toks: List[str], key: str, param_env: Dict[str, str]) -> bool:
        kl = key + "="
        for tk in toks:
            tl = tk.lower()
            if tl.startswith(kl):
                val = tl[len(kl):].strip("'\"{}")
                while val in param_env:
                    nxt = param_env[val]
                    if nxt == val:
                        break
                    val = nxt
                try:
                    return float(val) > 0.0
                except ValueError:
                    if val in ("0", "0.0", "0e0", "") or re.match(r"^0(?:\.0+)?\s*[*\/]", val):
                        return False
                    return True
        return False

    def expand_ops(ops: List[Tuple[str, List[str]]], prefix: str, port_env: Dict[str, int], param_env: Dict[str, str]) -> None:
        for c0, toks in ops:
            if c0 == ".":
                continue
            if c0 == "x":
                last_pos = len(toks) - 1
                call_params: Dict[str, str] = {}
                while last_pos > 1 and ("=" in toks[last_pos] or toks[last_pos].lower() == "params:"):
                    if "=" in toks[last_pos]:
                        k, v = toks[last_pos].split("=", 1)
                        vl = v.strip("'\"{}").lower()
                        call_params[k.lower()] = param_env.get(vl, vl)
                    last_pos -= 1
                sname = toks[last_pos].lower()
                ports, defaults, sub_ops = compiled_subs[sname]
                sub_params = defaults.copy()
                sub_params.update(call_params)
                child_env = {p: resolve_node(nt, prefix, port_env) for p, nt in zip(ports, toks[1:last_pos])}
                inst_name = toks[0].lower()
                expand_ops(sub_ops, f"{prefix}.{inst_name}" if prefix else inst_name, child_env, sub_params)
            elif c0 == "m":
                dev_cnt["m"] += 1
                nd = resolve_node(toks[1], prefix, port_env)
                ng = resolve_node(toks[2], prefix, port_env)
                ns = resolve_node(toks[3], prefix, port_env)
                nb = resolve_node(toks[4], prefix, port_env)
                dp = alloc_anon() if eval_pos_param(toks[6:], "nrd", param_env) else nd
                sp = alloc_anon() if eval_pos_param(toks[6:], "nrs", param_env) else ns
                stamp_block((dp, ng, sp, nb))
                if dp != nd:
                    stamp_block((nd, dp))
                if sp != ns:
                    stamp_block((ns, sp))
            elif c0 == "r":
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                rest = " ".join(toks[3:]).lower()
                if re.search(r"\bv\s*\(|\bi\s*\(|\btime\b", rest):
                    dev_cnt["b"] += 1
                    stamp_block((n1, n2))
                    for vm in re.finditer(r"\bv\s*\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)", rest):
                        va = resolve_node(vm.group(1), prefix, port_env)
                        vb = resolve_node(vm.group(2), prefix, port_env) if vm.group(2) else 0
                        for r in (n1, n2):
                            if r != 0:
                                stamp(r, va)
                                stamp(r, vb)
                else:
                    dev_cnt["r"] += 1
                    stamp_block((n1, n2))
            elif c0 == "c":
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                rest = " ".join(toks[3:]).lower()
                if re.search(r"\bv\s*\(|\bi\s*\(|\btime\b", rest):
                    # inpcom.c capacitance B-source transformation (G + R + C + Vcurrmeas + Rpar + B)
                    dev_cnt["g"] += 1
                    dev_cnt["r"] += 2
                    dev_cnt["c"] += 1
                    dev_cnt["v"] += 1
                    dev_cnt["b"] += 1
                    int1 = alloc_anon()
                    int2 = alloc_anon()
                    br_v = alloc_br()
                    stamp(int1, n2)
                    stamp(int1, n1)
                    stamp(int1, int1)
                    stamp_block((int1, int2))
                    stamp(int2, br_v)
                    stamp(br_v, int2)
                    stamp_block((n1, n2))
                    stamp(n1, br_v)
                    stamp(n2, br_v)
                    for vm in re.finditer(r"\bv\s*\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)", rest):
                        va = resolve_node(vm.group(1), prefix, port_env)
                        vb = resolve_node(vm.group(2), prefix, port_env) if vm.group(2) else 0
                        for r in (n1, n2):
                            if r != 0:
                                stamp(r, va)
                                stamp(r, vb)
                else:
                    dev_cnt["c"] += 1
                    stamp_block((n1, n2))
            elif c0 == "d":
                dev_cnt["d"] += 1
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                mname = toks[3].lower() if len(toks) > 3 else ""
                has_rs = True
                if mname in models:
                    mtxt = models[mname][1]
                    if "rs" not in mtxt or re.search(r"\brs\s*=\s*0(?:\.0+)?\b", mtxt):
                        has_rs = False
                if has_rs:
                    np_int = alloc_anon()
                    stamp_block((n1, np_int))
                    stamp_block((np_int, n2))
                else:
                    stamp_block((n1, n2))
            elif c0 == "v":
                dev_cnt["v"] += 1
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                br = alloc_br()
                stamp(n1, br)
                stamp(n2, br)
                stamp(br, n1)
                stamp(br, n2)
            elif c0 == "i":
                dev_cnt["i"] += 1
                resolve_node(toks[1], prefix, port_env)
                resolve_node(toks[2], prefix, port_env)
            elif c0 == "e":
                dev_cnt["e"] += 1
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                br = alloc_br()
                stamp(n1, br)
                stamp(n2, br)
                stamp(br, n1)
                stamp(br, n2)
                rest = " ".join(toks[3:]).lower()
                if "vol=" in rest or "value=" in rest:
                    for vm in re.finditer(r"\bv\s*\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)", rest):
                        va = resolve_node(vm.group(1), prefix, port_env)
                        vb = resolve_node(vm.group(2), prefix, port_env) if vm.group(2) else 0
                        stamp(br, va)
                        stamp(br, vb)
                elif len(toks) >= 5:
                    stamp(br, resolve_node(toks[3], prefix, port_env))
                    stamp(br, resolve_node(toks[4], prefix, port_env))
            elif c0 == "g":
                dev_cnt["g"] += 1
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                nc1 = resolve_node(toks[3], prefix, port_env)
                nc2 = resolve_node(toks[4], prefix, port_env)
                for r in (n1, n2):
                    if r != 0:
                        stamp(r, nc1)
                        stamp(r, nc2)
            elif c0 == "b":
                dev_cnt["b"] += 1
                n1 = resolve_node(toks[1], prefix, port_env)
                n2 = resolve_node(toks[2], prefix, port_env)
                rest = " ".join(toks[3:]).lower()
                if re.match(r"^v\s*=", rest):
                    br = alloc_br()
                    stamp(n1, br)
                    stamp(n2, br)
                    stamp(br, n1)
                    stamp(br, n2)
                    for vm in re.finditer(r"\bv\s*\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)", rest):
                        va = resolve_node(vm.group(1), prefix, port_env)
                        vb = resolve_node(vm.group(2), prefix, port_env) if vm.group(2) else 0
                        stamp(br, va)
                        stamp(br, vb)
                else:
                    for vm in re.finditer(r"\bv\s*\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)", rest):
                        va = resolve_node(vm.group(1), prefix, port_env)
                        vb = resolve_node(vm.group(2), prefix, port_env) if vm.group(2) else 0
                        for r in (n1, n2):
                            if r != 0:
                                stamp(r, va)
                                stamp(r, vb)

    expand_ops([(t[0][0].lower(), t) for t in top_lines], "", {}, {})

    n_volt = next_node - 1
    n_br = next_br - 1
    if has_shunt_diag:
        for v in range(1, n_volt + 1):
            stamp(v, v)
    flush_buf()

    n_total = n_volt + n_br
    key_parts = [
        (np.where(ar < 0, n_volt - ar, ar).astype(np.int64) << 32)
        | np.where(ac < 0, n_volt - ac, ac).astype(np.int64)
        for ar, ac in chunks
    ]
    uniq = np.unique(np.concatenate(key_parts)) if key_parts else np.empty(0, dtype=np.int64)
    rows = (uniq >> 32).astype(np.int32)
    cols = (uniq & 0xFFFFFFFF).astype(np.int32)
    return n_total, rows, cols, np.empty(0, dtype=np.float64), dev_cnt


def write_mna_svg(
    out_path: Path,
    title: str,
    subtitle_extra: str,
    n: int,
    rows: np.ndarray,
    cols: np.ndarray,
    vals: np.ndarray,
    dev_cnt: Counter,
    sparse_fill: int | None = None,
    fill_label: str = "Sp fill",
) -> None:
    nnz = len(rows)
    density_pct = (100.0 * nnz / (n * n)) if n > 0 else 0.0
    total_devs = sum(dev_cnt.values())

    W, H = 460, 466
    px0, py0, psize = 76, 86, 300

    # Tick positions
    tick_fs = "8.5" if n >= 100_000 else "10"
    yaxis_x = 13 if n >= 100_000 else 20
    tick_vals = [1, max(1, n // 4), max(1, n // 2), max(1, (3 * n) // 4), n]
    ticks_svg: List[str] = []
    for tv in tick_vals:
        frac = (tv - 1) / max(n - 1, 1)
        x = px0 + frac * psize
        y = py0 + frac * psize
        lbl = f"{tv:,}"
        # Top ticks
        ticks_svg.append(f'<line x1="{x:.1f}" y1="{py0 - 4}" x2="{x:.1f}" y2="{py0}" stroke="{MUTED_COL}" stroke-width="1"/>')
        ticks_svg.append(f'<text x="{x:.1f}" y="{py0 - 8}" text-anchor="middle" font-size="{tick_fs}" font-family="ui-monospace,Menlo,monospace" fill="{MUTED_COL}">{lbl}</text>')
        # Left ticks
        ticks_svg.append(f'<line x1="{px0 - 4}" y1="{y:.1f}" x2="{px0}" y2="{y:.1f}" stroke="{MUTED_COL}" stroke-width="1"/>')
        ticks_svg.append(f'<text x="{px0 - 7}" y="{y + 3.2:.1f}" text-anchor="end" font-size="{tick_fs}" font-family="ui-monospace,Menlo,monospace" fill="{MUTED_COL}">{lbl}</text>')
        # Subtle interior gridlines for interior ticks
        if tv not in (1, n):
            ticks_svg.append(f'<line x1="{x:.1f}" y1="{py0}" x2="{x:.1f}" y2="{py0 + psize}" stroke="{BORDER_COL}" stroke-width="0.7" stroke-dasharray="2,3"/>')
            ticks_svg.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px0 + psize}" y2="{y:.1f}" stroke="{BORDER_COL}" stroke-width="0.7" stroke-dasharray="2,3"/>')

    if n <= 200:
        # Exact vector rendering for small op-amp MNA matrix!
        cell = psize / n
        rsize = max(1.6, cell * 0.92)
        rects: List[str] = []
        n_branch = max(1, dev_cnt.get("v", 0))
        for r, c, v in zip(rows, cols, vals):
            x = px0 + (c - 1) * cell
            y = py0 + (r - 1) * cell
            if r == c:
                fill = "#991b1b"
            elif abs(abs(v) - 1.0) < 1e-12 and (r > n - n_branch or c > n - n_branch):
                fill = COL_BLUE
            else:
                fill = "#ff7f0e"
            rects.append(f'<rect x="{x:.2f}" y="{y:.2f}" width="{rsize:.2f}" height="{rsize:.2f}" fill="{fill}"/>')
        matrix_body = "\n    ".join(rects)
        legend_svg = (
            f'<rect x="{px0}" y="{py0 + psize + 16}" width="10" height="10" rx="2" fill="#991b1b"/>'
            f'<text x="{px0 + 15}" y="{py0 + psize + 25}" font-size="10.5" fill="{MUTED_COL}">Diagonal</text>'
            f'<rect x="{px0 + 82}" y="{py0 + psize + 16}" width="10" height="10" rx="2" fill="#ff7f0e"/>'
            f'<text x="{px0 + 97}" y="{py0 + psize + 25}" font-size="10.5" fill="{MUTED_COL}">Off-diag (G + sC)</text>'
            f'<rect x="{px0 + 206}" y="{py0 + psize + 16}" width="10" height="10" rx="2" fill="{COL_BLUE}"/>'
            f'<text x="{px0 + 221}" y="{py0 + psize + 25}" font-size="10.5" fill="{MUTED_COL}">V-src branch (±1)</text>'
        )
    else:
        # Crisp binned lossless PNG spy plot embedded in SVG
        G = 280
        grid = np.zeros((G, G), dtype=np.int32)
        ri = np.clip(((rows - 1) * G) // n, 0, G - 1)
        ci = np.clip(((cols - 1) * G) // n, 0, G - 1)
        np.add.at(grid, (ri, ci), 1)
        max_bin = int(grid.max()) if grid.size else 1

        rgb = np.full((G, G, 3), (0xFF, 0xFF, 0xFF), dtype=np.uint8)
        nz_y, nz_x = np.nonzero(grid)
        log_denom = np.log1p(max_bin) if max_bin > 1 else 1.0
        for y, x in zip(nz_y, nz_x):
            t = float(np.log1p(grid[y, x]) / log_denom) if max_bin > 1 else 0.35
            rgb[y, x] = density_to_rgb(t)

        b64 = base64.b64encode(encode_png_rgb(rgb)).decode("ascii")
        matrix_body = (
            f'<image x="{px0}" y="{py0}" width="{psize}" height="{psize}" '
            f'image-rendering="pixelated" preserveAspectRatio="none" '
            f'href="data:image/png;base64,{b64}"/>'
        )
        legend_svg = (
            f'<defs><linearGradient id="mnaGrad" x1="0%" y1="0%" x2="100%" y2="0%">'
            f'<stop offset="0%" stop-color="#ff7f0e"/>'
            f'<stop offset="50%" stop-color="#c2410c"/>'
            f'<stop offset="100%" stop-color="#7f1d1d"/>'
            f'</linearGradient></defs>'
            f'<text x="{px0}" y="{py0 + psize + 24}" font-size="10.5" fill="{MUTED_COL}">Bin NNZ density (log):</text>'
            f'<text x="{px0 + 132}" y="{py0 + psize + 24}" font-size="10" font-family="ui-monospace,Menlo,monospace" fill="{MUTED_COL}">1</text>'
            f'<rect x="{px0 + 144}" y="{py0 + psize + 15}" width="108" height="10" rx="3" fill="url(#mnaGrad)" stroke="{BORDER_COL}"/>'
            f'<text x="{px0 + 258}" y="{py0 + psize + 24}" font-size="10" font-family="ui-monospace,Menlo,monospace" fill="{MUTED_COL}">{max_bin:,}/px</text>'
        )

    fill_str = f" · {sparse_fill:,} {fill_label}" if sparse_fill is not None else ""
    dens_str = f"{density_pct:.4f}%" if (0.0 < density_pct < 0.01) else f"{density_pct:.2f}%"
    sub1 = f"{n:,} × {n:,} MNA · {nnz:,} orig NNZ ({dens_str}){fill_str}"
    sub2 = f"{total_devs:,} devs ({fmt_dev_breakdown(dev_cnt)})"
    if subtitle_extra:
        sub2 = f"{subtitle_extra}: {sub2}"
    footer_fs = "8.8" if len(sub2) > 72 else "9.5"
    title_fs = "13" if len(title) > 46 else "14"

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="{html.escape(title)} MNA matrix sparsity">
  <rect width="{W}" height="{H}" rx="10" fill="{BG_CANVAS}"/>
  <text x="20" y="27" font-size="{title_fs}" font-weight="700" font-family="Inter,system-ui,-apple-system,sans-serif" fill="{TEXT_COL}">{html.escape(title)}</text>
  <text x="20" y="45" font-size="10.5" font-family="ui-monospace,Menlo,monospace" fill="{MUTED_COL}">{html.escape(sub1)}</text>

  <!-- Matrix plot area -->
  <rect x="{px0}" y="{py0}" width="{psize}" height="{psize}" fill="{BG_PLOT}" stroke="{BORDER_COL}" stroke-width="1.2"/>
  {matrix_body}
  <g>
    {"".join(ticks_svg)}
  </g>
  <rect x="{px0}" y="{py0}" width="{psize}" height="{psize}" fill="none" stroke="{BORDER_COL}" stroke-width="1.2"/>

  <!-- Axis captions -->
  <text x="{px0 + psize / 2:.1f}" y="{py0 - 24}" text-anchor="middle" font-size="10.5" font-weight="600" font-family="Inter,system-ui,sans-serif" fill="{MUTED_COL}">Column index j (MNA variables)</text>
  <text x="{yaxis_x}" y="{py0 + psize / 2:.1f}" text-anchor="middle" font-size="10.5" font-weight="600" font-family="Inter,system-ui,sans-serif" fill="{MUTED_COL}" transform="rotate(-90 {yaxis_x} {py0 + psize / 2:.1f})">Row index i (KCL + branch KVL)</text>

  <!-- Legend & device footer -->
  {legend_svg}
  <text x="{W / 2:.1f}" y="{H - 16}" text-anchor="middle" font-size="{footer_fs}" font-family="ui-monospace,Menlo,monospace" fill="{TEXT_COL}">{html.escape(sub2)}</text>
</svg>
'''
    out_path.write_text(svg)
    print(f"Wrote {out_path.name} ({out_path.stat().st_size / 1024:.1f} KiB) | {sub1} | {sub2}")


def main() -> None:
    import sys
    args = [a.lower() for a in sys.argv[1:]]
    use_static = "--static" in args or not NGSPICE_BIN.exists()
    filt = [a for a in args if not a.startswith("--")]
    only = filt[0] if filt else ""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("sar12_probe_2cyc", "sar12_mna.svg", "MNA Matrix — sar12 (12b Redundant SAR ADC)", 12459, "Sp fill", False),
        ("ti12_full_300ns", "ti12_full_300ns_mna.svg", "MNA Matrix — ti12_full_300ns (3-ch TI SAR + PLL)", 30954, "Sp fill", False),
        ("pll_ring_150m_4us", "pll_ring_150m_4us_mna.svg", "MNA Matrix — pll_ring_150m_4us (150 MHz Ring PLL)", 2498, "Sp fill", False),
        ("sdm16_120cyc", "sdm16_120cyc_mna.svg", "MNA Matrix — sdm16_120cyc (16b SC-CIFB SDM)", 30530, "Sp fill", False),
        ("riscv_picorv32_120ns", "riscv_picorv32_120ns_mna.svg", "MNA Matrix — riscv_picorv32_120ns (GF180 PicoRV32)", 2174667, "KLU fill", False),
        ("soc_tinycoral_ecg_1p18m_probe_50ns", "soc_tinycoral_ecg_1p18m_mna.svg", "MNA Matrix — tinycoral_ecg_soc_1p18m (1.18M-MOS SoC)", None, "KLU fill", True),
        ("soc_tinycoral_io_sram_ecg_300ns", "soc_tinycoral_io_sram_ecg_300ns_mna.svg", "MNA Matrix — soc_tinycoral_io_sram_ecg (735K-MOS Slice)", None, "KLU fill", True),
    ]
    for deck, fname, title, fill_cnt, flbl, force_static in specs:
        if only and only not in deck.lower() and only not in fname.lower():
            continue
        if force_static or use_static:
            n, r, c, v, cnt = extract_static_mna_and_devices(deck)
        else:
            n, r, c, v, cnt = extract_deck_mna_and_devices(deck)
        write_mna_svg(OUT_DIR / fname, title, "", n, r, c, v, cnt, sparse_fill=fill_cnt, fill_label=flbl)

    if (not only or "opa1k" in only) and not use_static:
        hdr, n_med, r_med, c_med, v_med, cnt_med, stats = extract_opa_mna_and_stats()
        print("opa1k_pvt16 stats:", stats, "median header:", hdr, "median cnt:", dict(cnt_med))
        write_mna_svg(
            OUT_DIR / "opa1k_pvt16_mna.svg",
            "MNA Matrix — opa1k_pvt16 (Median Op-Amp: p_0221)",
            "Median op-amp",
            n_med,
            r_med,
            c_med,
            v_med,
            cnt_med,
            sparse_fill=None,
        )


if __name__ == "__main__":
    main()
