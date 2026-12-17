#!/usr/bin/env python3
"""
Build docs/data/lineage.json from the AL-255/ngspice-sf-mirror git repository
and cross-link verified benchmark numbers from docs/data/leaderboard*.json
and docs/data/tinycoral_scaling.json.

Usage:
  python3 scripts/build_lineage.py --repo /path/to/ngspice-sf-mirror
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_URL = "https://github.com/AL-255/ngspice-sf-mirror"
ROOT_SHA = "a80f6e3e9"

# Branches in priority order for primary lane assignment (base branches first)
BRANCHES = [
    {
        "id": "master",
        "ref": "a80f6e3e9",
        "label": "master (ngspice-47)",
        "short_label": "master",
        "lane": 0,
        "color": "#64748b",
        "arch": "Reference",
        "fork_from": None,
        "summary": "Unmodified upstream ngspice-47 baseline (strict IEEE-754 golden reference for all accuracy checks).",
    },
    {
        "id": "feat/spectre-compat",
        "ref": "origin/feat/spectre-compat",
        "label": "feat/spectre-compat",
        "short_label": "spectre-compat",
        "lane": 1,
        "color": "#7c3aed",
        "arch": "Frontend / PDK",
        "fork_from": "master",
        "summary": "Native Cadence Spectre (.scs) model-file syntax, advanced-node PDK compatibility, and Verilog-A OSDI support.",
    },
    {
        "id": "opt/zen4-transient",
        "ref": "origin/opt/zen4-transient",
        "label": "opt/zen4-transient",
        "short_label": "zen4-transient",
        "lane": 2,
        "color": "#d9423a",
        "arch": "x86-64 AVX-512 / OpenMP",
        "fork_from": "master",
        "summary": "Main x86-64 optimization spine: Stages 2–12 (1T AVX-512 BSIM4, KLU/Sparse, PDK precompiler, multirate) + Multi-Core Waves 1–3B & >64c scaling.",
    },
    {
        "id": "opt/apple-silicon-transient",
        "ref": "origin/opt/apple-silicon-transient",
        "label": "opt/apple-silicon-transient",
        "short_label": "apple-silicon",
        "lane": 3,
        "color": "#0f766e",
        "arch": "ARM64 NEON / SME2",
        "fork_from": "opt/zen4-transient",
        "summary": "Apple Silicon M1–M6 optimization track: Stages A–I.2 (W=4 NEON BSIM4, flat CSC Sparse, QoS affinity) + SME2 FMOPA trailing Schur-complement LU.",
    },
    {
        "id": "opt/apple-silicon-gpu",
        "ref": "origin/opt/apple-silicon-gpu",
        "label": "opt/apple-silicon-gpu",
        "short_label": "apple-gpu",
        "lane": 4,
        "color": "#0284c7",
        "arch": "Apple Metal 4 GPU",
        "fork_from": "opt/apple-silicon-transient",
        "summary": "Apple Silicon Metal 4 Neural-Accelerator Ozaki-II exact FP64 GPU offload for KLU dense-tail Schur complement.",
    },
    {
        "id": "opt/cuda",
        "ref": "origin/opt/cuda",
        "label": "opt/cuda",
        "short_label": "cuda",
        "lane": 5,
        "color": "#16a34a",
        "arch": "NVIDIA CUDA GPU",
        "fork_from": "opt/zen4-transient",
        "summary": "Experimental NVIDIA CUDA GPU dense-tail Schur-complement KLU refactor accelerator (FP32+IR / Ozaki FP64 + SM count sweeps).",
    },
    {
        "id": "opt/experiment-1T",
        "ref": "origin/opt/experiment-1T",
        "label": "opt/experiment-1T",
        "short_label": "experiment-1T",
        "lane": 6,
        "color": "#d97706",
        "arch": "Zen 5 Aggressive 1T",
        "fork_from": "opt/zen4-transient",
        "summary": "Long-horizon single-thread research track: runtime x86-64 JIT sparse LU, PVT-VM, 2D Hermite LUT, FP32x16 BSIM4, XSPICE mixed-signal partitioner & full adversarial numerical audit.",
    },
    {
        "id": "opt/experiment-MT",
        "ref": "origin/opt/experiment-MT",
        "label": "opt/experiment-MT",
        "short_label": "experiment-MT",
        "lane": 7,
        "color": "#e11d48",
        "arch": "Zen 5 High-Core MT",
        "fork_from": "opt/experiment-1T",
        "summary": "Multi-core scalability engine on top of experiment-1T: zero-TLS atomic+rail stamping, parallel CSR SpMV, Fork-Parallel PVT Foreach Engine, and opt-in Fork-Parareal.",
    },
    {
        "id": "opt/domain-decomposite",
        "ref": "origin/opt/domain-decomposite",
        "label": "opt/domain-decomposite",
        "short_label": "domain-decomp",
        "lane": 8,
        "color": "#4f46e5",
        "arch": "NUMA / Distributed Schur DD",
        "fork_from": "opt/experiment-MT",
        "summary": "Coarse-grained N-Way Schur-Complement Domain Decomposition (BBD MNA rearrangement, AVX-512 dense LU, Left-Preconditioned GMRES, sparse-drop Schur, NUMA first-touch, 2-level Tree-DD, Hub-CCC V8/V9 Fused Persistent-Team GMRES).",
    },
    {
        "id": "opt/AHJ11488B",
        "ref": "origin/opt/AHJ11488B",
        "label": "opt/AHJ11488B",
        "short_label": "AHJ11488B",
        "lane": 9,
        "color": "#0e7490",
        "arch": "ARMv9.2-A N1X 6×128b / SVE",
        "fork_from": "opt/domain-decomposite",
        "summary": "Linux ARMv9.2-A / NVIDIA N1X (10× Cortex-X925 + 10× Cortex-A725) track: 9-stage fissioned 6×128-bit BSIM4Soa24 + inline SVE FEXPA, native AArch64 Tier-A KLU JIT, zero-ins 12-acc SpTRSV, big.LITTLE affinity healing, and O(1) LUT hash fix (103.9× 1c Probe, 8.62s #1 1c Hero).",
    },
    {
        "id": "opt/universal",
        "ref": "origin/opt/universal",
        "label": "opt/universal",
        "short_label": "universal",
        "lane": 10,
        "color": "#a21caf",
        "arch": "Universal 3-Layer (x86 / ARM64 / SME2 / CUDA)",
        "fork_from": "opt/AHJ11488B",
        "summary": "Unified 3-layer orthogonal branch collapsing all opt/* tracks (x86-64 AVX-512, ARM64 N1X/Grace, Apple Silicon NEON/SME2, NVIDIA Blackwell UMA CUDA) with live hwloc/sysfs/sysctl topology discovery, hybrid per-CPU dispatch, 24 NGSPICE_OPT_* flags, and 8 user-facing task profiles.",
    },
    {
        "id": "opt/latency",
        "ref": "origin/opt/latency",
        "label": "opt/latency",
        "short_label": "latency",
        "lane": 11,
        "color": "#0d9488",
        "arch": "FastSPICE Latency Engine",
        "fork_from": "opt/universal",
        "summary": "Full FastSPICE structural & dynamic latency engine: CCC topological multirate partitioning, subcircuit template sharing, multi-threaded COMPFAST active-submatrix solve, and KLU-DD latent subdomain skip.",
    },
    {
        "id": "opt/latency-periodic",
        "ref": "origin/opt/latency-periodic",
        "label": "opt/latency-periodic",
        "short_label": "latency-periodic",
        "lane": 12,
        "color": "#0891b2",
        "arch": "Periodic & Envelope FastSPICE",
        "fork_from": "opt/latency",
        "summary": "Periodic-latency waveform caching, phase-quantized KLU LU factor reuse, zero-O(N) super-VLSI submatrix replay, and US 8,326,591 B1 synchronized envelope cycle-jumping engine.",
    },
]

def sanitize_text(s: str) -> str:
    s = re.sub(r"\bzen5-\d+\b", "Zen 5 server", s, flags=re.I)
    return s

# Curated rich annotations for milestone commits (and key side commits).
# Keys are 9-char short SHAs.
CURATED: dict[str, dict] = {
    "a80f6e3e9": {
        "milestone": True,
        "stage": "Baseline",
        "title": "Stock ngspice-47 Upstream Baseline",
        "annotation": "Unmodified upstream ngspice-47 release. Serves as the strict IEEE-754 golden accuracy reference (all waveforms verified against stock 1-core outputs) and 1.0x performance baseline across all suites.",
        "categories": ["baseline"],
    },
    # feat/spectre-compat
    "34273d8f4": {
        "milestone": True,
        "stage": "Spectre 1",
        "title": "Native Spectre (.scs) Model-File & Verilog-A OSDI Mode",
        "annotation": "Adds native Spectre (.scs) syntax parsing, parameter/model-block translation, and Verilog-A OSDI compatibility so commercial PDK decks run directly in ngspice.",
        "categories": ["spectre", "frontend"],
    },
    "a8236e9d5": {
        "milestone": True,
        "stage": "Spectre 2",
        "title": "Advanced-Node Spectre PDK & CMC OSDI Support",
        "annotation": "Expands Spectre compatibility for advanced-node PDK constructs, expressions, binning, and CMC compact models via OSDI.",
        "categories": ["spectre", "frontend"],
    },
    "ccba00fbf": {
        "milestone": True,
        "stage": "Spectre 3",
        "title": "Diode Breakdown NaN, Spectre Signed Power & HiSIM_HV OSDI Fixes",
        "annotation": "Fixes zero-area diode breakdown NaN edge cases, Spectre signed exponentiation semantics, and OSDI model-default / HiSIM_HV handling.",
        "categories": ["spectre", "audit"],
    },
    # opt/zen4-transient: Single-core stages 2-12
    "fdd0b3244": {
        "milestone": True,
        "stage": "Stage 2",
        "title": "Algorithmic & Dead-Work Eliminations (BSIM4, CKTterr, Clear)",
        "annotation": "Removes redundant per-iteration work across BSIM4v5/v6 device evaluation, truncation error (CKTterr), convergence testing (NIconvTest), Sparse/KLU matrix clearing, and CAP/RES stamping.",
        "categories": ["bsim4", "klu", "sparse"],
    },
    "d426e7c58": {
        "milestone": True,
        "stage": "Stage 3A",
        "title": "Unified KLU TLS Load, Direct 1t BSIM4 Stamp & Pre-Baked RES/CAP",
        "annotation": "Introduces thread-local KLU stamping buffers, direct 1-thread BSIM4 matrix stamping, pre-baked resistor/capacitor flat arrays, and inverse-pivot KLU refactor scaling.",
        "categories": ["bsim4", "klu", "openmp"],
    },
    "31e0bc6cb": {
        "milestone": True,
        "stage": "Stage 3B",
        "title": "8-Wide AVX-512 SoA BSIM4v5 & BSIM4v6 Vectorized Kernel",
        "annotation": "Transforms BSIM4v5/v6 MOSFET instances into Structure-of-Arrays (SoA) blocks and evaluates 8 transistors simultaneously in AVX-512 FP64 using GLIBC libmvec (_ZGVeN8v_exp/_ZGVeN8v_log).",
        "categories": ["bsim4", "simd"],
    },
    "d00bb7708": {
        "milestone": True,
        "stage": "Stage 4",
        "title": "KLU Refactor/Solve 4x Unroll & Sparse spFactor Zero-Skip",
        "annotation": "Adds __restrict__ aliasing hints and 4x loop unrolling to KLU numeric refactor/solve inner loops, plus zero-skipping in Sparse 1.3 spFactor.",
        "categories": ["klu", "sparse"],
    },
    "a1acb9080": {
        "milestone": True,
        "stage": "Stage 5",
        "title": "Explicit PDK Precompiler (.uselib / .nglib) & O(1) Model Bin Index",
        "annotation": "Introduces --precompile / .uselib binary PDK library caching (eliminating repeated ASCII PDK parsing across runs) and an O(1) INPgetModBin model-binning lookup index.",
        "categories": ["frontend"],
    },
    "e7d4af7d8": {
        "milestone": True,
        "stage": "Stage 6",
        "title": "Inline AVX-512 exp/log, Model-Sorted Blocks & Zero-AoS Writes",
        "annotation": "Replaces libmvec calls with inline Zen 4 AVX-512 exp/log, detects trap-tunneling flags per model, sorts BSIM4 blocks by model, and vectorizes voltage limiting & convergence tests with zero AoS scatter.",
        "categories": ["bsim4", "simd"],
    },
    "8bffde13a": {
        "milestone": True,
        "stage": "Stage 7",
        "title": "2-Level Stationary BSIM4 Cache, Taylor Charge Sync & AVX-512 Trunc",
        "annotation": "Adds a two-level stationary MOSFET block cache with first-order Taylor charge synchronization, AVX-512 BSIM4trunc / fast CAPtrunc, and KLU refactor scatter-map 4x unrolling.",
        "categories": ["bsim4", "klu", "simd"],
    },
    "78a7359f0": {
        "milestone": True,
        "stage": "Stage 8",
        "title": "Modular Compile-Time Flags (--enable-opt-general / --enable-opt-zen4)",
        "annotation": "Separates architecture-agnostic SPICE optimizations (NGSPICE_OPT_GENERAL) from Zen 4/5 AVX-512 intrinsics (NGSPICE_OPT_ZEN4) in configure.ac and opt_config.h.",
        "categories": ["frontend"],
    },
    "83031b5f4": {
        "milestone": True,
        "stage": "Stage 9",
        "title": "Scattered-Task Frontend Cache, Affine ASRC & AVX-512 DCOP",
        "annotation": "Accelerates high-count PVT sweeps with a scattered-task library cache, algebraic PTsimplify + affine ASRC fast path, and AVX-512 BSIM4 DC operating-point evaluation.",
        "categories": ["frontend", "bsim4", "simd"],
    },
    "5c7993650": {
        "milestone": True,
        "stage": "Stage 10",
        "title": "Shamanskii/Chord KLU Newton, Partial Refactor & Active-Lane Compaction",
        "annotation": "Reuses stale LU factors via Shamanskii/Chord Newton iterations, performs partial KLU refactors with division-free solves, and dynamically compacts active AVX-512 MOSFET lanes.",
        "categories": ["klu", "bsim4", "simd"],
    },
    "9795d5b03": {
        "milestone": True,
        "stage": "Stage 11",
        "title": "Flat Contiguous CSC Sparse, Pre-Baked CAP & Fast nghash/numparam",
        "annotation": "Back-ports Apple Silicon's flat contiguous CSC Sparse refactor/solve fast path (2.3x–4.2x faster Sparse), adds KLU identity-mapped CAP stamping, and accelerates frontend nghash/numparam.",
        "categories": ["sparse", "klu", "frontend"],
    },
    "c9300bfb9": {
        "milestone": True,
        "stage": "Stage 12",
        "title": "Multirate & Latency-Partitioned Transient Integration (DEFCAP+LATENT)",
        "annotation": "Introduces latency-aware transient partitioning (DEFCAP, active TRUNC, MR_LATENT, COMPFAST) for mixed-signal and >=10k-eqn VLSI scaling, plus opt-in time-axis predictor & Gear-3.",
        "categories": ["multirate", "bsim4"],
    },
    "787bf6739": {
        "milestone": True,
        "stage": "Merge Spectre",
        "title": "Merge feat/spectre-compat into opt/zen4-transient",
        "annotation": "Unifies Stages 2–12 Zen 4/5 optimizations with native Spectre (.scs) and OSDI Verilog-A model support. Reaches 10.85x 1-core Probe geomean and 13.0x Hero speedup vs stock Sparse.",
        "categories": ["spectre", "frontend"],
    },
    # opt/zen4-transient: Multi-Core Waves 1, 2, 3, 3B, >64c
    "a321799c1": {
        "milestone": True,
        "stage": "MC Wave 1 · KLU",
        "title": "Three-Tier Bit-Exact Multi-Core KLU_refactor & Sorted LU Columns",
        "annotation": "Parallelizes KLU numeric refactorization across cores using a 3-tier elimination-tree scheduler with sorted LU columns for deterministic bit-exact IEEE-754 results.",
        "categories": ["klu", "openmp"],
    },
    "6d8ce0d24": {
        "milestone": True,
        "stage": "MC Wave 1 · OMP",
        "title": "Conflict-Free CSR Gather, L3-CCD Team Clamping & Monotonic Timer",
        "annotation": "Eliminates atomic contention in multi-core BSIM4 stamping via conflict-free CSR gather, branchless 3-term merge, and L3-CCD-aware OpenMP thread clamping.",
        "categories": ["openmp", "bsim4"],
    },
    "0feac9a25": {
        "milestone": True,
        "stage": "MC Wave 1 · FE",
        "title": "Fast Subcircuit Expansion & Large-Circuit UIC Startup Stabilization",
        "annotation": "Accelerates SPICE frontend subcircuit expansion and stabilizes UIC transient startup for hundred-thousand-transistor post-APR decks.",
        "categories": ["frontend", "multirate"],
    },
    "ca8271f90": {
        "milestone": True,
        "stage": "MC Wave 1",
        "title": "Multi-Core Wave 1 Integrated (Parallel KLU + Conflict-Free BSIM4)",
        "annotation": "Completes Multi-Core Wave 1 integration: parallel KLU refactor, conflict-free OpenMP BSIM4 CSR gather, and UIC consistency fixes across 1t/MT runs.",
        "categories": ["openmp", "klu", "bsim4"],
    },
    "684831892": {
        "milestone": False,
        "stage": "MC Wave 2 · KLU",
        "title": "Parallel KLU SpTRSV Wavefront, Off-CSR & L2-Banded ChordSolve",
        "annotation": "Implements CCD-aware pipelined wavefront parallel SpTRSV, bit-exact L2-banded ChordSolve, parallel analyze/factor/COO, and 8x unrolled refactor scatter.",
        "categories": ["klu", "openmp"],
    },
    "60fbccc49": {
        "milestone": True,
        "stage": "MC Wave 2 · KLU",
        "title": "Wave 2 KLU: Parallel SpTRSV, Analyze/Factor & L2-Banded ChordSolve",
        "annotation": "Merges lock-free CCD-aware wavefront parallel SpTRSV, parallel BTF block solve with Off-CSR subtraction, parallel KLU analyze/factor, and bit-exact L2-banded ChordSolve.",
        "categories": ["klu", "openmp"],
    },
    "6530022ae": {
        "milestone": True,
        "stage": "MC Wave 2 · Tran",
        "title": "Wave 2 Tran: Parallel NIconvTest, BSIM4 convTest/trunc & NIpred",
        "annotation": "Parallelizes the remaining serial transient control-loop kernels (NIconvTest, BSIM4 convTest, truncation error estimation, and state vector predictor) across OpenMP threads.",
        "categories": ["openmp", "multirate"],
    },
    "ff870da01": {
        "milestone": True,
        "stage": "MC Wave 2 · FE",
        "title": "Wave 2 Frontend: Parallel Leaf Subckt Expansion & O(1) BSIM4 Parser",
        "annotation": "Adds OpenMP parallel leaf subcircuit expansion with thread-local translate tables, power-of-2 symbol tables, zero-allocation token slicing, and fast BSIM4 parameter dispatch.",
        "categories": ["frontend", "openmp"],
    },
    "765aacb74": {
        "milestone": True,
        "stage": "MC Wave 2",
        "title": "Multi-Core Wave 2 Complete (Full Parallel Loop + Affinity Fix)",
        "annotation": "Stabilizes Wave 2 across 1–64 cores by fixing libgomp OMP_PROC_BIND affinity collisions across resized thread teams and clamping convTest/trunc thread counts by circuit size.",
        "categories": ["openmp", "bsim4"],
    },
    "ea07c2447": {
        "milestone": True,
        "stage": "MC Wave 3 · KLU",
        "title": "Wave 3: Bit-Exact Incremental KLU_refactor & 64-Band ChordSolve",
        "annotation": "Skips unchanged elimination-tree subtrees during KLU_refactor via bit-exact incremental dirty tracking, adds 64-band parallel ChordSolve, and tunes giant-block SpTRSV.",
        "categories": ["klu", "openmp"],
    },
    "759fafb64": {
        "milestone": True,
        "stage": "MC Wave 3",
        "title": "Wave 3 Complete: Incremental KLU + Super-VLSI Chord + Checkpointing",
        "annotation": "Combines bit-exact incremental KLU_refactor with MODEUIC startup stabilization, super-VLSI chord LU reuse, and exact binary transient checkpointing for long full-chip SoC runs.",
        "categories": ["klu", "multirate", "openmp"],
    },
    "77d0a0ae4": {
        "milestone": True,
        "stage": "MC Wave 3B · KLU",
        "title": "Wave 3B: Sparse Separator Schur Delta-Update + 1-Step Banded IR",
        "annotation": "Applies sparse separator Schur delta-updates to avoid full trailing-matrix refactorization and pairs it with 1-step L2-banded iterative refinement for exact Newton steps.",
        "categories": ["klu", "openmp"],
    },
    "d2d76d1cc": {
        "milestone": True,
        "stage": "MC Wave 3B",
        "title": "Wave 3B Complete: CTS Clock-Edge Chord Reuse & 2-Tier Constant-dt",
        "annotation": "Merges CTS clock-edge non-convergence chord reuse and 2-tier constant-dt plateau stepping (N>=100k) with Wave 3B Schur delta-update. Cuts Hero 32t time to 21.2s.",
        "categories": ["klu", "multirate", "openmp"],
    },
    "7a6b463b1": {
        "milestone": True,
        "stage": "96c+ Uncapped",
        "title": "Lift >64-Core Thread Cap in KLU_refactor & 64-Band IR/Chord Solve",
        "annotation": "Removes the 64-thread cap in KLU_refactor (for >=4B FLOP matrices) and 64-band iterative refinement / chord solve, enabling full 96–192 core utilization on dual-socket Zen 5.",
        "categories": ["klu", "openmp"],
    },
    # opt/apple-silicon-transient
    "4b88f4748": {
        "milestone": True,
        "stage": "Apple Stage A",
        "title": "Apple Silicon NEON BSIM4v5/v6, Zero-Div KLU Solve & Pre-Baked CAP",
        "annotation": "Forks Apple Silicon optimization track from Stage 8: ARM64 NEON FP64 BSIM4v5/v6 foundation, division-free KLU solve, pre-baked CAP stamping, and NEON NIconvTest.",
        "categories": ["bsim4", "simd", "klu"],
    },
    "f6f8c7725": {
        "milestone": True,
        "stage": "Apple Stage B",
        "title": "Apple BSIM4 Redesign: W=4 Shared Kernel, L1D pParam & Delta-Stamp",
        "annotation": "Redesigns NEON BSIM4 around Apple Silicon's wide out-of-order core & huge L1D: W=4 3-phase shared kernel, L1D-resident pParam table, W=1 compaction, and incremental KLU delta-stamping.",
        "categories": ["bsim4", "simd", "klu"],
    },
    "eca5fb44c": {
        "milestone": True,
        "stage": "Apple Stage C",
        "title": "Flat Contiguous CSC Fast Path for Sparse 1.3 (2.3x–4.2x Faster)",
        "annotation": "Eliminates pointer-chasing linked lists in Sparse 1.3 spFactor/spSolve via a flat contiguous CSC numeric buffer, accelerating Sparse solves by 2.3x–4.2x (later ported back to x86 Stage 11).",
        "categories": ["sparse"],
    },
    "2d06a40dc": {
        "milestone": True,
        "stage": "Apple Stage D",
        "title": "Fast nghash & Zero-Copy Subcircuit Parameter Transfer",
        "annotation": "Accelerates frontend netlist hashing and eliminates redundant string copies during hierarchical subcircuit parameter expansion.",
        "categories": ["frontend"],
    },
    "0d2e1106b": {
        "milestone": True,
        "stage": "Apple Stage E",
        "title": "Zero-s1/s2 L1 Charge Sync & Unsigned KLU GET_POINTER",
        "annotation": "Removes shadow L1D cache thrashing in BSIM4 stationary charge synchronization and uses unsigned index arithmetic in KLU GET_POINTER.",
        "categories": ["bsim4", "klu"],
    },
    "a51cf7ae5": {
        "milestone": True,
        "stage": "Merge Stg 9–10",
        "title": "Merge Zen 4 Stages 9–10 into Apple Silicon Track",
        "annotation": "Brings scattered-task frontend cache, affine ASRC, Shamanskii/Chord KLU Newton, and partial KLU refactor into opt/apple-silicon-transient.",
        "categories": ["klu", "frontend"],
    },
    "0bd03c7a1": {
        "milestone": True,
        "stage": "Apple Stage F",
        "title": "Apple Stage F: NEON BSIM4 DCOP, 4-Way Ground-Skip & cntvct_el0",
        "annotation": "Adds NEON-vectorized BSIM4 DCOP evaluation, 4-way ground-skipping matrix stamping, and ARM64 cycle-accurate cntvct_el0 timing.",
        "categories": ["bsim4", "simd"],
    },
    "170df01bf": {
        "milestone": True,
        "stage": "Merge Stg 11–12",
        "title": "Merge Zen 4 Stages 11–12 (Multirate & Latency Partitioning)",
        "annotation": "Syncs multirate & latency-partitioned transient integration (Stage 12) into the Apple Silicon branch.",
        "categories": ["multirate"],
    },
    "18f241351": {
        "milestone": True,
        "stage": "Apple Stage G",
        "title": "Apple Stage G: Per-Instance MR_LATENT, COMPFAST & Gear-3",
        "annotation": "Ports per-instance multirate latency skipping, COMPFAST filtering, active MR_TRUNC, time-axis prediction, and Gear-3 to NEON BSIM4 (reaches 13.46x Probe / 14.53x Hero on Apple M6).",
        "categories": ["multirate", "bsim4", "simd"],
    },
    "2cdc02f45": {
        "milestone": True,
        "stage": "Apple Stage G+",
        "title": "L1-Resident Sparse DCOP Stamp Order + Golden-Exact NEON MODETRANOP",
        "annotation": "Preserves exact golden latch initialization on Sparse MODETRANOP while keeping NEON acceleration on L1-resident small circuits (12/12 PGO Apple M6 pass).",
        "categories": ["bsim4", "sparse", "audit"],
    },
    "eeb2f7170": {
        "milestone": True,
        "stage": "Merge MC W1–2",
        "title": "Merge Zen 4 Multi-Core Waves 1–2 + Spectre into Apple Silicon",
        "annotation": "Brings parallel KLU refactor/SpTRSV, conflict-free OpenMP BSIM4 load, parallel frontend, and Spectre compatibility onto ARM64 macOS.",
        "categories": ["openmp", "klu", "spectre"],
    },
    "14872c0eb": {
        "milestone": True,
        "stage": "Apple Stage H",
        "title": "Apple Stage H: Multi-Core BSIM4/KLU Scaling + Large-Core QoS Affinity",
        "annotation": "Tunes OpenMP thread scheduling for Apple Silicon heterogeneous P/E clusters with macOS QoS large-core affinity for latency-sensitive KLU solves.",
        "categories": ["openmp", "klu"],
    },
    "8973601e8": {
        "milestone": True,
        "stage": "Apple Stage I",
        "title": "Apple Stage I: Direct-to-Gather NEON BSIM4 & Dynamic Gather",
        "annotation": "Fuses NEON BSIM4 evaluation directly into conflict-free gather arrays (bypass=1) with dynamic gather sizing and large-core KLU solve clamping.",
        "categories": ["openmp", "bsim4", "simd"],
    },
    "15b5f5063": {
        "milestone": True,
        "stage": "Apple Stage I.2",
        "title": "Apple Stage I.2: Tiered QoS + NEON klu_csr_dot8",
        "annotation": "Adds tiered P/E-core QoS dispatch and an 8-wide NEON CSR dot-product kernel (klu_csr_dot8) for fast multi-core SpTRSV.",
        "categories": ["openmp", "klu", "simd"],
    },
    "d41a34570": {
        "milestone": True,
        "stage": "Merge MC W3/3B",
        "title": "Merge Zen 4 Wave 3 & 3B Incremental KLU + Chord into Apple Silicon",
        "annotation": "Brings bit-exact incremental KLU_refactor, Schur delta-update, super-VLSI chord reuse, and binary checkpointing onto Apple Silicon.",
        "categories": ["klu", "openmp"],
    },
    "8e9d5e620": {
        "milestone": True,
        "stage": "Apple SME2 v1",
        "title": "Apple SME2 FMOPA Blocked Trailing Schur-Complement LU (FP64)",
        "annotation": "Harnesses Apple Silicon Scalable Matrix Extension 2 (SME2 FMOPA outer-product tiles) to accelerate dense/semi-dense trailing Schur-complement FP64 LU refactorization inside KLU.",
        "categories": ["gpu_matrix", "klu", "simd"],
    },
    "63150c5a4": {
        "milestone": True,
        "stage": "Apple SME2 v2",
        "title": "Apple SME2 v2: Packed-A FMOPA, Incremental D_prev & Separator Delta-A",
        "annotation": "Upgrades SME2 KLU with packed-A micro-kernels, incremental D_prev updates, NEON panel factorization, and separator delta-A reuse.",
        "categories": ["gpu_matrix", "klu", "simd"],
    },
    "798c6cc7b": {
        "milestone": True,
        "stage": "Apple ISA Flags",
        "title": "Compile-Time Flags for Apple Silicon SME2 / M5 / M6 ISA Extensions",
        "annotation": "Adds clean build-system compile-time flags for Apple Silicon SME2 and M5/M6 ISA targets so a single branch builds cleanly across M1 through M6.",
        "categories": ["gpu_matrix", "frontend"],
    },
    # opt/apple-silicon-gpu
    "e1c5a5e0d": {
        "milestone": True,
        "stage": "Metal 4 Ozaki-II",
        "title": "Apple Metal 4 Neural-Accelerator Ozaki-II Exact FP64 GPU Offload",
        "annotation": "Offloads KLU dense trailing Schur-complement GEMM to Apple Metal 4 GPU neural-accelerator int8 matrix units using the Ozaki-II Chinese Remainder Theorem slicing scheme for exact FP64 accuracy.",
        "categories": ["gpu_matrix", "klu"],
    },
    "edba1b3ad": {
        "milestone": True,
        "stage": "Metal Core Cap",
        "title": "Hardware-Enforced Metal GPU Core Cap (NGSPICE_METAL_MAX_GPU_CORES)",
        "annotation": "Adds explicit persistent-threadgroup GPU core capping for controlled Apple GPU scaling sweeps.",
        "categories": ["gpu_matrix", "klu"],
    },
    "82e4c7779": {
        "milestone": True,
        "stage": "Metal Barrier",
        "title": "Persistent matmul2d Tile Synchronization Fix in Metal Ozaki Kernel",
        "annotation": "Adds threadgroup_barrier between persistent matmul2d tiles in mm_i8_NT_cap to guarantee tile-reuse correctness.",
        "categories": ["gpu_matrix", "audit"],
    },
    # opt/cuda
    "297ff95a7": {
        "milestone": True,
        "stage": "CUDA Schur KLU",
        "title": "CUDA GPU Dense-Tail Schur-Complement KLU Accelerator (FP32+IR / Ozaki)",
        "annotation": "Offloads KLU dense trailing Schur-complement updates to NVIDIA CUDA GPUs using cuBLAS FP32+IR and Ozaki FP64 slicing with separator delta-A updates.",
        "categories": ["gpu_matrix", "klu"],
    },
    "83bfba2d8": {
        "milestone": True,
        "stage": "CUDA SM Sweep",
        "title": "CUDA SM Count Target Control (cublasSetSmCountTarget)",
        "annotation": "Adds NGSPICE_CUDA_SM_COUNT support via cublasSetSmCountTarget to benchmark GPU SM scaling on large SoC matrices.",
        "categories": ["gpu_matrix", "klu"],
    },
    # opt/experiment-1T
    "71e8d4ddd": {
        "milestone": True,
        "stage": "Exp Track 7",
        "title": "Zero-Rejection CMOS Predictor, O(K) CKTterr & exp_fast Mode",
        "annotation": "Launches the aggressive 1T research branch from opt/zen4-transient: introduces the opt-in .option exp_fast mode, zero-rejection CMOS timestep predictor/controller, and O(K) truncation error accelerator.",
        "categories": ["multirate"],
    },
    "5104fa4cb": {
        "milestone": True,
        "stage": "Exp Track 5",
        "title": "Zero-Spill Split AVX-512 BSIM4, 1-ULP vpermi2pd Math & 4-Tier Compaction",
        "annotation": "Splits BSIM4 DC and CV evaluation into register-tight zero-spill Zen 5 AVX-512 kernels, replaces exp/log with <=1-ULP vpermi2pd table math, fuses NIintegrate, and adds 4-tier compaction + rail-reduced scatter.",
        "categories": ["bsim4", "simd"],
    },
    "cfb9ba2e8": {
        "milestone": True,
        "stage": "Exp Track 2",
        "title": "Runtime x86-64 JIT Sparse LU + SpTRSV Matrix Compiler",
        "annotation": "Compiles the circuit's fixed sparse elimination graph directly into branchless x86-64 AVX2/FMA3 machine code at runtime for KLU numeric refactor and row-dot SpTRSV, paired with 1T incremental dirty-column refactor.",
        "categories": ["jit", "klu"],
    },
    "60a7aa5b6": {
        "milestone": True,
        "stage": "Exp Track 4",
        "title": "2nd-Order Quiescent Bypass & Zero-Gather 2D Hermite Digital LUT",
        "annotation": "Adds second-order quiescent latency bypass for idle MOSFETs and a zero-gather 2D cubic Hermite lookup table for fast digital MOSFET evaluation under exp_fast.",
        "categories": ["bsim4", "multirate"],
    },
    "e65d2d35f": {
        "milestone": True,
        "stage": "Exp Track 7 W2",
        "title": "BDF2 Dispersion-Compensated Oscillator Stepping & Sub-100ps Plateaus",
        "annotation": "Compensates BDF2 numerical phase dispersion so free-running ring oscillators (pll_ring) can take larger timesteps without frequency drift, plus fast VLSI plateau stepping.",
        "categories": ["multirate"],
    },
    "970d84000": {
        "milestone": True,
        "stage": "Exp Track 5 W2",
        "title": "16-Wide FP32x16 AVX-512 BSIM4 Kernel Fused with 2D Hermite LUT",
        "annotation": "Evaluates 16 MOSFETs per AVX-512 instruction in FP32 for digital blocks in exp_fast, fused seamlessly with the Track 4 2D Hermite LUT.",
        "categories": ["bsim4", "simd"],
    },
    "df62ef283": {
        "milestone": True,
        "stage": "Exp Track 1 W1",
        "title": "PVT-VM Wave 1: Compiled Circuit Stash, Warm DCOP & AVX-512 Batch8 AC",
        "annotation": "Re-architects scattered PVT sweeps (opa1k_pvt16 143.3s -> 15.6s): caches compiled circuit structs across corners, warm-starts DCOP, vectorizes 8 AC frequencies in AVX-512, and compiles .control loops.",
        "categories": ["frontend", "simd"],
    },
    "c2a0bf75f": {
        "milestone": True,
        "stage": "Analog Guard",
        "title": "Gate FP32x16 BSIM4 to >=8k-MOSFET VLSI Blocks (Exact FP64 Analog)",
        "annotation": "Restricts the 16-wide FP32 BSIM4 kernel to large digital VLSI blocks while preserving full IEEE-754 FP64 accuracy on precision analog VCO, ADC, and op-amp blocks.",
        "categories": ["bsim4", "audit"],
    },
    "a444860c5": {
        "milestone": True,
        "stage": "JIT Tiering",
        "title": "JIT 32 MiB Cap, Passive-RC 128-Unit DAG Skip & L1i Flat-LU Tier",
        "annotation": "Prevents instruction-cache thrashing on large circuits by capping JIT code at 32 MiB, skipping passive-RC units in 128-unit blocks, and switching >2.6 MiB kernels to an L1i-friendly flat-LU/CSR interpreter.",
        "categories": ["jit", "klu"],
    },
    "e27edac62": {
        "milestone": True,
        "stage": "Exp Track 6",
        "title": "Pre-Execution MNA Compiler, Fast R/C/MOS Setup & KLU COO Engine",
        "annotation": "Introduces a pre-execution MNA graph compiler that streamlines R/C/MOS device binding and KLU symbolic/COO construction before transient execution begins.",
        "categories": ["frontend", "klu", "jit"],
    },
    "1be88f6e9": {
        "milestone": True,
        "stage": "Chord MNR",
        "title": "Delta-Form Modified-Newton (Chord) Solver & RHS-Only BSIM4 Load",
        "annotation": "Skips Jacobian assembly and LU refactor during Chord Newton iterations by evaluating RHS-only BSIM4v5/v6 + 2D Hermite currents and solving incremental delta vectors.",
        "categories": ["klu", "bsim4"],
    },
    "343dc2347": {
        "milestone": True,
        "stage": "PVT-VM W2 + VCO",
        "title": "PVT-VM Wave 2 (Batch16 AC, LTI-BDF2) + S-Curve VCO/SAR Predictor",
        "annotation": "Combines Batch16 coarse-fine AC and analytical LTI-BDF2 step transient (opa1k_pvt16 16.9s -> 7.23s) with a Saturation-to-Triode S-curve predictor and rail-diode NR clamping.",
        "categories": ["frontend", "multirate", "bsim4"],
    },
    "dd3f21db3": {
        "milestone": True,
        "stage": "FP32 KLU + IR",
        "title": "Equilibrated FP32 AVX-512 Contiguous-CSC LU + FP64 Delta-Residual IR",
        "annotation": "Halves memory bandwidth in KLU refactor via row/col equilibrated FP32 AVX-512 contiguous-CSC factorization, restoring full FP64 accuracy via FP64 delta-residual iterative refinement.",
        "categories": ["klu", "simd"],
    },
    "95b22acec": {
        "milestone": True,
        "stage": "SDM-SC W1",
        "title": "Topological SC-Safe Star-Tree RC & Leaf-Gate Coalescing (sdm16 2.9x)",
        "annotation": "Contracts passive star-tree parasitic RC networks and coalesces parallel MOSFET fingers while protecting analog switched-capacitor nodes, cutting sdm16 from 15.69s to 5.42s.",
        "categories": ["frontend", "multirate"],
    },
    "dd5c087c4": {
        "milestone": True,
        "stage": "Track 9+10 W2",
        "title": "Step0 Ax/RHS Delta Bypass, Digital Latent Freeze & Exact-BDF2 VCO",
        "annotation": "Fuses intra-step Step0 Ax/RHS delta stamp bypass, AVX-512 digital latent block freezing, exact ASRC eval caching, and sub-100ps TI-ADC exact-BDF2 VCO stepping.",
        "categories": ["multirate", "bsim4", "klu"],
    },
    "bd2998c37": {
        "milestone": True,
        "stage": "JIT AVX-512",
        "title": "512-Unit AVX-512 Elim-Tree DAG & 11-Reg Belady Optimal SpTRSV Cache",
        "annotation": "Upgrades the runtime KLU JIT compiler with 512-unit AVX-512 elimination-tree dirty bitmaps, an 11-register Belady optimal SpTRSV register allocator, and window-local vptest zero-skipping.",
        "categories": ["jit", "klu", "simd"],
    },
    "a5a86a114": {
        "milestone": True,
        "stage": "PVT-VM W3",
        "title": "Auto-Precompiled .nglib Cache, Dead-Param Pruner & Compiled .control",
        "annotation": "Automates binary PDK .nglib caching, prunes dead parameters/flat models, adds O(1) modparm hashing, and compiles .control let/alter loops directly to CKTdoJob calls.",
        "categories": ["frontend", "jit"],
    },
    "26855cd15": {
        "milestone": True,
        "stage": "SDM-SC W2",
        "title": "Analog-Protected Switch-Inv RC Contraction & Leaf-Gate Union",
        "annotation": "Safely contracts 1,314 switch-inverter parasitic RC equations on sdm16 while guarding analog charge-sharing nodes, paired with SC Step0Delta fast path.",
        "categories": ["frontend", "multirate"],
    },
    "19775443b": {
        "milestone": True,
        "stage": "VCO-SAR W3",
        "title": "Vt-Scaled Active-Submatrix Multirate & Phase-Compensated VCO Stepping",
        "annotation": "Partitions active vs. quiescent submatrices (M=16) with Vt-scaled thresholds and phase-compensated sub-100ps VCO stepping (5-probe geomean hits 5.37x over opt/zen4-transient).",
        "categories": ["multirate", "klu"],
    },
    "3e1a601f5": {
        "milestone": True,
        "stage": "PVT W4 + Mixed W3",
        "title": "Zero-Syscall NIiter, Pre-Indexed .nglib & Per-Lane Chord phys_mask",
        "annotation": "Eliminates per-sweep syscalls in NIiter/CKTdoJob, adds O(1) .nglib splicing and stride-12 AC, fused with per-lane Chord phys_mask and stationary Chord replay.",
        "categories": ["frontend", "bsim4", "klu"],
    },
    "892114245": {
        "milestone": True,
        "stage": "PVT W5 + FP32 W3",
        "title": "Masked AVX-512 KLU Scan/Chord, Thick-Oxide Re-Anchor & Sub-6s PLL",
        "annotation": "Fuses AVX-512 masked KLU scan/scaling, thick-oxide charge re-anchoring, post-ramp breakpoint seeding (pll_ring 5.87s), and exact-cap cold DCOP/gmin.",
        "categories": ["klu", "simd", "multirate"],
    },
    "3c8111647": {
        "milestone": True,
        "stage": "VCO-SAR W4",
        "title": "Sub-500ps mrLatent Charge Re-Anchoring & Asymmetric-Jct PEX 2D LUT",
        "annotation": "Re-anchors latent MOSFET charges every <500ps to eliminate drift, adds asymmetric-junction post-PEX 2D LUT support, and reaches 6.31x geomean over opt/zen4-transient.",
        "categories": ["multirate", "bsim4"],
    },
    "c978ae057": {
        "milestone": True,
        "stage": "OPA-Ultra W1–W2",
        "title": "LTI Trap + DCOP-LU Reuse, Knee-Guided 8-Lane AC & OMP Short-Circuit",
        "annotation": "Reuses DCOP LU factors across LTI Trap steps, guides 8-lane AVX-512 AC sweeps by Bode knee points, and short-circuits OpenMP runtime queries on tiny op-amp circuits (opa1k_pvt16 -> 2.92s, 47.8x).",
        "categories": ["frontend", "klu", "simd"],
    },
    "870b0c71d": {
        "milestone": True,
        "stage": "Partition W3",
        "title": "Liberty-Calibrated XSPICE Mixed-Signal Digital Partitioner (riscv 377x)",
        "annotation": "Automatically detects standard-cell digital sub-blocks and partitions them into Liberty-delay-calibrated event-driven XSPICE gates with O(1) event tables while keeping analog nodes in full SPICE (pll_ring 1.87s, riscv 0.67s).",
        "categories": ["multirate", "frontend"],
    },
    "0900ef45f": {
        "milestone": True,
        "stage": "Partition W4",
        "title": "Flattened-Cell & Self-Timed SAR Mixed-Signal Digital Partitioning",
        "annotation": "Extends the mixed-signal event-driven digital partitioner to recognize flattened standard cells and self-timed SAR logic loops without breaking analog comparator/DAC accuracy.",
        "categories": ["multirate", "frontend"],
    },
    "606d27dc3": {
        "milestone": True,
        "stage": "Audit 1 · KLU",
        "title": "Adversarial Numerical Audit Fixes: KLU, ASRC & CKTload (KLU-C1..M5)",
        "annotation": "Resolves critical and high-severity numerical/stability findings across KLU incremental refactor, FP32 IR, ASRC caching, and CKTload stamping after adversarial review.",
        "categories": ["audit", "klu"],
    },
    "bd11d8692": {
        "milestone": True,
        "stage": "Audit 2 · BSIM4",
        "title": "Adversarial Numerical Audit Fixes: BSIM4 AVX-512 & LUT (DEV-C1..M5)",
        "annotation": "Hardens AVX-512 BSIM4 kernels, 2D Hermite LUT bounds, latent charge re-anchoring, and bypass tolerances against subtle analog drift.",
        "categories": ["audit", "bsim4"],
    },
    "1c996d4fa": {
        "milestone": True,
        "stage": "Audit 3 · Tran/NI",
        "title": "Adversarial Numerical Audit Fixes: Integrator & NIiter (ANA-C1..M2)",
        "annotation": "Fixes A-stability edge cases, timestep rejection recovery, and Newton convergence safeguards in transient integration and NIiter.",
        "categories": ["audit", "multirate"],
    },
    "4a98ec931": {
        "milestone": True,
        "stage": "Audit 4 · FE/XSPICE",
        "title": "Adversarial Numerical Audit Fixes: Frontend, Parser & XSPICE (FE-C1..H6)",
        "annotation": "Hardens compiled-circuit caching, RC contraction guards, subckt pruning, and XSPICE mixed-signal boundary bridges.",
        "categories": ["audit", "frontend"],
    },
    "ba4560943": {
        "milestone": True,
        "stage": "Audit Complete",
        "title": "Unify EVT Dispersion Calibration (104.3x 1c Probe, 20/20 Regressions)",
        "annotation": "Unifies event-driven oscillator dispersion calibration with pure-BDF2 after audit fusion. Verified #1 Single-Core leaderboard entry: 104.3x Probe geomean & 62.5x Hero speedup vs Stock Sparse 1c.",
        "categories": ["audit", "multirate"],
    },
    "3166b7ab6": {
        "milestone": True,
        "stage": "1T Tip / MT Prep",
        "title": "Fix OpenMP LUT2D Race, Unify evalAvxRangeList & Parallel CKTloadRhsOnly",
        "annotation": "Final tip of opt/experiment-1T: eliminates OpenMP data races in 2D Hermite LUT access and parallelizes RHS-only device loading in preparation for opt/experiment-MT.",
        "categories": ["openmp", "bsim4", "audit"],
    },
    # opt/experiment-MT
    "08e20640c": {
        "milestone": True,
        "stage": "Exp-MT Core",
        "title": "Zero-TLS Atomic+Rail Stamping, Parallel CSR SpMV & 1-CCD Zero-RHS SpTRSV",
        "annotation": "Re-engineers opt/experiment-1T optimizations for high core counts: removes TLS buffer bloat via direct atomic+rail stamping, unlocks AVX-512 under CKTbypass, adds parallel CSR SpMV, parallel latent freezing, 1-CCD zero-RHS SpTRSV, and quasi-Newton incremental refactor.",
        "categories": ["openmp", "klu", "bsim4"],
    },
    "a218e0a26": {
        "milestone": True,
        "stage": "Exp-MT Tip",
        "title": "Fork-Parallel PVT Foreach Engine (17.4x MT) + Opt-In Fork-Parareal",
        "annotation": "Parallelizes independent PVT sweep tasks across OS worker processes via copy-on-write fork() (17.4x MT scaling on opa1k_pvt16), adds opt-in Fork-Parareal parallel-in-time execution, and delivers 17.2s Hero @ 32t.",
        "categories": ["openmp", "frontend", "multirate"],
    },
    # opt/domain-decomposite
    "94032d065": {
        "milestone": True,
        "stage": "DD v1",
        "title": "Coarse-Grained N-Way Schur-Complement Domain Decomposition (BBD + FGMRES)",
        "annotation": "Introduces MNA matrix rearrangement into Bordered Block Diagonal (BBD) form with N independent sub-domains, AVX-512 8-wide batched local solves, matrix-free FGMRES(64) on the separator Schur complement, and Hutchinson diagonal probing — targeting high-latency CCD/socket/USB4-RDMA topologies.",
        "categories": ["dd", "klu", "simd", "openmp"],
    },
    "183bc85ff": {
        "milestone": True,
        "stage": "DD v6",
        "title": "DD v6: Left-Precond GMRES, Sparse-Drop Schur, NUMA First-Touch & 2-Level Tree-DD",
        "annotation": "Major Domain Decomposition upgrade: row-equilibrated AVX-512 dense LU, sparse-drop Schur preconditioner (9x faster separator factor), Left-Preconditioned voltage-norm GMRES with exact KLU fallback, NUMA first-touch per-domain allocation, and opt-in 2-level Hierarchical Tree-DD (30.1x smaller root separator, 481x less cross-socket/USB4 traffic, 7.74x local-factor scaling to 128c).",
        "categories": ["dd", "klu", "simd", "openmp"],
    },
    "6fa722d5f": {
        "milestone": True,
        "stage": "DD v8",
        "title": "DD v8: Hub-CCC Power-Rail Torn Partitioning (Beats KLU-std), Tree-KLU, Colored Schur & RAS-2L",
        "annotation": "Introduces four decomposition architectures in klu_dd_methods.h: Hub-CCC power-rail/clock-hub torn CCC LPT partitioning (shrinks 64-way TinyCoral separator 29.2x to m=4,595, beats global parallel KLU-std end-to-end on both 1.10M and 1.35M SoCs with 17.1x faster factor @ 96c), Tree-KLU nested parallel KLU, Distance-2 Graph-Colored Schur, and 2-Level Overlapping RAS.",
        "categories": ["dd", "klu", "simd", "openmp"],
    },
    "a5b3245c1": {
        "milestone": True,
        "stage": "DD v9",
        "title": "DD v9: Fused Persistent-Team GMRES + 1e-12 Voltage-Norm Tol (#1 TinyCoral SoC)",
        "annotation": "Fuses Phase 1, all Left-Preconditioned GMRES(64) Arnoldi iterations, and Phase 3 into one persistent OpenMP team (eliminating ~10 team fork/joins per solve) and tightens inner GMRES tol to 1e-12 to match exact Newton iteration counts. Sets new #1 TinyCoral records: 31.86s @ 32c / 32.28s @ 64c / 40.34s @ 128c on 1.10M SoC (2.11x faster solve than KLU-std) and 83.41s @ 64c / 90.95s @ 128c on 1.35M SoC (29x faster factor).",
        "categories": ["dd", "klu", "openmp"],
    },
    # opt/AHJ11488B (Linux ARMv9.2-A / NVIDIA N1X)
    "b0efef06e": {
        "milestone": True,
        "stage": "ARM64 Phase 1",
        "title": "Portable ARM64 NEON Back-Port onto opt/domain-decomposite",
        "annotation": "Back-ports portable ARM64 NEON BSIM4v5/v6, direct-to-gather OpenMP, NEON klu_csr_dot8, lu_finite inlined KLU solve, NEON NIconvTest, and cntvct_el0 timing from opt/apple-silicon-transient onto opt/domain-decomposite for Linux AArch64.",
        "categories": ["bsim4", "simd", "klu"],
    },
    "a9272c4bc": {
        "milestone": True,
        "stage": "N1X Phase 2",
        "title": "ARM64/N1X BSIM4 NEON (B4A_W=2), AArch64 Tier-A KLU JIT & Big.LITTLE MT",
        "annotation": "Shrinks GCC 15 ARM64 BSIM4 code size 2.56x (74.2 -> 29.0 KiB, fits 64 KiB L1I), ports Chord/Step0/Zero-TLS/LUT/FP32, adds native AArch64 Tier-A KLU JIT (klu_jit_arm64_emit.h), NEON AC/NI, and sysfs big.LITTLE + 16 MiB-L3 affinity healing.",
        "categories": ["bsim4", "jit", "simd", "openmp"],
    },
    "ed96b7f50": {
        "milestone": True,
        "stage": "ARM64 exp_fast",
        "title": "Complete ARM64 BSIM4 exp_fast Parity (Rail Flags, PEX 2D LUT, Digital mrLatent)",
        "annotation": "Closes all remaining ARM64 exp_fast gaps vs Zen 5: g_exp_rail_flags, post-PEX Bicubic Hermite 2D LUT with S->D mirroring, exp_fast_mode=2 (160 uV rail / 35 uV active), and digital latentSync (beats EPYC 9B45 on 5/7 decks pre-PGO).",
        "categories": ["bsim4", "multirate", "simd"],
    },
    "c33a54704": {
        "milestone": True,
        "stage": "N1X 6×128b + SVE",
        "title": "N1X Cortex-X925 6×128-Bit Fissioned SoA-12 + Inline SVE FEXPA (BSIM4, KLU, NI)",
        "annotation": "Saturates Cortex-X925's 6 unified 128-bit FP pipes: 9-stage fissioned BSIM4Soa24 + inline SVE FEXPA (1.62 cyc/lane, 747 -> 48/32 spills), 0-spill 12-wide LUT, fused LDP+FMLS+STP Tier-A JIT, and 0-ins 12-acc SpTRSV (3.05x). Hits 103.9x 1c Probe & 8.62s #1 1c Hero on N1X.",
        "categories": ["bsim4", "simd", "jit", "klu"],
    },
    "35ce4b14f": {
        "milestone": False,
        "stage": "N1X PGO Log",
        "title": "Record Final N1X LTO+2-Stage PGO 6×128-Bit Results (40/40 1c + SLS #1)",
        "annotation": "Appends Section 9 to SIMD_6x128_N1X_FINDINGS.md documenting 40/40 LTO+PGO single-core runs on X925 (2.31s exp_fast, 8.38s std) vs 2-pipe A725, empirically motivating hybrid per-CPU dispatch.",
        "categories": ["simd", "bsim4"],
    },
    "029ebbaed": {
        "milestone": False,
        "stage": "Unify Survey",
        "title": "OPT_BRANCH_UNIFICATION_SURVEY.md Across All 9 Custom Branches",
        "annotation": "Catalogs 28 orthogonal features, 18 build-orthogonality hazards, and exact 4-leaf ancestry across all custom opt/* branches relative to stock ngspice-47.",
        "categories": ["frontend"],
    },
    "4ef72d730": {
        "milestone": False,
        "stage": "3-Layer Design",
        "title": "Refactor Unification Survey into 3-Layer ISA / hwloc-Topology / Feature Architecture",
        "annotation": "Separates silicon ISA (Layer 1 ARCH_*/ACCEL_*), cluster/NUMA topology (Layer 2 PLAT_* + hwloc), and 24 platform-agnostic NGSPICE_OPT_* feature switches (Layer 3).",
        "categories": ["frontend", "openmp"],
    },
    "5154fb506": {
        "milestone": True,
        "stage": "O(1) LUT Hash",
        "title": "Gate LUT Hash Classification on exp_fast & Bound Linear Probing to O(1) (-80s SLS #2)",
        "annotation": "Eliminates a +79s thread-invariant serial stall on 1.18M-MOSFET SoCs by skipping LUT geometry hashing in std mode and bounding exp_fast probing to 50% load / 64 steps (hcap <= 262144) on both ARM64 and AVX-512.",
        "categories": ["bsim4", "audit"],
    },
    "df775200e": {
        "milestone": True,
        "stage": "N1X Tip",
        "title": "Complete N1X MT (2t..20t) & SLS #1–#3 Verification (79.1s 1.35M-Eqn SoC @ 20t)",
        "annotation": "Final tip of opt/AHJ11488B: records 49/49 golden-verified MT runs (21.48s Hero @ 20t) and complete SLS #1–#3 LTO+PGO scaling (47.52s SLS #1, 79.12s SLS #2 @ 20t).",
        "categories": ["simd", "openmp"],
    },
    # opt/universal (Unified 3-Layer Branch)
    "986515fbb": {
        "milestone": True,
        "stage": "Universal U1",
        "title": "Wave U1: 3-Layer Orthogonal configure.ac / opt_config.h & Packaging Hygiene",
        "annotation": "Launches opt/universal with Layer 1 (--with-arch, --enable-accel-*), Layer 2 (--with-platform, --with-hwloc), all 24 Layer 3 --enable-opt-* toggles, ISO C99-safe capability predicates, and legacy configure aliases.",
        "categories": ["frontend"],
    },
    "4bc5d562d": {
        "milestone": True,
        "stage": "Universal Core",
        "title": "Unify All opt/* Tracks: 3-Layer Dispatch, Live Topology, Hybrid X925/A725, Apple SME2 & 8 Profiles",
        "annotation": "Collapses zen4, apple-silicon, experiment-1T/MT, domain-decomposite, and AHJ11488B onto opt/universal: strict NGSPICE_OPT_SIMD=0 scalar invariant, live hwloc/sysfs/sysctl topology, per-CPU X925/A725 dispatch, KLUDenseTailOps + Apple SME2, 8 --opt-profile presets, and 17/17 build-matrix PASS.",
        "categories": ["frontend", "openmp", "simd", "gpu_matrix"],
    },
    "1c4b07a16": {
        "milestone": True,
        "stage": "CUDA Blackwell",
        "title": "Fold CUDA Dense-Tail onto KLUDenseTailOps + Blackwell UMA Gap-Tolerant Separator Engine",
        "annotation": "Integrates CUDA cleanly behind KLUDenseTailOps with gap-tolerant separator suffix (S <= 6144), zero-copy Unified Memory, Blackwell TF32 Tensor Cores, and incremental trailing LU (4.6x–6.95x KLU refactor speedup, 58.2s SLS #2 @ 10c+GPU, 564.9s 50ns SLS #3 @ 20c+GPU).",
        "categories": ["gpu_matrix", "klu", "simd"],
    },
    "c03131e61": {
        "milestone": True,
        "stage": "Universal Tip",
        "title": "Raise KLU_CUDA_MIN_TAIL Default 128 -> 512 (NGSPICE_CUDA_MIN_TAIL) & CUDA Guide Docs",
        "annotation": "Prevents offloading tiny separators (e.g. io_sram_ecg S=169/197 where CPU refactor is <1 ms/iter) to avoid CUDA overhead and TF32 step perturbations while keeping large SoC tails (S=6144) 100% GPU-accelerated.",
        "categories": ["gpu_matrix", "klu", "audit"],
    },
    # opt/latency
    "be7437154": {
        "milestone": True,
        "stage": "FastSPICE Latency",
        "title": "Full FastSPICE Latency Engine (CCC Multirate, Template Sharing, MT-COMPFAST, KLU-DD Skip)",
        "annotation": "Implements structural & dynamic FastSPICE latency exploitation: Channel-Connected Component (CCC) topological partitioning, isomorphic subcircuit template sharing, multi-threaded COMPFAST active-submatrix evaluation/solve, and KLU-DD latent subdomain solve skipping.",
        "categories": ["multirate", "klu", "dd", "openmp"],
    },
    # opt/latency-periodic
    "c57e48012": {
        "milestone": True,
        "stage": "Periodic + Envelope",
        "title": "Periodic-Latency Waveform Cache, Phase-LU Reuse, Zero-O(N) SLS Replay & Envelope Engine",
        "annotation": "Combines Pillar A periodic-node waveform caching (73.2% TI-ADC replay, 69.0% phase-quantized [PER_LU] factor hit rate -> 1.20x 1c / 1.10x 5c TI-ADC), zero-O(N) super-VLSI COMPFAST micro-stepping (1.30x–1.55x on 7-cycle 300ns 1.10M-eqn TinyCoral SoC; 0.5ps clock parity on 1.35M-eqn SLS #3), and Pillar B US 8,326,591 B1 synchronized envelope cycle-jumping (11 VCO cycles skipped on Ring PLL, vc_err=0.60mV).",
        "categories": ["multirate", "klu", "bsim4"],
    },
}

CATEGORY_META = {
    "baseline": {"label": "Baseline", "color": "#64748b"},
    "bsim4": {"label": "BSIM4 Device", "color": "#ea580c"},
    "simd": {"label": "AVX-512 / NEON / SVE", "color": "#d97706"},
    "klu": {"label": "KLU Solver", "color": "#dc2626"},
    "sparse": {"label": "Sparse 1.3", "color": "#b45309"},
    "frontend": {"label": "Frontend / PDK / PVT", "color": "#0284c7"},
    "multirate": {"label": "Multirate / Integrator", "color": "#9333ea"},
    "openmp": {"label": "OpenMP / MT", "color": "#e11d48"},
    "jit": {"label": "JIT / Compiler", "color": "#ca8a04"},
    "gpu_matrix": {"label": "GPU / SME2 / CUDA", "color": "#0f766e"},
    "dd": {"label": "Domain Decomp", "color": "#4f46e5"},
    "spectre": {"label": "Spectre / OSDI", "color": "#7c3aed"},
    "audit": {"label": "Audit / Correctness", "color": "#16a34a"},
}


def infer_categories(subject: str, files: list[str]) -> list[str]:
    low = subject.lower()
    cats: list[str] = []

    def add(c: str) -> None:
        if c not in cats:
            cats.append(c)

    if any(k in low for k in ["dd(", "feat(dd)", "domain decompos", "schur-complement domain"]):
        add("dd")
    if any(k in low for k in ["sme2", "metal", "cuda", "gpu", "ozaki"]):
        add("gpu_matrix")
    if any(k in low for k in ["jit", "bytecode", "compiler", "belady"]):
        add("jit")
    if any(k in low for k in ["spectre", "osdi", "hisim"]):
        add("spectre")
    if any(k in low for k in ["bsim4", "hermite", "lut", "fp32x16", "mosfet"]):
        add("bsim4")
    if any(k in low for k in ["avx-512", "avx512", "avx2", "neon", "simd", "sve", "fexpa", "6x128", "soa12", "vpermi2pd", "fma3"]):
        add("simd")
    if any(k in low for k in ["klu", "sptrsv", "chord", "schur", "refactor", "btf"]):
        add("klu")
    if "sparse" in low and "sparse-drop" not in low and "sparse lu" not in low and "sparse separator" not in low and "sparse step0" not in low:
        add("sparse")
    if any(k in low for k in ["omp", "openmp", "multi-core", "parallel", "fork-parallel", "qos", "spin-wait", "affinity", "thread", "mt:"]):
        add("openmp")
    if any(k in low for k in ["multirate", "latent", "bdf2", "gear", "vco", "trunc", "predictor", "partition", "xspice", "checkpoint", "plateau", "oscillator", "dctran", "uic"]):
        add("multirate")
    if any(k in low for k in ["frontend", "subckt", "parser", "nglib", "uselib", "precompil", "pvt-vm", "opa-ultra", "nghash", "numparam", "options", "rc contraction", "coalesc", "pruner", "setup-rc"]):
        add("frontend")
    if any(k in low for k in ["fix(", "fix ", "audit", "restore exact", "preserve", "race", "silence", "guard"]):
        add("audit")

    if not cats:
        joined = " ".join(files).lower()
        if "klu" in joined:
            add("klu")
        elif "bsim4" in joined:
            add("bsim4")
        elif "frontend" in joined or "parser" in joined:
            add("frontend")
        elif "analysis" in joined:
            add("multirate")
        else:
            add("frontend")
    return cats[:4]


def extract_body_highlights(body: str, max_items: int = 5) -> list[str]:
    if not body:
        return []
    body = sanitize_text(body)
    lines = [ln.strip() for ln in body.splitlines()]
    bullets: list[str] = []
    paras: list[str] = []
    for ln in lines:
        if not ln:
            continue
        if ln.lower().startswith(("co-authored-by:", "signed-off-by:", "tested:", "verified:")):
            continue
        if re.match(r"^[-*•]\s+", ln) or re.match(r"^\d+[.)]\s+", ln):
            cleaned = re.sub(r"^([-*•]|\d+[.)])\s+", "", ln).strip()
            if len(cleaned) >= 12:
                bullets.append(cleaned)
        elif len(ln) >= 24 and not ln.endswith(":"):
            paras.append(ln)
    items = bullets if bullets else paras
    out = []
    for it in items[:max_items]:
        if len(it) > 220:
            it = it[:217].rstrip() + "..."
        out.append(it)
    return out


def collect_benchmarks(bench_data_dir: Path) -> dict[str, list[dict]]:
    """Map 9-char commit SHA -> list of concise benchmark badges."""
    badges: dict[str, list[dict]] = {}

    def add_badge(sha9: str, badge: dict) -> None:
        badges.setdefault(sha9, []).append(badge)

    # 1. Single-Core leaderboard
    lb1_path = bench_data_dir / "leaderboard.json"
    if lb1_path.exists():
        lb1 = json.loads(lb1_path.read_text())
        by_c: dict[str, list[dict]] = {}
        for e in lb1.get("entries", []):
            c = (e.get("short_commit") or "").strip()[:9]
            if c and c != "N/A":
                by_c.setdefault(c, []).append(e)
        for c, rows in by_c.items():
            best_probe = max(rows, key=lambda r: r.get("probe_geomean_speedup") or 0)
            best_hero = max(rows, key=lambda r: r.get("hero_speedup") or 0)
            p_sp = best_probe.get("probe_geomean_speedup")
            h_sp = best_hero.get("hero_speedup")
            cpu = best_probe.get("host", {}).get("cpu_model", "")
            cpu_short = (
                "Zen 5" if "9B45" in cpu else
                "N1X" if "N1X" in cpu else
                "M6" if "Apple M6" in cpu else
                "M1" if "Apple M1" in cpu else
                "9955HX" if "9955HX" in cpu else
                "7940HX" if "7940HX" in cpu else
                cpu[:18]
            )
            if p_sp and c != ROOT_SHA:
                add_badge(c, {
                    "kind": "1c",
                    "label": f"1c Probe {p_sp:.1f}× ({cpu_short})",
                    "href": "index.html",
                    "title": f"Single-Core Probe Geomean {p_sp:.2f}× vs Stock Sparse 1c on {cpu}",
                })
            if h_sp and c != ROOT_SHA and (not p_sp or abs(h_sp - p_sp) > 1.0):
                add_badge(c, {
                    "kind": "1c",
                    "label": f"1c Hero {h_sp:.1f}×",
                    "href": "index.html",
                    "title": f"Single-Core 16-Cycle SAR ADC Hero {h_sp:.2f}× vs Stock Sparse 1c",
                })

    # 2. Multi-Thread leaderboard
    lbmt_path = bench_data_dir / "leaderboard_mt.json"
    if lbmt_path.exists():
        lbmt = json.loads(lbmt_path.read_text())
        by_c = {}
        for e in lbmt.get("entries", []):
            c = (e.get("short_commit") or "").strip()[:9]
            if c and c != "N/A":
                by_c.setdefault(c, []).append(e)
        for c, rows in by_c.items():
            mt_rows = [r for r in rows if (r.get("num_threads") or 0) > 1 and r.get("hero_wall_s")]
            if not mt_rows:
                continue
            best = min(mt_rows, key=lambda r: r["hero_wall_s"])
            add_badge(c, {
                "kind": "mt",
                "label": f"MT Hero {best['hero_wall_s']:.1f}s @ {best['num_threads']}t",
                "href": "multithread.html",
                "title": f"Multi-Thread 16-Cycle SAR ADC Hero: {best['hero_wall_s']:.2f}s at {best['num_threads']} threads",
            })

    # 3. Super-Large-Scale TinyCoral SoC scaling
    sls_path = bench_data_dir / "tinycoral_scaling.json"
    if sls_path.exists():
        sls = json.loads(sls_path.read_text())
        # Collect best wall time per commit across key SLS workloads (io_sram_ecg preferred, then 1p18m_probe, then 50ns)
        wk_priority = [
            ("soc_tinycoral_io_sram_ecg", "SLS 1.1M-eqn"),
            ("soc_tinycoral_ecg_1p18m_probe", "SLS 1.35M-eqn"),
            ("soc_tinycoral_ecg_1p18m_probe_50ns", "SLS 50ns SoC"),
        ]
        seen_sls_c: set[str] = set()
        wks_by_id = {w.get("id"): w for w in sls.get("workloads", [])}
        for wk_id, tag_lbl in wk_priority:
            wk = wks_by_id.get(wk_id)
            if not wk:
                continue
            for b in wk.get("builds", []):
                c = (b.get("commit") or "").strip()[:9]
                if not c or len(c) != 9 or not re.fullmatch(r"[0-9a-f]{9}", c):
                    continue
                bid_str = (b.get("id") or "").lower()
                # Skip tiny-separator io_sram_ecg for CUDA build (S=169 < 512 cutoff fixed in c03131e61)
                if "cuda" in bid_str and wk_id == "soc_tinycoral_io_sram_ecg":
                    continue
                if c in seen_sls_c:
                    continue
                pts = b.get("points") or b.get("runs") or []
                best = min((p for p in pts if p.get("wall_s")), key=lambda p: p["wall_s"], default=None)
                if not best:
                    continue
                wall = float(best["wall_s"])
                cores = int(best.get("threads") or best.get("cores") or 0)
                unit = "c+GPU" if "cuda" in bid_str else ("GPU" if "gpu" in bid_str else "c")
                if c == ROOT_SHA:
                    lbl = f"{tag_lbl} Ref ({wall:.0f}s @ {cores}{unit})"
                else:
                    lbl = f"{tag_lbl} {wall:.1f}s @ {cores}{unit}"
                add_badge(c, {
                    "kind": "sls",
                    "label": lbl,
                    "href": "superlarge.html",
                    "title": f"{wk.get('title')}: best wall time {wall:.2f}s at {cores}{unit}",
                })
                seen_sls_c.add(c)
        # Additional standout SLS highlights for multi-workload commits
        add_badge("1c4b07a16", {
            "kind": "sls",
            "label": "SLS 50ns SoC 564.9s @ 20c+GPU",
            "href": "superlarge.html",
            "title": "TinyCoral 1.35M-eqn 50ns SoC on NVIDIA N1X + RTX Spark Blackwell GPU: 564.89s @ 20c+GPU (2.33x vs CPU)",
        })
        add_badge("c03131e61", {
            "kind": "sls",
            "label": "SLS 1.35M-eqn 79.3s @ 20c",
            "href": "superlarge.html",
            "title": "TinyCoral 1.35M-eqn SoC on NVIDIA N1X (no-GPU): 79.26s @ 20c",
        })
        # Also note 183bc85ff 128c DD scaling highlight
        add_badge("183bc85ff", {
            "kind": "sls",
            "label": "DD 8c–128c (7.74× loc_fac)",
            "href": "superlarge.html",
            "title": "Domain Decomposition V6 benchmarked on TinyCoral 1.10M-eqn SoC up to 128 cores (7.74x local-factor scaling)",
        })

    return badges


def compute_reduced_parents(
    ordered_ids: list[str],
    full_parents: dict[str, list[str]],
    visible_set: set[str],
) -> dict[str, list[str]]:
    """
    Contract hidden commits out of the DAG while preserving exact reachability,
    then apply transitive reduction among each node's visible parents so edges
    stay clean and minimal.
    """
    # Ancestor cache in the full DAG (restricted to visible nodes)
    vis_anc_cache: dict[str, set[str]] = {}

    def nearest_visible_ancestors(node: str) -> list[str]:
        seen_hidden: set[str] = set()
        found: list[str] = []
        found_set: set[str] = set()
        stack = list(reversed(full_parents.get(node, [])))
        while stack:
            p = stack.pop()
            if p in visible_set:
                if p not in found_set:
                    found.append(p)
                    found_set.add(p)
            elif p not in seen_hidden:
                seen_hidden.add(p)
                for gp in reversed(full_parents.get(p, [])):
                    stack.append(gp)
        return found

    def all_visible_ancestors(node: str) -> set[str]:
        if node in vis_anc_cache:
            return vis_anc_cache[node]
        res: set[str] = set()
        for p in raw_vis_parents.get(node, []):
            res.add(p)
            res |= all_visible_ancestors(p)
        vis_anc_cache[node] = res
        return res

    raw_vis_parents: dict[str, list[str]] = {}
    for cid in ordered_ids:
        if cid in visible_set:
            raw_vis_parents[cid] = nearest_visible_ancestors(cid)

    # Transitive reduction: drop parent p1 if p1 is an ancestor of another parent p2
    reduced: dict[str, list[str]] = {}
    for cid in ordered_ids:
        if cid not in visible_set:
            continue
        ps = raw_vis_parents[cid]
        if len(ps) <= 1:
            reduced[cid] = ps
            continue
        kept = []
        for p in ps:
            redundant = False
            for other in ps:
                if other != p and p in all_visible_ancestors(other):
                    redundant = True
                    break
            if not redundant:
                kept.append(p)
        reduced[cid] = kept
    return reduced


def load_algorithm_notes(notes_dir: Path) -> tuple[dict[str, dict], list[str]]:
    """Load and merge all scripts/lineage_notes/*.json files keyed by 9-char SHA."""
    merged: dict[str, dict] = {}
    loaded_files: list[str] = []
    if not notes_dir.exists() or not notes_dir.is_dir():
        return merged, loaded_files

    for path in sorted(notes_dir.glob("*.json")):
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError(f"{path} must contain a JSON object keyed by 9-char commit SHA")
        loaded_files.append(path.name)
        for sha_key, entry in raw.items():
            sha9 = str(sha_key).strip()[:9]
            if not sha9 or not isinstance(entry, dict):
                continue
            if sha9 in merged:
                print(
                    f"WARNING: duplicate algorithm note for {sha9} in {path.name} (overwriting previous entry)",
                    file=sys.stderr,
                )
            merged[sha9] = entry
    return merged, loaded_files


def normalize_note_fields(note: dict) -> dict:
    """Normalize and sanitize algorithm note fields for a commit record."""
    overview = sanitize_text(str(note.get("algorithm_overview") or "").strip())

    raw_eqs = note.get("equations") or []
    equations = []
    if isinstance(raw_eqs, list):
        for eq in raw_eqs:
            if not isinstance(eq, dict):
                continue
            latex = sanitize_text(str(eq.get("latex") or "").strip())
            if not latex:
                continue
            equations.append({
                "label": sanitize_text(str(eq.get("label") or "").strip()),
                "latex": latex,
                "explanation": sanitize_text(str(eq.get("explanation") or "").strip()),
            })

    raw_steps = note.get("mechanism_steps") or []
    mechanism_steps = []
    if isinstance(raw_steps, list):
        for step in raw_steps:
            s = sanitize_text(str(step or "").strip())
            if s:
                mechanism_steps.append(s)

    invariants = sanitize_text(str(note.get("invariants") or "").strip())

    raw_cits = note.get("citations") or []
    citations = []
    if isinstance(raw_cits, list):
        for cit in raw_cits:
            if not isinstance(cit, dict):
                continue
            title = sanitize_text(str(cit.get("title") or "").strip())
            authors = sanitize_text(str(cit.get("authors") or "").strip())
            if not title and not authors:
                continue
            year_val = cit.get("year")
            if isinstance(year_val, int):
                year = year_val
            elif isinstance(year_val, str) and year_val.strip().isdigit():
                year = int(year_val.strip())
            else:
                year = sanitize_text(str(year_val or "").strip())
            citations.append({
                "authors": authors,
                "title": title,
                "venue": sanitize_text(str(cit.get("venue") or "").strip()),
                "year": year,
                "url": str(cit.get("url") or "").strip(),
                "note": sanitize_text(str(cit.get("note") or "").strip()),
            })

    return {
        "algorithm_overview": overview,
        "equations": equations,
        "mechanism_steps": mechanism_steps,
        "invariants": invariants,
        "citations": citations,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--repo",
        required=True,
        help="Path to local clone of AL-255/ngspice-sf-mirror",
    )
    ap.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent.parent / "docs" / "data" / "lineage.json"),
        help="Output JSON path",
    )
    ap.add_argument(
        "--notes-dir",
        default=str(Path(__file__).resolve().parent / "lineage_notes"),
        help="Directory containing per-shard algorithm notes JSON files",
    )
    ap.add_argument(
        "--strict-notes",
        action="store_true",
        help="Fail with non-zero exit code if any commit is missing algorithm_overview",
    )
    args = ap.parse_args()

    repo = args.repo
    bench_data_dir = Path(args.out).resolve().parent
    notes_dir = Path(args.notes_dir).resolve()
    algo_notes, loaded_note_files = load_algorithm_notes(notes_dir)

    # 1. Resolve branch tips & first-parent / reachable sets
    fp_sets: dict[str, set[str]] = {}
    reach_sets: dict[str, set[str]] = {}
    branch_tips: dict[str, str] = {}
    refs_by_sha: dict[str, list[dict]] = {}

    for b in BRANCHES:
        bid = b["id"]
        ref = b["ref"]
        tip_full = subprocess.check_output(["git", "-C", repo, "rev-parse", ref], text=True).strip()
        tip9 = tip_full[:9]
        branch_tips[bid] = tip9
        refs_by_sha.setdefault(tip9, []).append({
            "name": b["label"] if bid == "master" else bid,
            "branch": bid,
            "kind": "tag" if bid == "master" else "branch",
            "color": b["color"],
        })
        if bid == "master":
            fp_sets[bid] = {ROOT_SHA}
            reach_sets[bid] = {ROOT_SHA}
        else:
            fp_out = subprocess.check_output(
                ["git", "-C", repo, "rev-list", "--first-parent", f"{ROOT_SHA}..{ref}"],
                text=True,
            ).splitlines()
            fp_sets[bid] = {s[:9] for s in fp_out}
            r_out = subprocess.check_output(
                ["git", "-C", repo, "rev-list", f"{ROOT_SHA}..{ref}"],
                text=True,
            ).splitlines()
            reach_sets[bid] = {s[:9] for s in r_out}

    # 2. Get full topologically ordered commit list
    refs_list = [b["ref"] for b in BRANCHES if b["id"] != "master"]
    all_full_shas = subprocess.check_output(
        ["git", "-C", repo, "rev-list", "--topo-order", *refs_list, f"^{ROOT_SHA}~1"],
        text=True,
    ).splitlines()
    in_dag = {s[:9] for s in all_full_shas}

    # 3. Collect benchmark badges
    bench_badges = collect_benchmarks(bench_data_dir)

    # 4. Extract commit records
    commits = []
    full_parents_map: dict[str, list[str]] = {}

    for full_sha in all_full_shas:
        sha9 = full_sha[:9]
        meta = subprocess.check_output(
            ["git", "-C", repo, "show", "-s", "--format=%P%x1f%ad%x1f%at%x1f%s%x1f%b", "--date=short", full_sha],
            text=True,
        )
        parts = meta.split("\x1f")
        raw_parents = [p[:9] for p in parts[0].split() if p[:9] in in_dag]
        date_str = parts[1].strip()
        ts = int(parts[2].strip())
        subject = sanitize_text(parts[3].strip())
        body = sanitize_text(parts[4].strip())

        # Diffstat (skip huge upstream root commit diffstat)
        files_changed = 0
        insertions = 0
        deletions = 0
        top_files: list[str] = []
        if sha9 != ROOT_SHA:
            numstat = subprocess.check_output(
                ["git", "-C", repo, "diff-tree", "--no-commit-id", "--numstat", "-r", "-m", "--first-parent", full_sha],
                text=True,
            ).splitlines()
            file_weights = []
            for ln in numstat:
                cols = ln.split("\t")
                if len(cols) >= 3:
                    a = int(cols[0]) if cols[0].isdigit() else 0
                    d = int(cols[1]) if cols[1].isdigit() else 0
                    path = cols[2]
                    files_changed += 1
                    insertions += a
                    deletions += d
                    file_weights.append((a + d, path))
            file_weights.sort(key=lambda x: -x[0])
            top_files = [p for _, p in file_weights[:6]]

        # Primary branch ownership
        owner = "master"
        is_fp = False
        for b in BRANCHES:
            bid = b["id"]
            if sha9 in fp_sets[bid]:
                owner = bid
                is_fp = True
                break
        else:
            for b in BRANCHES:
                bid = b["id"]
                if sha9 in reach_sets[bid]:
                    owner = bid
                    break

        cur = CURATED.get(sha9, {})
        is_milestone = bool(cur.get("milestone", False))
        # Always include branch tips as milestones
        if sha9 in branch_tips.values():
            is_milestone = True

        title = cur.get("title") or subject
        highlights = extract_body_highlights(body)
        if cur.get("annotation"):
            annotation = cur["annotation"]
        else:
            # Generate a clean concise annotation from subject + first body highlight
            if highlights and highlights[0].lower() != subject.lower():
                annotation = highlights[0]
            else:
                annotation = subject

        categories = cur.get("categories") or infer_categories(subject, top_files)
        note_fields = normalize_note_fields(algo_notes.get(sha9, {}))

        full_parents_map[sha9] = raw_parents
        commits.append({
            "sha": sha9,
            "full_sha": full_sha,
            "url": f"{REPO_URL}/commit/{full_sha}",
            "parents": raw_parents,
            "milestone_parents": [],  # populated below
            "date": date_str,
            "timestamp": ts,
            "branch": owner,
            "is_first_parent": is_fp,
            "is_merge": len(raw_parents) > 1,
            "milestone": is_milestone,
            "stage": cur.get("stage", ""),
            "title": title,
            "subject": subject,
            "annotation": annotation,
            "highlights": highlights,
            "algorithm_overview": note_fields["algorithm_overview"],
            "equations": note_fields["equations"],
            "mechanism_steps": note_fields["mechanism_steps"],
            "invariants": note_fields["invariants"],
            "citations": note_fields["citations"],
            "categories": categories,
            "refs": refs_by_sha.get(sha9, []),
            "benchmarks": bench_badges.get(sha9, []),
            "stats": {
                "files": files_changed,
                "insertions": insertions,
                "deletions": deletions,
                "top_files": top_files,
            },
        })

    # 5. Compute transitively-reduced milestone DAG parents
    ordered_ids = [c["sha"] for c in commits]
    milestone_set = {c["sha"] for c in commits if c["milestone"]}
    ms_parents = compute_reduced_parents(ordered_ids, full_parents_map, milestone_set)
    # Track how many hidden commits sit between each milestone and its milestone parents
    # by counting commits owned by each branch in total vs milestones
    for c in commits:
        if c["milestone"]:
            c["milestone_parents"] = ms_parents.get(c["sha"], [])

    # 6. Branch summaries & fork points
    branch_out = []
    for b in BRANCHES:
        bid = b["id"]
        owned = [c for c in commits if c["branch"] == bid]
        ms_owned = [c for c in owned if c["milestone"]]
        # Find fork commit (parent of oldest owned commit that belongs to another branch)
        fork_sha = None
        if owned and bid != "master":
            oldest = owned[-1]
            for p in oldest["parents"]:
                p_obj = next((x for x in commits if x["sha"] == p), None)
                if p_obj and p_obj["branch"] != bid:
                    fork_sha = p
                    break
        branch_out.append({
            "id": bid,
            "label": b["label"],
            "short_label": b["short_label"],
            "lane": b["lane"],
            "color": b["color"],
            "arch": b["arch"],
            "fork_from": b["fork_from"],
            "fork_sha": fork_sha,
            "tip_sha": branch_tips[bid],
            "url": f"{REPO_URL}/tree/{bid}",
            "summary": b["summary"],
            "commit_count": len(owned),
            "milestone_count": len(ms_owned),
        })

    # 7. Validate algorithm notes coverage
    missing_overview = [c for c in commits if not c["algorithm_overview"]]
    ms_missing_eq = [c for c in commits if c["milestone"] and not c["equations"]]
    ms_missing_cit = [c for c in commits if c["milestone"] and not c["citations"]]
    orphan_notes = sorted(set(algo_notes.keys()) - in_dag)
    total_eqs = sum(len(c["equations"]) for c in commits)
    total_cits = sum(len(c["citations"]) for c in commits)
    covered = len(commits) - len(missing_overview)

    print(
        f"Algorithm notes ({len(loaded_note_files)} files: {', '.join(loaded_note_files) or 'none'}): "
        f"{covered}/{len(commits)} commits covered, {total_eqs} equations, {total_cits} citations"
    )
    if orphan_notes:
        print(f"WARNING: {len(orphan_notes)} note SHA(s) not in DAG: {', '.join(orphan_notes[:10])}", file=sys.stderr)
    if ms_missing_eq:
        print(
            f"WARNING: {len(ms_missing_eq)} milestone commit(s) missing equations: "
            + ", ".join(c["sha"] for c in ms_missing_eq[:15]),
            file=sys.stderr,
        )
    if ms_missing_cit:
        print(
            f"WARNING: {len(ms_missing_cit)} milestone commit(s) missing citations: "
            + ", ".join(c["sha"] for c in ms_missing_cit[:15]),
            file=sys.stderr,
        )
    if missing_overview:
        sample = ", ".join(f"{c['sha']}({c['branch']})" for c in missing_overview[:20])
        msg = f"{len(missing_overview)} commit(s) missing algorithm_overview: {sample}"
        if args.strict_notes:
            print(f"ERROR (--strict-notes): {msg}", file=sys.stderr)
            return 1
        print(f"WARNING: {msg}", file=sys.stderr)

    payload = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "repo_url": REPO_URL,
        "repo_name": "AL-255/ngspice-sf-mirror",
        "root_sha": ROOT_SHA,
        "total_commits": len(commits),
        "milestone_commits": len(milestone_set),
        "notes_coverage": {
            "covered_commits": covered,
            "total_equations": total_eqs,
            "total_citations": total_cits,
            "note_files": loaded_note_files,
        },
        "branches": branch_out,
        "categories": CATEGORY_META,
        "commits": commits,
    }

    serialized = json.dumps(payload, indent=2, ensure_ascii=False)
    out_path = Path(args.out)
    out_path.write_text(serialized + "\n", encoding="utf-8")
    print(f"Wrote {out_path} ({len(commits)} total commits, {len(milestone_set)} milestones, {len(branch_out)} branches)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
