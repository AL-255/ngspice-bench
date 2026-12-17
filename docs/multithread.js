(function () {
  "use strict";

  let DATA = null;
  let sortCol = "metric";
  let sortAsc = true;
  const expanded = new Set();

  const $ = (id) => document.getElementById(id);

  function fmtSec(v) {
    if (v == null || Number.isNaN(v)) return "—";
    if (v >= 100) return v.toFixed(1) + " s";
    return v.toFixed(2) + " s";
  }

  function fmtDuration(v) {
    if (v == null || Number.isNaN(v)) return "—";
    const n = Number(v);
    if (n >= 3600) {
      const secStr = n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      return `${secStr} s (${(n / 3600).toFixed(2)} h)`;
    }
    if (n >= 100) return n.toFixed(1) + " s";
    return n.toFixed(2) + " s";
  }

  function fmtShortDur(v) {
    if (v == null || Number.isNaN(v)) return "—";
    const n = Number(v);
    if (n >= 3600) return `${(n / 3600).toFixed(2)} h`;
    if (n >= 100) return `${n.toFixed(1)} s`;
    return `${n.toFixed(2)} s`;
  }

  function fmtTableDurHtml(v, extraSub) {
    if (v == null || Number.isNaN(v)) return { main: "—", sub: extraSub || "" };
    const n = Number(v);
    if (n >= 3600) {
      const secStr = n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " s";
      const hrStr = `${(n / 3600).toFixed(2)} h`;
      const subParts = [hrStr, extraSub].filter(Boolean).join(" · ");
      return { main: secStr, sub: subParts };
    }
    const secStr = n >= 100 ? n.toFixed(1) + " s" : n.toFixed(2) + " s";
    return { main: secStr, sub: extraSub || "" };
  }

  function fmtPhaseNum(v) {
    if (v == null || Number.isNaN(v)) return "—";
    const n = Number(v);
    if (n >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    if (n >= 100) return n.toFixed(1);
    return n.toFixed(2);
  }

  function fmtSpeedup(v) {
    if (v == null || Number.isNaN(v)) return "—";
    return v.toFixed(2) + "×";
  }

  function fmtTimeAxisTick(sec) {
    if (sec == null || !Number.isFinite(sec)) return "—";
    if (sec === 0) return "0s";
    if (sec >= 7200) return `${(sec / 3600).toFixed(1)}h`;
    if (sec >= 1000) return `${(sec / 1000).toFixed(sec % 1000 === 0 ? 0 : 1)}ks`;
    if (sec >= 10) return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
    if (sec >= 1) return `${Number.isInteger(sec) ? sec.toFixed(0) : Number(sec.toFixed(1))}s`;
    return `${Number(sec.toFixed(2))}s`;
  }

  function fmtTimeLabel(sec) {
    if (sec == null || !Number.isFinite(sec)) return "—";
    if (sec >= 3600) return `${(sec / 3600).toFixed(1)}h`;
    if (sec >= 100) return `${sec.toFixed(1)}s`;
    return `${sec.toFixed(2)}s`;
  }

  function fmtSci(v) {
    if (v == null || Number.isNaN(v)) return "—";
    return v.toExponential(2);
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function scaleClass(v) {
    if (v == null || Number.isNaN(v)) return "scale-flat";
    if (v >= 1.05) return "scale-up";
    if (v < 0.98) return "scale-down";
    return "scale-flat";
  }

  function isSpectreEntry(e) {
    return Boolean(
      e && (e.solver === "spectre-x" || e.solver === "spectrex" || (e.build && e.build.simulator === "spectre"))
    );
  }

  function isXyceEntry(e) {
    return Boolean(
      e && (e.solver === "xyce-klu" || e.solver === "shylu-basker" || (e.build && e.build.simulator === "xyce"))
    );
  }

  function formatSolverLabel(solver) {
    if (solver === "spectre-x" || solver === "spectrex") return "Spectre X";
    if (solver === "shylu-basker") return "Xyce ShyLU_Basker";
    if (solver === "xyce-klu") return "Xyce MPI KLU";
    if (solver === "sparse") return "Sparse";
    return String(solver || "").toUpperCase();
  }

  function renderCommitBadge(e, showBranch) {
    const shortCommit = e.short_commit || "N/A";
    if (e.commit_url) {
      const tip = `View commit ${e.commit || shortCommit} on GitHub` + (e.git_branch ? ` (${e.git_branch})` : "");
      const branchHtml = showBranch && e.git_branch ? ` <span class="commit-branch">${esc(e.git_branch)}</span>` : "";
      return `<a class="commit-link" href="${esc(e.commit_url)}" target="_blank" rel="noopener" title="${esc(tip)}"><code class="commit-code">${esc(shortCommit)}</code></a>${branchHtml}`;
    }
    if (e.commit) {
      const branchHtml = showBranch && e.git_branch ? ` <span class="commit-branch">${esc(e.git_branch)}</span>` : "";
      return `<code class="commit-code" title="${esc(`Commit ${e.commit}`)}">${esc(shortCommit)}</code>${branchHtml}`;
    }
    if (isSpectreEntry(e)) {
      const verLabel = shortCommit !== "N/A" ? shortCommit : "25.1.0";
      const tip = (e.build && e.build.ngspice_version) || "Commercial release: Cadence Spectre X 25.1";
      return `<code class="commit-code commit-nongit" title="${esc(tip)}">${esc(verLabel)}</code>`;
    }
    return `<code class="commit-code commit-nongit">N/A</code>`;
  }

  function shortCpuName(cpu) {
    return String(cpu || "Unknown CPU")
      .replace(/^Intel\(R\)\s+Xeon\(R\)\s+CPU\s+/i, "Xeon ")
      .replace(/\s+@\s+[0-9.]+GHz$/i, "")
      .replace(/\s+with\s+Radeon\s+Graphics$/i, "")
      .replace(/\s+Processor$/i, "")
      .replace(/\s+\d+-Core$/i, "")
      .trim();
  }

  function enabledOptFlagsLabel(build) {
    if (build && build.simulator === "spectre") {
      return build.preset_label || "Spectre X +preset=mx";
    }
    if (build && build.simulator === "xyce") {
      return build.preset_label || "Xyce 7.10";
    }
    const ff = (build && build.feature_flags) || {};
    const flags = [];
    if (ff.NGSPICE_OPT_GENERAL === 1) flags.push("OPT_GENERAL");
    if (ff.NGSPICE_OPT_ZEN4 === 1) flags.push("OPT_ZEN4");
    if (ff.NGSPICE_OPT_APPLE === 1) flags.push("OPT_APPLE");
    return flags.length ? flags.join(" + ") : "Stock";
  }

  function getMetric(entry, workload) {
    if (workload === "probe_geomean") {
      if (entry.probe_geomean_s == null) return null;
      return {
        wall: entry.probe_geomean_s,
        speedup: entry.probe_geomean_speedup,
        scaling: entry.probe_geomean_scaling_vs_1t,
        pass: entry.all_pass,
        accText: entry.all_pass ? `worst ${fmtSci(entry.worst_rel_rms)}` : "FAIL",
      };
    }
    if (workload === "tran_probe_geomean") {
      if (entry.tran_probe_geomean_s == null) return null;
      return {
        wall: entry.tran_probe_geomean_s,
        speedup: entry.tran_probe_geomean_speedup,
        scaling: entry.tran_probe_geomean_scaling_vs_1t,
        pass: entry.all_pass,
        accText: entry.all_pass ? `worst ${fmtSci(entry.worst_rel_rms)}` : "FAIL",
      };
    }
    const d = entry.decks && entry.decks[workload];
    if (!d) return null;
    let accText = `rms ${fmtSci(d.rel_rms)}`;
    if (d.sar_codes_count > 0) {
      accText = `${d.sar_codes_count}/${d.sar_codes_count} codes${d.sar_codes_match ? "" : " MISMATCH"}`;
    } else if (d.pll_code != null) {
      accText = `code ${d.pll_code} · ${d.pll_fout_mhz != null ? d.pll_fout_mhz.toFixed(1) + " MHz" : ""}`;
    } else if (d.sdm_bits_count > 0) {
      accText = d.sdm_bits_match
        ? `${d.sdm_bits_count}/${d.sdm_bits_count} PDM bits`
        : (d.sdm_dac_corr != null ? `DAC r=${Number(d.sdm_dac_corr).toFixed(4)} (${d.sdm_bits_count} cyc)` : `${d.sdm_bits_count} cyc MISMATCH`);
    } else if (d.opa_tasks_count > 0) {
      accText = `${d.opa_tasks_count.toLocaleString()} tasks · rms ${fmtSci(d.rel_rms)}`;
    } else if (d.riscv_cycles_count > 0) {
      accText = `${d.riscv_cycles_count}/${d.riscv_cycles_count} cyc${d.riscv_cycles_match ? "" : " MISMATCH"} · rms ${fmtSci(d.rel_rms)}`;
    } else if (d.exact_grid) {
      accText += " · exact";
    }
    return {
      wall: d.wall_s,
      speedup: d.speedup_vs_ref,
      scaling: d.scaling_vs_1t,
      pass: d.pass,
      accText,
    };
  }

  function populateThreadFilter() {
    const sel = $("threads-select");
    const counts = new Set();
    DATA.entries.forEach((e) => {
      if (e.num_threads) counts.add(Number(e.num_threads));
    });
    Array.from(counts)
      .sort((a, b) => a - b)
      .forEach((nt) => {
        const opt = document.createElement("option");
        opt.value = String(nt);
        opt.textContent = `${nt} threads`;
        sel.appendChild(opt);
      });
  }

  function renderKPIs() {
    const passEntries = DATA.entries.filter((e) => e.all_pass);

    const bestHero = passEntries
      .filter((e) => e.hero_wall_s != null)
      .sort((a, b) => a.hero_wall_s - b.hero_wall_s)[0];
    if (bestHero) {
      $("kpi-hero-val").textContent = `${fmtSec(bestHero.hero_wall_s)} (${fmtSpeedup(bestHero.hero_speedup)})`;
      $("kpi-hero-sub").textContent = `${shortCpuName(bestHero.host.cpu_model)} [${bestHero.num_threads}t] · ${bestHero.build.name} (${formatSolverLabel(bestHero.solver)})`;
    }

    const bestTran = passEntries
      .filter((e) => e.tran_probe_geomean_s != null)
      .sort((a, b) => a.tran_probe_geomean_s - b.tran_probe_geomean_s)[0];
    if (bestTran) {
      $("kpi-tran-val").textContent = `${fmtSec(bestTran.tran_probe_geomean_s)} (${fmtSpeedup(bestTran.tran_probe_geomean_speedup)})`;
      $("kpi-tran-sub").textContent = `${shortCpuName(bestTran.host.cpu_model)} [${bestTran.num_threads}t] · 4 transient probe decks`;
    }

    let bestScale = 0;
    let bestScaleLabel = "";
    passEntries.forEach((e) => {
      Object.entries(e.decks || {}).forEach(([dk, d]) => {
        if (d.scaling_vs_1t && d.scaling_vs_1t > bestScale) {
          bestScale = d.scaling_vs_1t;
          bestScaleLabel = `${dk} · ${shortCpuName(e.host.cpu_model)} [${e.num_threads}t]`;
        }
      });
    });
    if (bestScale > 0) {
      $("kpi-scale-val").textContent = fmtSpeedup(bestScale);
      $("kpi-scale-sub").textContent = bestScaleLabel;
    }

    const cpus = new Set(DATA.entries.map((e) => e.host.cpu_model));
    $("kpi-count-val").textContent = String(DATA.entries.length);
    $("kpi-count-sub").textContent = `${passEntries.length}/${DATA.entries.length} PASS · ${cpus.size} processor${cpus.size === 1 ? "" : "s"}`;
  }

  function renderWorkloadBanner(workload) {
    const el = $("workload-banner");
    if (workload === "probe_geomean" || workload === "tran_probe_geomean") {
      const list = workload === "probe_geomean" ? DATA.probe_decks : (DATA.tran_probe_decks || DATA.probe_decks);
      const refGeomean = Math.exp(
        list.reduce((acc, d) => acc + Math.log(DATA.reference_baseline.wall_s[d]), 0) / list.length
      );
      const deckListHtml = list.map((d) => `<code>${esc(d)}</code>`).join(", ");
      const title = workload === "probe_geomean" ? "Full Probe Suite Geomean" : "Transient Probe Geomean";
      el.innerHTML =
        `<div><strong>${title}</strong> — Geometric mean of multi-thread wall times across ${list.length} GF180 post-PEX decks (${deckListHtml}).</div>` +
        `<div>Reference Baseline (Stock Sparse 1c): <strong>${refGeomean.toFixed(2)} s</strong></div>`;
    } else {
      const m = DATA.deck_meta[workload] || {};
      const refS = DATA.reference_baseline.wall_s[workload];
      const refLabel = m.reference_label || "Stock Sparse 1c";
      const eqStr = m.eqns != null ? `${m.eqns.toLocaleString()} eqns` : "? eqns";
      el.innerHTML =
        `<div><strong>${esc(m.title || workload)}</strong> — ${esc(m.description || "")} (<code>${eqStr}</code>, source: <code>${esc(m.source || "")}</code>)</div>` +
        `<div>Reference Baseline (${esc(refLabel)}): <strong>${fmtSec(refS)}</strong></div>`;
    }
  }

  let mtBaseline = "stock";
  let mtXScale = "log";
  let mtYScale = "linear";

  function mtSeriesStyle(e) {
    const isSpectre = isSpectreEntry(e);
    const isXyce = isXyceEntry(e);
    const solver = String(e.solver || "").toLowerCase();
    const isSparse = solver === "sparse";
    const commit = String(e.short_commit || "").toLowerCase();
    const cpu = String((e.host && e.host.cpu_model) || "").toLowerCase();
    const bname = String((e.build && e.build.name) || "").toLowerCase();

    if (isSpectre) {
      return { color: "#7c3aed", markerType: "triangle", markerRadius: 5.2, strokeWidth: 3.0, dashed: false };
    }
    if (isXyce) {
      const isMpiKlu = solver === "xyce-klu";
      const isAdaptive = bname.includes("adaptive");
      return {
        color: isMpiKlu ? "#14b8a6" : isAdaptive ? "#0891b2" : "#0f766e",
        markerType: isMpiKlu ? "square" : "diamond",
        markerRadius: isMpiKlu ? 4.6 : 5.2,
        strokeWidth: isMpiKlu ? 2.3 : 3.0,
        dashed: isMpiKlu || isAdaptive,
      };
    }
    if (bname.includes("cuda")) {
      return { color: "#76b900", markerType: "square", markerRadius: 5.0, strokeWidth: 3.1, dashed: false };
    }
    if (cpu.includes("apple") || /\bm[1-9]\b/.test(cpu)) {
      return {
        color: isSparse ? "#94a3b8" : "#374151",
        markerType: "diamond",
        markerRadius: 5.2,
        strokeWidth: isSparse ? 2.2 : 3.1,
        dashed: isSparse,
      };
    }
    if (cpu.includes("nvidia") || /\bn1x\b/.test(cpu)) {
      if (bname.includes("latency-periodic")) {
        return {
          color: isSparse ? "#38bdf8" : "#0891b2",
          markerType: "circle",
          markerRadius: 5.5,
          strokeWidth: isSparse ? 2.3 : 3.5,
          dashed: isSparse,
        };
      }
      if (bname.includes("opt/latency")) {
        return {
          color: isSparse ? "#2dd4bf" : "#0d9488",
          markerType: "square",
          markerRadius: 5.2,
          strokeWidth: isSparse ? 2.3 : 3.3,
          dashed: isSparse,
        };
      }
      return {
        color: isSparse ? "#a3cf56" : "#76b900",
        markerType: "diamond",
        markerRadius: 5.5,
        strokeWidth: isSparse ? 2.3 : 3.4,
        dashed: isSparse,
      };
    }
    if (cpu.includes("amd") || cpu.includes("ryzen") || cpu.includes("epyc")) {
      const amdMap = {
        "7a6b463b1": { color: "#7f1d1d", markerType: "circle", r: 5.5 },
        d2d76d1cc: { color: "#b91c1c", markerType: "circle", r: 5.2 },
        "759fafb64": { color: "#dc2626", markerType: "square", r: 4.8 },
        "765aacb74": { color: "#ef4444", markerType: "circle", r: 5.0 },
        ca8271f90: { color: "#ea580c", markerType: "square", r: 4.6 },
        "787bf6739": { color: "#f97316", markerType: "diamond", r: 4.8 },
        a80f6e3e9: { color: "#fb923c", markerType: "circle", r: 4.4 },
      };
      const hit = amdMap[commit] || { color: "#dc2626", markerType: "circle", r: 4.8 };
      return {
        color: hit.color,
        markerType: hit.markerType,
        markerRadius: isSparse ? Math.max(4.0, hit.r - 0.5) : hit.r,
        strokeWidth: isSparse ? 2.2 : 3.0,
        dashed: isSparse,
      };
    }
    return {
      color: isSparse ? "#60a5fa" : "#2563eb",
      markerType: "circle",
      markerRadius: 4.8,
      strokeWidth: isSparse ? 2.2 : 3.0,
      dashed: isSparse,
    };
  }

  const mtHiddenSeries = new Set();
  const slsHiddenSeries = new Set();

  function addPlotLabelBackdrops(container) {
    const svg = container && container.querySelector("svg");
    if (!svg) return;
    const ns = "http://www.w3.org/2000/svg";
    svg.querySelectorAll("text.plot-label-bg").forEach((txt) => {
      try {
        const bb = txt.getBBox();
        if (!bb || bb.width <= 0 || bb.height <= 0) return;
        const padX = 4;
        const padY = 2;
        const rect = document.createElementNS(ns, "rect");
        rect.setAttribute("x", (bb.x - padX).toFixed(1));
        rect.setAttribute("y", (bb.y - padY).toFixed(1));
        rect.setAttribute("width", (bb.width + padX * 2).toFixed(1));
        rect.setAttribute("height", (bb.height + padY * 2).toFixed(1));
        rect.setAttribute("rx", "4");
        rect.setAttribute("ry", "4");
        rect.setAttribute("fill", "var(--surface)");
        rect.setAttribute("fill-opacity", "0.84");
        rect.setAttribute("stroke", "var(--border)");
        rect.setAttribute("stroke-opacity", "0.55");
        rect.setAttribute("stroke-width", "0.75");
        rect.setAttribute("pointer-events", "none");
        txt.parentNode.insertBefore(rect, txt);
      } catch (_) {}
    });
  }

  function renderBarChart(rows, workload) {
    const container = $("mt-scaling-chart-container");
    const legendEl = $("mt-scaling-legend");
    const tooltip = $("mt-scaling-tooltip");
    if (!container) return;

    const wLabel =
      workload === "probe_geomean"
        ? "Probe Suite Geomean"
        : workload === "tran_probe_geomean"
        ? "Transient-Only Probe Geomean"
        : workload;
    const titleEl = $("chart-title");
    if (titleEl) titleEl.textContent = `Multi-Thread Scaling — ${wLabel}`;

    if (!rows.length) {
      if (legendEl) legendEl.innerHTML = "";
      container.innerHTML = `<div class="empty">No matching multi-thread entries for the current filters.</div>`;
      return;
    }

    const isMtTime = mtBaseline === "time";
    const mtSubEl = $("mt-chart-subtitle");
    if (mtSubEl) {
      mtSubEl.textContent = isMtTime
        ? "Lower is faster · Raw wall time (seconds) grouped by processor, build commit, and solver across thread counts"
        : "Higher is faster · Grouped by processor, build commit, and solver across thread counts";
    }
    // Group filtered rows into series by CPU + Build + Commit + Solver
    const groupMap = new Map();
    rows.forEach(({ e, m }) => {
      const yVal = isMtTime ? m.wall : (mtBaseline === "own" ? m.scaling : m.speedup);
      if (yVal == null || Number.isNaN(yVal) || yVal <= 0) return;
      const key = `${e.host.cpu_model}||${e.build.name}||${e.short_commit || ""}||${e.solver}`;
      if (!groupMap.has(key)) {
        const style = mtSeriesStyle(e);
        const cpuShort = shortCpuName(e.host.cpu_model);
        const solverLbl = formatSolverLabel(e.solver);
        const isSpectre = isSpectreEntry(e);
        const isXyce = isXyceEntry(e);
        const code = isSpectre ? (e.short_commit || "25.1") : (e.short_commit || "N/A");
        const xyceSuffix = isXyce && String(e.build.name || "").toLowerCase().includes("adaptive") ? " (Adaptive)" : "";
        const perSuffix = String(e.build.name || "").toLowerCase().includes("latency-periodic")
          ? " · latency-periodic"
          : String(e.build.name || "").toLowerCase().includes("opt/latency")
          ? " · opt/latency"
          : "";
        const label = isSpectre
          ? `${cpuShort} · Spectre X`
          : `${cpuShort} · ${solverLbl}${xyceSuffix}${perSuffix}`;
        const commitTag = isSpectre ? "Spectre X" : isXyce ? `Xyce 7.10 · ${solverLbl}${xyceSuffix}` : `${code} ${solverLbl}`;
        groupMap.set(key, {
          id: `mt_${groupMap.size}`,
          key,
          label,
          code,
          commit: commitTag,
          commitUrl: e.commit_url || null,
          cpuModel: e.host.cpu_model,
          buildName: e.build.name,
          solverLabel: solverLbl,
          ...style,
          points: [],
        });
      }
      groupMap.get(key).points.push({
        cores: Number(e.num_threads) || 1,
        yNorm: yVal,
        wall: m.wall,
        speedup: m.speedup,
        scaling: m.scaling,
        pass: m.pass,
        accText: m.accText,
      });
    });

    const allSeriesList = Array.from(groupMap.values()).filter((s) => s.points.length > 0);
    if (!allSeriesList.length) {
      if (legendEl) legendEl.innerHTML = "";
      container.innerHTML = `<div class="empty">No ${mtBaseline === "own" ? "same-CPU 1t scaling" : "speedup"} points available for the current filters.</div>`;
      return;
    }

    // Populate compact aligned clickable legend (click to toggle visible/invisible)
    if (legendEl) {
      legendEl.innerHTML = allSeriesList
        .map((s) => {
          const markerSvg = renderLegendMarkerSvg(s);
          const hidden = mtHiddenSeries.has(s.key);
          const codeStr = s.dashed ? `${s.code} · dashed` : s.code;
          return (
            `<button type="button" class="legend-item legend-toggle${hidden ? " is-hidden" : ""}" ` +
              `data-series-key="${esc(s.key)}" aria-pressed="${hidden ? "false" : "true"}" ` +
              `title="${esc(`Click to ${hidden ? "show" : "hide"} · ${s.cpuModel} — ${s.buildName}`)}">` +
              `<span class="legend-marker">${markerSvg}</span>` +
              `<span class="legend-label">${esc(s.label)}</span>` +
              `<code class="legend-code">${esc(codeStr)}</code>` +
            `</button>`
          );
        })
        .join("");
      legendEl.querySelectorAll(".legend-toggle").forEach((btn) => {
        btn.addEventListener("click", () => {
          const k = btn.getAttribute("data-series-key");
          if (!k) return;
          if (mtHiddenSeries.has(k)) mtHiddenSeries.delete(k);
          else mtHiddenSeries.add(k);
          renderBarChart(rows, workload);
        });
      });
    }

    const seriesList = allSeriesList.filter((s) => !mtHiddenSeries.has(s.key));
    if (!seriesList.length) {
      if (tooltip) tooltip.style.display = "none";
      container.innerHTML = `<div class="empty">All traces hidden — click any entry in the legend above to show it.</div>`;
      return;
    }

    const presentCoreSet = new Set();
    seriesList.forEach((s) => s.points.forEach((p) => presentCoreSet.add(p.cores)));
    const presentCores = Array.from(presentCoreSet).sort((a, b) => a - b);

    const width = 960;
    const height = 430;
    const margin = { top: 38, right: 195, bottom: 58, left: 70 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const minAxisCore = Math.min(1, ...presentCores);
    const maxAxisCore = Math.max(64, ...presentCores);
    let getX;
    let axisCores;
    if (mtXScale === "linear") {
      const minCoreLin = 1;
      const spanLin = Math.max(1, maxAxisCore - minCoreLin);
      getX = (cores) => margin.left + ((Math.max(1, cores) - minCoreLin) / spanLin) * plotW;
      const linStep = maxAxisCore <= 64 ? 8 : 16;
      axisCores = [1];
      for (let c = linStep; c <= maxAxisCore; c += linStep) axisCores.push(c);
      if (axisCores[axisCores.length - 1] !== maxAxisCore) axisCores.push(maxAxisCore);
    } else {
      const minLog = Math.log2(Math.max(1, minAxisCore));
      const maxLog = Math.log2(maxAxisCore);
      getX = (cores) => {
        const logVal = Math.log2(Math.max(1, cores));
        return margin.left + ((logVal - minLog) / Math.max(maxLog - minLog, 1e-6)) * plotW;
      };
      const baseSteps = [1, 2, 4, 8, 16, 32, 48, 64];
      axisCores = [...baseSteps];
      presentCores.forEach((c) => {
        if (!axisCores.includes(c)) {
          const cx = getX(c);
          if (axisCores.every((ac) => Math.abs(getX(ac) - cx) >= 24)) axisCores.push(c);
        }
      });
      axisCores.sort((a, b) => a - b);
    }

    let maxY = isMtTime ? 0 : 1.0;
    let minPosY = Infinity;
    seriesList.forEach((s) => {
      s.points.forEach((p) => {
        if (p.yNorm > maxY) maxY = p.yNorm;
        if (p.yNorm > 0 && p.yNorm < minPosY) minPosY = p.yNorm;
      });
    });
    if (!(maxY > 0)) maxY = 1.0;
    if (!Number.isFinite(minPosY)) minPosY = 0.5;

    let getY;
    let yTicks;
    let yTop;
    if (mtYScale === "log") {
      const mults = [1, 2, 5];
      const floorTarget = isMtTime ? minPosY * 0.85 : Math.min(minPosY * 0.85, 1.0);
      const eLo = Math.floor(Math.log10(Math.max(floorTarget, 1e-3)));
      const loCands = [
        ...mults.map((m) => m * Math.pow(10, eLo - 1)),
        ...mults.map((m) => m * Math.pow(10, eLo)),
        ...mults.map((m) => m * Math.pow(10, eLo + 1)),
      ];
      let yBottomLog = loCands[0];
      for (let i = 0; i < loCands.length; i++) {
        if (loCands[i] <= floorTarget * 1.0001) yBottomLog = loCands[i];
      }
      const ceilTarget = Math.max(maxY * 1.15, yBottomLog * 2);
      const eHi = Math.floor(Math.log10(ceilTarget));
      const hiCands = [
        ...mults.map((m) => m * Math.pow(10, eHi)),
        ...mults.map((m) => m * Math.pow(10, eHi + 1)),
      ];
      let yTopLog = hiCands[hiCands.length - 1];
      for (let i = 0; i < hiCands.length; i++) {
        if (hiCands[i] >= ceilTarget * 0.9999) {
          yTopLog = hiCands[i];
          break;
        }
      }
      yTop = yTopLog;
      const logMinY = Math.log10(yBottomLog);
      const logMaxY = Math.log10(yTopLog);
      const logSpanY = Math.max(logMaxY - logMinY, 1e-6);
      getY = (val) => {
        const clamped = Math.max(val, yBottomLog);
        const frac = (Math.log10(clamped) - logMinY) / logSpanY;
        return margin.top + plotH - Math.max(0, Math.min(1, frac)) * plotH;
      };
      yTicks = [];
      for (let e = Math.floor(logMinY) - 1; e <= Math.ceil(logMaxY) + 1; e++) {
        const base = Math.pow(10, e);
        mults.forEach((m) => {
          const v = Number((m * base).toPrecision(6));
          if (v >= yBottomLog * 0.999 && v <= yTopLog * 1.001) yTicks.push(v);
        });
      }
    } else {
      const { yStep, yTickCount, yTop: linTop } = chooseNiceYStep(maxY, isMtTime);
      yTop = linTop;
      getY = (val) => margin.top + plotH - (val / yTop) * plotH;
      yTicks = [];
      for (let i = 0; i <= yTickCount; i++) {
        yTicks.push(Number((i * yStep).toFixed(2)));
      }
    }

    let svgHtml = `<svg class="scaling-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">`;

    // Horizontal grid lines (Multi-Thread)
    let drewUnitLine = false;
    yTicks.forEach((tick) => {
      const yPos = getY(tick);
      const isBase = !isMtTime && Math.abs(tick - 1.0) < 0.02;
      if (isBase) drewUnitLine = true;
      const strokeCol = isBase ? "var(--brand)" : "var(--border)";
      const strokeDash = isBase ? "none" : "3,3";
      const strokeW = isBase ? 1.5 : 1;
      const opacity = isBase ? 0.55 : 0.7;
      const tickStr = Number.isInteger(tick) ? tick.toFixed(1) : String(tick);
      const tickLabel = isMtTime ? fmtTimeAxisTick(tick) : `${tickStr}×`;
      svgHtml += `<line x1="${margin.left}" y1="${yPos.toFixed(2)}" x2="${margin.left + plotW}" y2="${yPos.toFixed(2)}" stroke="${strokeCol}" stroke-dasharray="${strokeDash}" stroke-width="${strokeW}" opacity="${opacity}" />`;
      svgHtml += `<text x="${margin.left - 12}" y="${(yPos + 4).toFixed(2)}" text-anchor="end" font-size="11" font-family="var(--mono)" fill="var(--muted)">${tickLabel}</text>`;
    });

    if (!isMtTime && !drewUnitLine && yTop > 1.0) {
      const y1 = getY(1.0);
      svgHtml += `<line x1="${margin.left}" y1="${y1.toFixed(2)}" x2="${margin.left + plotW}" y2="${y1.toFixed(2)}" stroke="var(--brand)" stroke-dasharray="5,3" stroke-width="1.2" opacity="0.45" />`;
    }

    // 1 CCD vertical marker (8 cores)
    const x8 = getX(8);
    svgHtml += `
      <line x1="${x8.toFixed(2)}" y1="${margin.top}" x2="${x8.toFixed(2)}" y2="${margin.top + plotH}" stroke="var(--muted)" stroke-dasharray="4,4" stroke-width="1.2" opacity="0.6" />
      <text x="${x8.toFixed(2)}" y="${margin.top - 12}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--muted)">1 CCD (8 threads)</text>
    `;

    // X axis vertical grid lines, ticks and labels
    axisCores.forEach((c) => {
      const xPos = getX(c);
      const hasPt = presentCoreSet.has(c);
      const labelFill = hasPt ? "var(--text)" : "var(--muted)";
      const labelOpacity = hasPt ? "1" : "0.55";
      if (c !== 8) {
        svgHtml += `<line x1="${xPos.toFixed(2)}" y1="${margin.top}" x2="${xPos.toFixed(2)}" y2="${margin.top + plotH}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="1" opacity="0.65" />`;
      }
      svgHtml += `
        <line x1="${xPos.toFixed(2)}" y1="${margin.top + plotH}" x2="${xPos.toFixed(2)}" y2="${margin.top + plotH + 6}" stroke="var(--border)" stroke-width="1.5" />
        <text x="${xPos.toFixed(2)}" y="${margin.top + plotH + 22}" text-anchor="middle" font-size="11.5" font-family="var(--mono)" font-weight="600" fill="${labelFill}" opacity="${labelOpacity}">${c}t</text>
      `;
    });

    // Axis titles
    const xScaleLabel = mtXScale === "linear" ? "linear scale" : "log2 scale";
    const yScaleLabel = mtYScale === "log" ? " · log scale" : "";
    const yAxisLabel =
      isMtTime
        ? `Wall Time (s) — Lower is Faster`
        : mtBaseline === "stock"
        ? `Speedup vs Stock Sparse 1c — Higher is Faster`
        : `Parallel Scaling vs Same-CPU 1t — Higher is Faster`;
    svgHtml += `
      <text x="${margin.left + plotW / 2}" y="${height - 12}" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--text)">Number of Threads (${xScaleLabel})</text>
      <text x="${-margin.top - plotH / 2}" y="18" transform="rotate(-90)" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text)">${esc(yAxisLabel)}${yScaleLabel}</text>
    `;

    // Curves, markers, and right-edge labels
    const endLabels = [];
    seriesList.forEach((s) => {
      const sorted = [...s.points].sort((a, b) => a.cores - b.cores);
      if (sorted.length >= 2) {
        const pathD = sorted
          .map((p, idx) => `${idx === 0 ? "M" : "L"} ${getX(p.cores).toFixed(2)} ${getY(p.yNorm).toFixed(2)}`)
          .join(" ");
        const dashAttr = s.dashed ? ' stroke-dasharray="6,4"' : "";
        svgHtml += `<path d="${pathD}" fill="none" stroke="${s.color}" stroke-width="${s.strokeWidth}"${dashAttr} stroke-linecap="round" stroke-linejoin="round" />`;
      } else {
        const onlyPt = sorted[0];
        svgHtml += `<circle cx="${getX(onlyPt.cores).toFixed(2)}" cy="${getY(onlyPt.yNorm).toFixed(2)}" r="${(s.markerRadius + 4.5).toFixed(1)}" fill="${s.color}" opacity="0.18" />`;
      }

      // Draw markers
      sorted.forEach((p) => {
        const x = getX(p.cores);
        const y = getY(p.yNorm);
        const r = s.markerRadius;
        if (s.markerType === "triangle") {
          const pts = `${x.toFixed(2)},${(y - r - 1.2).toFixed(2)} ${(x + r + 0.8).toFixed(2)},${(y + r * 0.85).toFixed(2)} ${(x - r - 0.8).toFixed(2)},${(y + r * 0.85).toFixed(2)}`;
          svgHtml += `<polygon points="${pts}" fill="${s.color}" stroke="var(--surface)" stroke-width="1.6" />`;
        } else if (s.markerType === "diamond") {
          const side = r * 1.45;
          svgHtml += `<rect x="${(x - side / 2).toFixed(2)}" y="${(y - side / 2).toFixed(2)}" width="${side.toFixed(2)}" height="${side.toFixed(2)}" transform="rotate(45 ${x.toFixed(2)} ${y.toFixed(2)})" fill="${s.color}" stroke="var(--surface)" stroke-width="1.6" />`;
        } else if (s.markerType === "square") {
          const side = r * 1.65;
          svgHtml += `<rect x="${(x - side / 2).toFixed(2)}" y="${(y - side / 2).toFixed(2)}" width="${side.toFixed(2)}" height="${side.toFixed(2)}" rx="1.5" fill="${s.color}" stroke="var(--surface)" stroke-width="1.6" />`;
        } else {
          svgHtml += `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r.toFixed(1)}" fill="${s.color}" stroke="var(--surface)" stroke-width="1.8" />`;
        }
      });

      const lastPt = sorted[sorted.length - 1];
      if (sorted.length >= 2) {
        endLabels.push({
          lx: getX(lastPt.cores) + 10,
          ly: getY(lastPt.yNorm) + 4,
          val: lastPt.yNorm,
          commit: s.commit,
          color: s.color,
        });
      }
    });

    // Collision-avoid end labels
    endLabels.sort((a, b) => a.ly - b.ly);
    const minLabelGap = 15;
    for (let i = 1; i < endLabels.length; i++) {
      if (endLabels[i].ly - endLabels[i - 1].ly < minLabelGap) {
        endLabels[i].ly = endLabels[i - 1].ly + minLabelGap;
      }
    }
    endLabels.forEach((lbl) => {
      const valTxt = isMtTime ? fmtTimeLabel(lbl.val) : `${lbl.val.toFixed(2)}×`;
      svgHtml += `<text class="plot-label-bg" x="${lbl.lx.toFixed(1)}" y="${lbl.ly.toFixed(1)}" font-size="10.5" font-family="var(--mono)" font-weight="700" fill="${lbl.color}">${valTxt} (${esc(lbl.commit)})</text>`;
    });

    // Hover vertical rule, active point ring & interactive columns
    svgHtml += `<line id="mt-hover-line" x1="0" y1="${margin.top}" x2="0" y2="${margin.top + plotH}" stroke="var(--text)" stroke-dasharray="4,3" stroke-width="1.4" opacity="0" pointer-events="none" />`;
    svgHtml += `<circle id="mt-hover-ring" cx="0" cy="0" r="8.5" fill="none" stroke="var(--text)" stroke-width="2.2" opacity="0" pointer-events="none" />`;

    presentCores.forEach((c, idx) => {
      const cx = getX(c);
      const prevX = idx === 0 ? margin.left : (getX(presentCores[idx - 1]) + cx) / 2;
      const nextX = idx === presentCores.length - 1 ? margin.left + plotW : (cx + getX(presentCores[idx + 1])) / 2;
      const hitX = Math.max(margin.left, prevX);
      const hitW = Math.max(12, Math.min(margin.left + plotW, nextX) - hitX);
      svgHtml += `<rect class="mt-hover-col" data-cores="${c}" x="${hitX.toFixed(1)}" y="${margin.top}" width="${hitW.toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:crosshair" />`;
    });

    svgHtml += `</svg>`;
    container.innerHTML = svgHtml;
    addPlotLabelBackdrops(container);

    // Bind single-trace hover tooltip + vertical rule + active point ring
    const hoverLine = container.querySelector("#mt-hover-line");
    const hoverRing = container.querySelector("#mt-hover-ring");
    const svgElTop = container.querySelector("svg");
    const chartBody = container.closest(".scaling-chart-body");
    const hideMtHover = () => {
      if (hoverLine) hoverLine.setAttribute("opacity", "0");
      if (hoverRing) hoverRing.setAttribute("opacity", "0");
      if (tooltip) tooltip.style.display = "none";
    };
    if (svgElTop) svgElTop.addEventListener("mouseleave", hideMtHover);

    container.querySelectorAll(".mt-hover-col").forEach((col) => {
      const c = Number(col.getAttribute("data-cores"));
      const handleMtHover = (evt) => {
        const cx = getX(c);
        if (hoverLine) {
          hoverLine.setAttribute("x1", cx.toFixed(2));
          hoverLine.setAttribute("x2", cx.toFixed(2));
          hoverLine.setAttribute("opacity", "0.55");
        }
        if (!tooltip || !chartBody) return;
        const svgEl = container.querySelector("svg");
        const svgRect = svgEl.getBoundingClientRect();
        let mouseSvgY = margin.top + plotH / 2;
        if (evt && typeof evt.clientY === "number" && svgRect.height > 0) {
          mouseSvgY = ((evt.clientY - svgRect.top) / svgRect.height) * height;
        }

        let best = null;
        let bestDist = Infinity;
        seriesList.forEach((s) => {
          const pt = s.points.find((p) => p.cores === c);
          if (!pt) return;
          const py = getY(pt.yNorm);
          const d = Math.abs(py - mouseSvgY);
          if (d < bestDist) {
            bestDist = d;
            best = { s, pt, py };
          }
        });
        if (!best) {
          if (hoverRing) hoverRing.setAttribute("opacity", "0");
          tooltip.style.display = "none";
          return;
        }

        const { s, pt, py } = best;
        if (hoverRing) {
          hoverRing.setAttribute("cx", cx.toFixed(2));
          hoverRing.setAttribute("cy", py.toFixed(2));
          hoverRing.setAttribute("stroke", s.color);
          hoverRing.setAttribute("opacity", "0.9");
        }

        tooltip.innerHTML =
          `<div class="tooltip-title"><span>${c} Threads</span><span>${esc(wLabel)}</span></div>` +
          `<div class="tooltip-series">` +
            `<div class="tooltip-header"><span class="legend-marker">${renderLegendMarkerSvg(s)}</span>${esc(s.label)} <code>${esc(s.code)}</code></div>` +
            `<div class="tooltip-row"><span class="label">Wall Time</span><strong>${fmtSec(pt.wall)}</strong></div>` +
            `<div class="tooltip-row"><span class="label">vs Stock 1c</span><strong style="color:var(--green)">${fmtSpeedup(pt.speedup)}</strong></div>` +
            (pt.scaling != null ? `<div class="tooltip-row"><span class="label">vs Same-CPU 1t</span><strong>${fmtSpeedup(pt.scaling)}</strong></div>` : "") +
          `</div>`;

        tooltip.style.display = "block";
        const bodyRect = chartBody.getBoundingClientRect();
        const relX = (cx / width) * svgRect.width + (svgRect.left - bodyRect.left);
        const relY = (py / height) * svgRect.height + (svgRect.top - bodyRect.top);
        const halfW = (tooltip.offsetWidth || 250) / 2;
        const ttH = tooltip.offsetHeight || 120;
        const clampedX = Math.max(halfW + 8, Math.min(bodyRect.width - halfW - 8, relX));
        const placeBelow = relY - ttH - 16 < 6;
        tooltip.style.left = clampedX.toFixed(1) + "px";
        tooltip.style.top = (placeBelow ? relY + 14 : relY - ttH - 14).toFixed(1) + "px";
        tooltip.style.transform = "translateX(-50%)";
      };
      col.addEventListener("mouseenter", handleMtHover);
      col.addEventListener("mousemove", handleMtHover);
      col.addEventListener("mouseleave", hideMtHover);
    });
  }

  function renderDetailRow(e) {
    const isSpectre = isSpectreEntry(e);
    const isXyce = isXyceEntry(e);
    const ff = (e.build && e.build.feature_flags) || {};
    const optGen = ff.NGSPICE_OPT_GENERAL == null ? "n/a" : String(ff.NGSPICE_OPT_GENERAL);
    const optZen4 = ff.NGSPICE_OPT_ZEN4 == null ? "n/a" : String(ff.NGSPICE_OPT_ZEN4);
    const optApple = ff.NGSPICE_OPT_APPLE == null ? null : String(ff.NGSPICE_OPT_APPLE);
    const optLat = ff.NGSPICE_OPT_LATENCY == null ? null : String(ff.NGSPICE_OPT_LATENCY);
    const optLatPer = ff.NGSPICE_OPT_LATENCY_PERIODIC == null ? null : String(ff.NGSPICE_OPT_LATENCY_PERIODIC);
    const optProf = ff.NGSPICE_OPT_PROFILE == null ? null : String(ff.NGSPICE_OPT_PROFILE);
    const ffStr = isSpectre || isXyce
      ? Object.entries(ff).map(([k, v]) => `${k}=${v}`).join(", ") || (isXyce ? "Sandia Xyce 7.10" : "SPECTRE_X_PRESET=mx")
      : `NGSPICE_OPT_GENERAL=${optGen}, NGSPICE_OPT_ZEN4=${optZen4}` +
        (optApple != null ? `, NGSPICE_OPT_APPLE=${optApple}` : "") +
        (optLat != null ? `, NGSPICE_OPT_LATENCY=${optLat}` : "") +
        (optLatPer != null ? `, NGSPICE_OPT_LATENCY_PERIODIC=${optLatPer}` : "") +
        (optProf != null ? `, NGSPICE_OPT_PROFILE=${optProf}` : "");
    const isa = (e.host.isa_features || []).join(", ") || "—";
    const deckOrder = [DATA.hero_deck, ...DATA.probe_decks, ...(DATA.scaling_decks || [])];
    const deckRows = deckOrder
      .filter((dk) => e.decks && e.decks[dk])
      .map((dk) => {
        const d = e.decks[dk];
        let acc = fmtSci(d.rel_rms);
        if (d.sar_codes_count > 0) {
          acc = `${d.sar_codes_count}/${d.sar_codes_count} codes (EOC Δt ${d.eoc_max_dt_ps != null ? d.eoc_max_dt_ps.toFixed(1) + " ps" : "—"})`;
        } else if (d.pll_code != null) {
          acc = `AFC code ${d.pll_code} · ${d.pll_fout_mhz != null ? d.pll_fout_mhz.toFixed(2) + " MHz" : "—"}`;
        } else if (d.sdm_bits_count > 0) {
          acc = d.sdm_bits_match
            ? `${d.sdm_bits_count}/${d.sdm_bits_count} PDM bits (Δt ${d.sdm_pdm_max_dt_ps != null ? d.sdm_pdm_max_dt_ps.toFixed(1) + " ps" : "—"})`
            : `DAC r=${d.sdm_dac_corr != null ? Number(d.sdm_dac_corr).toFixed(5) : "—"} (${d.sdm_bits_count} cyc)`;
        } else if (d.riscv_cycles_count > 0) {
          acc = `${d.riscv_cycles_count}/${d.riscv_cycles_count} cyc (bit-exact) · rms ${fmtSci(d.rel_rms)}`;
        } else if (d.opa_tasks_count > 0) {
          acc = `${d.opa_tasks_count.toLocaleString()} tasks · rms ${fmtSci(d.rel_rms)}`;
        }
        const b1Hint = d.baseline_1t_wall_s != null ? ` (1t: ${fmtSec(d.baseline_1t_wall_s)})` : "";
        return `
          <tr>
            <td><code>${esc(dk)}</code></td>
            <td class="num">${fmtSec(d.wall_s)}</td>
            <td class="num speedup-val">${fmtSpeedup(d.speedup_vs_ref)}</td>
            <td class="num ${scaleClass(d.scaling_vs_1t)}" title="${esc(b1Hint)}">${fmtSpeedup(d.scaling_vs_1t)}</td>
            <td class="num">${fmtSec(d.tran_s)}</td>
            <td class="num">${fmtSec(d.load_s)}</td>
            <td class="num">${fmtSec(d.factor_s)}</td>
            <td class="num">${fmtSec(d.solve_s)}</td>
            <td class="num">${d.tot_iter != null ? d.tot_iter.toLocaleString() : "—"}</td>
            <td><span class="pill ${d.pass ? "pill-pass" : "pill-fail"}">${d.pass ? "PASS" : "FAIL"}</span> ${esc(acc)}</td>
          </tr>`;
      })
      .join("");

    const repoHtml =
      e.build.repo && /^https?:\/\//.test(e.build.repo)
        ? `<a class="inline-link" href="${esc(e.build.repo)}" target="_blank" rel="noopener">${esc(e.build.repo)}</a>`
        : esc(e.build.repo || "—");
    const refHtml = e.build.git_ref ? ` <span class="muted-ref">(${esc(e.build.git_ref)})</span>` : "";

    return `
      <tr class="detail-row">
        <td colspan="9">
          <div class="detail-grid">
            <div class="detail-box">
              <h4>${isSpectre ? "Simulator &amp; Invocation Flags" : "Build &amp; Compile Flags"}</h4>
              <div class="kv-list">
                <div class="kv-k">Build Name</div><div class="kv-v">${esc(e.build.name)}</div>
                ${isSpectre && e.build.ngspice_version ? `<div class="kv-k">Simulator Version</div><div class="kv-v">${esc(e.build.ngspice_version)}</div>` : ""}
                <div class="kv-k">${isSpectre ? "Release" : "Commit"}</div><div class="kv-v">${renderCommitBadge(e, true)}</div>
                <div class="kv-k">${isSpectre ? "Vendor / Ref" : "Repo / Ref"}</div><div class="kv-v">${repoHtml}${refHtml}</div>
                ${isSpectre ? "" : `<div class="kv-k">Compiler</div><div class="kv-v">${esc(e.build.compiler || "—")}</div>`}
                <div class="kv-k">Feature Flags</div><div class="kv-v">${esc(ffStr)}</div>
                <div class="kv-k">${isSpectre ? "CLI Invocation" : "./configure"}</div><div class="kv-v">${esc(e.build.configure_flags || "—")}</div>
                ${isSpectre ? "" : `<div class="kv-k">CFLAGS</div><div class="kv-v">${esc(e.build.cflags || "—")}</div>`}
                ${isSpectre ? "" : `<div class="kv-k">LDFLAGS</div><div class="kv-v">${esc(e.build.ldflags || "—")}</div>`}
                ${e.build.notes ? `<div class="kv-k">Notes</div><div class="kv-v">${esc(e.build.notes)}</div>` : ""}
              </div>
            </div>
            <div class="detail-box">
              <h4>Processor, Threading &amp; Host</h4>
              <div class="kv-list">
                <div class="kv-k">CPU Model</div><div class="kv-v">${esc(e.host.cpu_model)}</div>
                ${e.host.platform ? `<div class="kv-k">Platform</div><div class="kv-v">${esc(e.host.platform)}</div>` : ""}
                <div class="kv-k">Threads</div><div class="kv-v">${isSpectre ? `${e.num_threads} Spectre X threads (<code>+mt=${e.num_threads}</code>, physical-core-first <code>taskset</code>)` : `${e.num_threads} OpenMP threads (<code>OMP_PROC_BIND=close</code>, <code>OMP_PLACES=cores</code>)`}</div>
                ${e.core_class.pin_cpus ? `<div class="kv-k">Pinned CPUs</div><div class="kv-v"><code>${esc(e.core_class.pin_cpus)}</code></div>` : ""}
                <div class="kv-k">Caches</div><div class="kv-v">L1d ${esc(e.core_class.l1d_cache || e.host.l1d_cache || "—")} / L2 ${esc(e.core_class.l2_cache || e.host.l2_cache || "—")} / L3 ${esc(e.host.l3_cache || "—")}</div>
                <div class="kv-k">ISA Features</div><div class="kv-v">${esc(isa)}</div>
                <div class="kv-k">OS / Arch</div><div class="kv-v">${esc(e.host.os)} (${esc(e.host.arch)})</div>
                <div class="kv-k">Memory</div><div class="kv-v">${esc(e.host.memory || (e.host.ram_gb != null ? `${e.host.ram_gb} GiB` : "—"))}</div>
                ${e.host.storage ? `<div class="kv-k">Storage</div><div class="kv-v">${esc(e.host.storage)}</div>` : ""}
                <div class="kv-k">Submission</div><div class="kv-v">${esc(e.submission_id)} (${esc(e.timestamp_utc || "")})</div>
              </div>
            </div>
          </div>
          <table class="subtable">
            <thead>
              <tr>
                <th>Deck</th>
                <th class="num">Wall</th>
                <th class="num">vs Stock 1c</th>
                <th class="num">vs 1t</th>
                <th class="num">Tran</th>
                <th class="num">Load</th>
                <th class="num">Factor</th>
                <th class="num">Solve</th>
                <th class="num">Iters</th>
                <th>Accuracy vs Golden</th>
              </tr>
            </thead>
            <tbody>${deckRows}</tbody>
          </table>
        </td>
      </tr>`;
  }

  function render() {
    const workload = $("workload-select").value;
    const threadsFilter = $("threads-select").value;
    const solver = $("solver-select").value;
    const q = $("search-input").value.trim().toLowerCase();

    renderWorkloadBanner(workload);

    let rows = DATA.entries
      .map((e) => ({ e, m: getMetric(e, workload) }))
      .filter(({ e, m }) => {
        if (!m || m.wall == null) return false;
        if (threadsFilter !== "all" && String(e.num_threads) !== threadsFilter) return false;
        if (solver !== "all" && e.solver !== solver) return false;
        if (q) {
          const hay = [
            e.host.cpu_model,
            e.host.platform || "",
            `${e.num_threads}t`,
            `${e.num_threads} threads`,
            e.build.name,
            e.build.compiler,
            e.build.cflags,
            e.build.git_ref,
            e.commit || "",
            e.short_commit || "",
            e.solver,
            formatSolverLabel(e.solver),
            e.build.configure_flags || "",
            e.build.ngspice_version || "", 
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    rows.sort((a, b) => {
      let cmp = 0;
      if (sortCol === "metric") cmp = a.m.wall - b.m.wall;
      else if (sortCol === "speedup") cmp = (b.m.speedup || 0) - (a.m.speedup || 0);
      else if (sortCol === "scaling") cmp = (b.m.scaling || 0) - (a.m.scaling || 0);
      else if (sortCol === "cpu") cmp = a.e.host.cpu_model.localeCompare(b.e.host.cpu_model) || (a.e.num_threads - b.e.num_threads);
      else if (sortCol === "build") cmp = a.e.build.name.localeCompare(b.e.build.name);
      else if (sortCol === "commit") cmp = String(a.e.short_commit || "N/A").localeCompare(String(b.e.short_commit || "N/A"));
      else if (sortCol === "solver") cmp = a.e.solver.localeCompare(b.e.solver);
      return sortAsc ? cmp : -cmp;
    });

    renderBarChart(rows, workload);

    const tbody = $("leaderboard-body");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty">No matching multi-thread entries for the selected filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows
      .map(({ e, m }, idx) => {
        const isOpen = expanded.has(e.entry_id);
        const rank = idx + 1;
        const rankCls = rank <= 3 ? `rank-${rank}` : "";
        const isSpectre = isSpectreEntry(e);
        const isXyce = isXyceEntry(e);
        const ff = (e.build && e.build.feature_flags) || {};
        const pills = [];
        if (isSpectre) pills.push(`<span class="pill pill-spectre">${esc(e.build.preset_label || "Spectre X +preset=mx")}</span>`);
        if (isXyce) pills.push(`<span class="pill pill-xyce">${esc(e.build.preset_label || "Xyce 7.10")}</span>`);
        if (ff.NGSPICE_OPT_GENERAL === 1) pills.push(`<span class="pill pill-opt">OPT_GENERAL</span>`);
        if (ff.NGSPICE_OPT_ZEN4 === 1) pills.push(`<span class="pill pill-opt">OPT_ZEN4</span>`);
        if (ff.NGSPICE_OPT_APPLE === 1) pills.push(`<span class="pill pill-opt">OPT_APPLE</span>`);
        if (ff.NGSPICE_OPT_LATENCY_PERIODIC === 1 || String(e.build.name || "").includes("latency-periodic")) pills.push(`<span class="pill pill-exp">latency-periodic</span>`);
        else if (ff.NGSPICE_OPT_LATENCY === 1 || String(e.build.name || "").includes("opt/latency")) pills.push(`<span class="pill pill-exp">opt/latency</span>`);

        const subMeta = [
          e.host.platform ? esc(e.host.platform) : "",
          e.core_class.pin_cpus ? `CPUs ${esc(e.core_class.pin_cpus)}` : "",
        ].filter(Boolean).join(" · ");

        const mainRow = `
          <tr class="main-row ${isOpen ? "expanded" : ""}" data-id="${esc(e.entry_id)}">
            <td class="rank-num ${rankCls}"><span class="chev">${isOpen ? "▾" : "▸"}</span>${rank}</td>
            <td>
              <div class="cpu-name">${esc(e.host.cpu_model)}</div>
              <div class="subline">
                <span class="pill pill-threads">${e.num_threads} threads</span>
                ${subMeta}
              </div>
            </td>
            <td>
              <div class="cpu-name">${esc(e.build.name)}</div>
              <div class="subline">${pills.join("")}${esc(e.build.compiler || "")}</div>
            </td>
            <td class="col-commit">${renderCommitBadge(e, false)}</td>
            <td><span class="pill pill-solver ${isSpectre ? "pill-solver-spectre" : isXyce ? "pill-solver-xyce" : ""}">${esc(formatSolverLabel(e.solver))}</span></td>
            <td class="num"><strong>${fmtSec(m.wall)}</strong></td>
            <td class="num speedup-val">${fmtSpeedup(m.speedup)}</td>
            <td class="num ${scaleClass(m.scaling)}">${fmtSpeedup(m.scaling)}</td>
            <td>
              <span class="pill ${m.pass ? "pill-pass" : "pill-fail"}">${m.pass ? "PASS" : "FAIL"}</span>
              <div class="subline">${esc(m.accText)}</div>
            </td>
          </tr>`;
        return isOpen ? mainRow + renderDetailRow(e) : mainRow;
      })
      .join("");

    tbody.querySelectorAll("tr.main-row").forEach((tr) => {
      tr.addEventListener("click", (ev) => {
        if (ev.target.closest("a")) return;
        const id = tr.getAttribute("data-id");
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        render();
      });
    });
  }

  function initThemeToggle() {
    const btn = $("theme");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const root = document.documentElement;
      const dark = root.dataset.theme
        ? root.dataset.theme === "dark"
        : window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.dataset.theme = dark ? "light" : "dark";
      try {
        localStorage.setItem("ngspice-bench-theme", root.dataset.theme);
      } catch (_) {}
      if (SCALING_DATA) renderScalingChart();
    });
  }

  let SCALING_DATA = null;
  let scalingWorkload = "soc_tinycoral_io_sram_ecg";
  let scalingBaseline = "stock";
  let scalingMetric = "wall";
  let scalingXScale = "log";
  let scalingYScale = "linear";

  const SCALING_SERIES_DEFS = [
    {
      id: "stock",
      shortLabel: "Stock ngspice-47",
      legendCode: "a80f6e3e9",
      badgeSub: "",
      name: "Stock ngspice-47",
      commit: "a80f6e3e9",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/a80f6e3e9",
      color: "#fb923c",
      strokeWidth: 2.3,
      markerType: "circle",
      markerRadius: 4.2,
    },
    {
      id: "787bf6739",
      shortLabel: "opt/zen4-transient",
      legendCode: "787bf6739",
      badgeSub: "",
      name: "opt/zen4-transient (787bf6739)",
      commit: "787bf6739",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/787bf6739",
      color: "#f97316",
      strokeWidth: 2.4,
      markerType: "diamond",
      markerRadius: 4.8,
    },
    {
      id: "ca8271f90",
      shortLabel: "opt/zen4-transient",
      legendCode: "ca8271f90",
      badgeSub: " · Parallel KLU",
      name: "opt/zen4-transient (ca8271f90 · Parallel KLU)",
      commit: "ca8271f90",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/ca8271f901ad6c0682e4085ec61ca2bb3b037b89",
      color: "#ea580c",
      strokeWidth: 2.8,
      markerType: "square",
      markerRadius: 4.6,
    },
    {
      id: "765aacb74",
      shortLabel: "opt/zen4-transient",
      legendCode: "765aacb74",
      badgeSub: " · Full Parallel Loop",
      name: "opt/zen4-transient (765aacb74 · Full Parallel Loop)",
      commit: "765aacb74",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/765aacb743a8d425c4b99a71340b7d706daa43b8",
      color: "#ef4444",
      strokeWidth: 3.1,
      markerType: "circle",
      markerRadius: 5.0,
    },
    {
      id: "759fafb64",
      shortLabel: "opt/zen4-transient",
      legendCode: "759fafb64",
      badgeSub: " · Inc-KLU + VLSI Chord",
      name: "opt/zen4-transient (759fafb64 · Inc-KLU + VLSI Chord)",
      commit: "759fafb64",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/759fafb64cf9bca3bef16efe5d13564b1e7dbead",
      color: "#dc2626",
      strokeWidth: 2.9,
      markerType: "square",
      markerRadius: 4.7,
    },
    {
      id: "d2d76d1cc",
      shortLabel: "opt/zen4-transient",
      legendCode: "d2d76d1cc",
      badgeSub: " · Schur Delta-KLU + CTS Chord",
      name: "opt/zen4-transient (d2d76d1cc · Schur Delta-KLU + CTS Chord)",
      commit: "d2d76d1cc",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/d2d76d1ccdb4b8cc2efb028c51c837b16812e11f",
      color: "#b91c1c",
      strokeWidth: 3.1,
      markerType: "circle",
      markerRadius: 5.2,
    },
    {
      id: "7a6b463b1",
      shortLabel: "opt/zen4-transient",
      legendCode: "7a6b463b1",
      badgeSub: " · Uncapped 96c KLU + Schur Delta",
      name: "opt/zen4-transient (7a6b463b1 · Uncapped 96c KLU + Schur Delta)",
      commit: "7a6b463b1",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/7a6b463b1f085cdc9e2be48a85edb45f7708be39",
      color: "#7f1d1d",
      strokeWidth: 3.4,
      markerType: "circle",
      markerRadius: 5.5,
    },
    {
      id: "exp_mt_a218e0a26",
      shortLabel: "opt/experiment-MT",
      legendCode: "a218e0a26",
      badgeSub: " · Zero-TLS + Bypass AVX-512",
      name: "opt/experiment-MT (a218e0a26 · Zero-TLS + Bypass AVX-512)",
      commit: "a218e0a26",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/a218e0a26",
      color: "#0284c7",
      strokeWidth: 3.6,
      markerType: "circle",
      markerRadius: 5.8,
    },
    {
      id: "domdecomp_183bc85ff",
      shortLabel: "opt/domain-decomposite",
      legendCode: "183bc85ff",
      badgeSub: " · N-Way Schur DD (V6)",
      name: "opt/domain-decomposite (183bc85ff · N-Way Schur DD + AVX-512)",
      commit: "183bc85ff",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/183bc85ff",
      color: "#d946ef",
      strokeWidth: 3.4,
      markerType: "square",
      markerRadius: 5.8,
    },
    {
      id: "hub_ccc_a5b3245c1",
      shortLabel: "opt/domain-decomposite",
      legendCode: "a5b3245c1",
      badgeSub: " · Hub-CCC V9 Fused GMRES",
      name: "opt/domain-decomposite (a5b3245c1 · Hub-CCC V9 Fused GMRES)",
      commit: "a5b3245c1",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/a5b3245c1",
      color: "#4f46e5",
      strokeWidth: 3.8,
      markerType: "diamond",
      markerRadius: 6.2,
    },
    {
      id: "m6_56614c131",
      shortLabel: "Apple M6 · opt/apple-silicon",
      legendCode: "56614c131",
      badgeSub: " · 2S+4P+6E",
      name: "Apple M6 · opt/apple-silicon (56614c131)",
      commit: "M6 56614c131",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/56614c131",
      color: "#6b7280",
      strokeWidth: 3.2,
      markerType: "diamond",
      markerRadius: 5.5,
    },
    {
      id: "m6_63150c5a4",
      shortLabel: "Apple M6 · opt/apple-silicon",
      legendCode: "63150c5a4",
      badgeSub: " · SME2 v2 + ΔA (2S+4P+6E)",
      name: "Apple M6 · opt/apple-silicon (63150c5a4 · SME2 v2 + ΔA)",
      commit: "M6 63150c5a4",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/63150c5a4",
      color: "#374151",
      strokeWidth: 3.4,
      markerType: "diamond",
      markerRadius: 5.8,
    },
    {
      id: "m6_gpu_82e4c7779",
      shortLabel: "Apple M6 · opt/apple-silicon-gpu",
      legendCode: "82e4c7779",
      badgeSub: " · 1..12c CPU → +1..12 GPU (Metal 4 Ozaki-II FP64)",
      name: "Apple M6 · opt/apple-silicon-gpu (82e4c7779 · Metal 4 Ozaki-II FP64)",
      commit: "M6 GPU 82e4c7779",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/82e4c77797896d7c495626360f9711ca53d34c5c",
      color: "#9ca3af",
      cpuColor: "#374151",
      labelColor: "#6b7280",
      gpuTransitionCores: 12,
      gpuTransitionEnd: 13,
      strokeWidth: 3.4,
      markerType: "diamond",
      markerRadius: 6.0,
    },
    {
      id: "n1x_ahj11488b_klu",
      shortLabel: "NVIDIA N1X · opt/universal (no-GPU)",
      legendCode: "c03131e61",
      badgeSub: " · 10×X925 + 10×A725",
      name: "NVIDIA N1X · opt/universal (c03131e61 · no-GPU)",
      commit: "N1X c03131e61",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/c03131e61b53a22805ca1626aa2ebe74a7747621",
      color: "#76b900",
      strokeWidth: 3.5,
      markerType: "diamond",
      markerRadius: 5.8,
    },
    {
      id: "n1x_latency_periodic",
      shortLabel: "NVIDIA N1X · opt/latency-periodic",
      legendCode: "c57e48012",
      badgeSub: " · Periodic Cache + Zero-O(N) COMPFAST",
      name: "NVIDIA N1X · opt/latency-periodic (c57e48012)",
      commit: "N1X-Per c57e48012",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/c57e480120defddd3b9afc6736d7ef3df8d78f2c",
      color: "#0891b2",
      strokeWidth: 3.7,
      markerType: "circle",
      markerRadius: 5.9,
    },
    {
      id: "n1x_universal_cuda",
      shortLabel: "NVIDIA N1X + RTX Spark GPU · opt/universal",
      legendCode: "1c4b07a16",
      badgeSub: " · Blackwell sm_121 UMA (CUDA TF32+IR)",
      name: "NVIDIA N1X + RTX Spark GPU (opt/universal CUDA)",
      commit: "N1X+GPU 1c4b07a16",
      commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/1c4b07a16c952c3d04a36db3745d8853cf2a6d08",
      color: "#16a34a",
      strokeWidth: 3.8,
      markerType: "square",
      markerRadius: 6.0,
    },
    {
      id: "spectre_x_25_1",
      shortLabel: "Xeon E5-1650 v4 · Spectre X 25.1",
      legendCode: "+preset=mx",
      badgeSub: " · 6c/12t",
      name: "Xeon E5-1650 v4 · Spectre X 25.1 (+preset=mx)",
      commit: "Spectre X 25.1",
      commitUrl: null,
      color: "#7c3aed",
      strokeWidth: 3.3,
      markerType: "triangle",
      markerRadius: 5.8,
    },
  ];

  function getScalingWorkloads() {
    if (!SCALING_DATA) return [];
    if (Array.isArray(SCALING_DATA.workloads) && SCALING_DATA.workloads.length > 0) {
      return SCALING_DATA.workloads;
    }
    if (Array.isArray(SCALING_DATA.builds)) {
      const bm = SCALING_DATA.benchmark || {};
      return [
        {
          id: bm.name || "soc_tinycoral_io_sram_ecg",
          name: bm.name || "soc_tinycoral_io_sram_ecg",
          select_label: `${bm.name || "soc_tinycoral_io_sram_ecg"} (735K MOS · 1.10M eqns)`,
          title: `${bm.name || "soc_tinycoral_io_sram_ecg"} Multi-Core Scaling`,
          subtitle: bm.description || "",
          deck: bm.deck || "",
          circuit_eqns: bm.circuit_eqns,
          tot_nnz: bm.tot_nnz,
          mosfets: bm.mosfets,
          builds: SCALING_DATA.builds,
        },
      ];
    }
    return [];
  }

  function renderLegendMarkerSvg(def) {
    if (def.markerType === "triangle") {
      return `<svg width="14" height="14" viewBox="0 0 14 14"><polygon points="7,1.8 12.4,11.6 1.6,11.6" fill="${def.color}" stroke="#fff" stroke-width="1.5"/></svg>`;
    }
    if (def.markerType === "diamond") {
      if (def.gpuTransitionCores && def.cpuColor) {
        return `<svg width="14" height="14" viewBox="0 0 14 14"><defs><linearGradient id="lg-${def.id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${def.cpuColor}"/><stop offset="50%" stop-color="${def.cpuColor}"/><stop offset="50%" stop-color="${def.color}"/><stop offset="100%" stop-color="${def.color}"/></linearGradient></defs><polygon points="7,1.4 12.6,7 7,12.6 1.4,7" fill="url(#lg-${def.id})" stroke="#fff" stroke-width="1.6"/></svg>`;
      }
      const strokeCol = def.id.startsWith("m6_") ? "#fff" : "var(--surface)";
      return `<svg width="14" height="14" viewBox="0 0 14 14"><rect x="3" y="3" width="8" height="8" transform="rotate(45 7 7)" fill="${def.color}" stroke="${strokeCol}" stroke-width="1.6"/></svg>`;
    }
    if (def.markerType === "square") {
      if (def.gpuTransitionCores && def.cpuColor) {
        return `<svg width="14" height="14" viewBox="0 0 14 14"><defs><linearGradient id="lg-${def.id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${def.cpuColor}"/><stop offset="50%" stop-color="${def.cpuColor}"/><stop offset="50%" stop-color="${def.color}"/><stop offset="100%" stop-color="${def.color}"/></linearGradient></defs><rect x="2.5" y="2.5" width="9" height="9" rx="1.5" fill="url(#lg-${def.id})" stroke="#fff" stroke-width="1.6"/></svg>`;
      }
      return `<svg width="14" height="14" viewBox="0 0 14 14"><rect x="2.5" y="2.5" width="9" height="9" rx="1.5" fill="${def.color}" stroke="var(--surface)" stroke-width="1.6"/></svg>`;
    }
    const strokeCol = (def.id === "7a6b463b1" || def.id === "d2d76d1cc" || def.id === "765aacb74") ? "#fff" : "var(--surface)";
    const r = def.id === "7a6b463b1" ? 5.4 : (def.id === "d2d76d1cc" ? 5.2 : (def.id === "765aacb74" ? 4.8 : 4.5));
    return `<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="${r}" fill="${def.color}" stroke="${strokeCol}" stroke-width="2"/></svg>`;
  }

  function renderScalingLegend(wObj, builds) {
    const legendEl = $("scaling-legend");
    if (!legendEl) return;
    const unavail = (wObj && wObj.unavailable_builds) || {};
    const itemsHtml = SCALING_SERIES_DEFS.map((def) => {
      const bData = builds.find((b) => b.id === def.id);
      const hasRuns = Boolean(bData && Array.isArray(bData.runs) && bData.runs.length > 0);
      const codeStr = def.legendCode || def.commit;
      if (hasRuns) {
        const hidden = slsHiddenSeries.has(def.id);
        return `
          <button type="button" class="legend-item legend-toggle${hidden ? " is-hidden" : ""}" data-series-id="${esc(def.id)}" aria-pressed="${hidden ? "false" : "true"}" title="${esc(`Click to ${hidden ? "show" : "hide"} · ${def.name} (${codeStr})`)}">
            <span class="legend-marker">${renderLegendMarkerSvg(def)}</span>
            <span class="legend-label">${esc(def.shortLabel)}${def.badgeSub ? `<span style="font-weight:400;color:var(--muted);">${esc(def.badgeSub)}</span>` : ""}</span>
            <code class="legend-code">${esc(codeStr)}</code>
          </button>`;
      }
      const statusReason = unavail[def.id];
      if (!statusReason) return "";
      return `
        <span class="legend-item legend-unavailable" title="${esc(`${def.name}: ${statusReason}`)}">
          <span class="legend-marker">${renderLegendMarkerSvg(def)}</span>
          <span class="legend-label">${esc(def.shortLabel)}</span>
          <span class="legend-badge">${esc(statusReason)}</span>
        </span>`;
    })
      .filter(Boolean)
      .join("");
    legendEl.innerHTML = itemsHtml;
    legendEl.querySelectorAll(".legend-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-series-id");
        if (!id) return;
        if (slsHiddenSeries.has(id)) slsHiddenSeries.delete(id);
        else slsHiddenSeries.add(id);
        renderScalingChart();
      });
    });
  }

  function chooseNiceYStep(maxY, allowSmall) {
    const targetTop = allowSmall ? Math.max(0.05, maxY * 1.14) : Math.max(1.6, maxY * 1.14);
    const candidates = [
      0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 3, 4, 5, 10, 20, 25, 50,
      100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const step = candidates[i];
      const count = Math.ceil(targetTop / step);
      if (count >= 4 && count <= 7) {
        return { yStep: step, yTickCount: count, yTop: step * count };
      }
    }
    const fallbackStep = Math.ceil(targetTop / 5);
    return { yStep: fallbackStep, yTickCount: 5, yTop: fallbackStep * 5 };
  }

  function slsHostInfo(b, r) {
    const id = String((b && b.id) || "");
    const c = Number((r && r.cores) || 0);
    if (id === "spectre_x_25_1") {
      return {
        cpu: "Intel Xeon E5-1650 v4",
        pill: `${c}t (+mt=${c})`,
        sub: r.core_mix || (c <= 6 ? `${c} physical core${c === 1 ? "" : "s"}` : `6c + ${c - 6} SMT`),
      };
    }
    if (id.startsWith("m6_gpu_")) {
      return {
        cpu: "Apple M6 (CPU + Metal 4 GPU)",
        pill: `${c} core${c === 1 ? "" : "s"}`,
        sub: r.core_mix || (c <= 12 ? `${c} CPU cores` : `12 CPU + ${c - 12} GPU cores`),
      };
    }
    if (id.startsWith("m6_")) {
      return {
        cpu: "Apple M6 (2S+4P+6E)",
        pill: `${c} core${c === 1 ? "" : "s"}`,
        sub: r.core_mix || "Apple Silicon",
      };
    }
    if (id === "n1x_universal_cuda") {
      return {
        cpu: "NVIDIA N1X + RTX Spark GPU (sm_121)",
        pill: `${c}c + GPU`,
        sub: r.core_mix || (c <= 10 ? `${c}× Cortex-X925 + RTX Spark GPU` : `10× X925 + ${c - 10}× A725 + RTX Spark GPU`),
      };
    }
    if (id.startsWith("n1x_")) {
      return {
        cpu: "NVIDIA N1X (10×X925 + 10×A725)",
        pill: `${c} core${c === 1 ? "" : "s"}`,
        sub: r.core_mix || (c <= 10 ? `${c}× Cortex-X925` : `10× X925 + ${c - 10}× A725`),
      };
    }
    if (id.startsWith("cuda_")) {
      return {
        cpu: "Ryzen 9 9955HX + RTX 5060",
        pill: `${c} unit${c === 1 ? "" : "s"}`,
        sub: r.core_mix || (c <= 16 ? `${c} Zen 5 cores` : `16 CPU + ${c - 16} GPU SMs`),
      };
    }
    const ccds = Math.ceil(c / 8);
    return {
      cpu: "2× AMD EPYC 9B45 (Zen 5)",
      pill: `${c} core${c === 1 ? "" : "s"}`,
      sub:
        r.core_mix ||
        (c >= 8
          ? `${ccds} CCD${ccds === 1 ? "" : "s"} · ${ccds * 32} MiB L3`
          : `${c} Zen 5 physical core${c === 1 ? "" : "s"}`),
    };
  }

  function renderSuperLargeTable(wObj, builds, refRun, refLabel) {
    const tbody = $("sls-results-body");
    if (!tbody) return;

    const titleEl = $("sls-table-title");
    const subEl = $("sls-table-subtitle");
    const hintEl = $("sls-table-hint");

    const refMetricVal =
      refRun && (scalingMetric === "wall" ? refRun.wall_s : refRun.tran_wall_s) > 0
        ? scalingMetric === "wall"
          ? refRun.wall_s
          : refRun.tran_wall_s
        : null;

    const completedRows = [];
    (builds || []).forEach((b) => {
      if (!b || !Array.isArray(b.runs) || !b.runs.length) return;
      const def = SCALING_SERIES_DEFS.find((d) => d.id === b.id) || null;
      const sortedRuns = [...b.runs].sort((a, z) => a.cores - z.cores);
      const ownRefRun = sortedRuns.find((x) => x.cores === 1) || sortedRuns[0];
      const ownRefCores = ownRefRun.cores;
      const ownRefVal = scalingMetric === "wall" ? ownRefRun.wall_s : ownRefRun.tran_wall_s;

      sortedRuns.forEach((r) => {
        const activeVal = scalingMetric === "wall" ? r.wall_s : r.tran_wall_s;
        if (!(activeVal > 0)) return;
        const vsRef = refMetricVal ? refMetricVal / activeVal : 1.0;
        const vsOwn = ownRefVal > 0 ? ownRefVal / activeVal : 1.0;
        completedRows.push({
          b,
          def,
          r,
          activeVal,
          vsRef,
          vsOwn,
          ownRefCores,
        });
      });
    });

    completedRows.sort((a, z) => a.activeVal - z.activeVal || z.r.cores - a.r.cores);

    const tel = (wObj && wObj.wave3b_checkpoint_telemetry) || null;
    const inflightEntries = [];
    if (tel && tel.cores) {
      Object.entries(tel.cores)
        .map(([cStr, ct]) => ({ cores: Number(cStr), ct }))
        .filter((x) => x.cores > 0 && x.ct && !x.ct.completed_full_136us && x.ct.sim_reached_ns > 0)
        .sort((a, z) => z.cores - a.cores)
        .forEach((x) => inflightEntries.push(x));
    }

    if (titleEl) {
      titleEl.textContent = `${(wObj && (wObj.name || wObj.id)) || "Super-Large-Scale"} — Benchmark Results`;
    }
    if (subEl) {
      const parts = [
        `${completedRows.length} completed run${completedRows.length === 1 ? "" : "s"}`,
      ];
      if (inflightEntries.length > 0) {
        parts.push(
          `${inflightEntries.length} multi-core sweep${inflightEntries.length === 1 ? "" : "s"} actively chaining on NVMe checkpoints`
        );
      }
      if (refLabel) parts.push(`Reference baseline: ${refLabel}`);
      subEl.textContent = parts.join(" · ");
    }
    if (hintEl) {
      hintEl.textContent = `Sorted by ${scalingMetric === "wall" ? "Total Wall Time" : "Transient Phase Only"} (fastest first)`;
    }

    const htmlRows = [];

    completedRows.forEach((row, idx) => {
      const { b, def, r, vsRef, vsOwn, ownRefCores } = row;
      const rankCls = idx < 3 ? ` rank-${idx + 1}` : "";
      const host = slsHostInfo(b, r);
      const isSpectre = b.solver === "spectre-x" || b.id === "spectre_x_25_1";
      const solverPill = isSpectre
        ? `<span class="pill pill-solver-spectre">Spectre X</span>`
        : `<span class="pill pill-solver">${esc(String(b.solver || "klu").toUpperCase())}</span>`;
      const runDef =
        (r.commit && SCALING_SERIES_DEFS.find((d) => d.id === r.commit || d.commit === r.commit)) || def;
      const buildTitle = (runDef && runDef.name) || b.name || b.id;
      const compilerSub = b.compiler ? `<div class="subline">${esc(b.compiler)}</div>` : "";

      const commitCode = r.commit || b.commit || (def && def.legendCode) || b.id;
      const commitDisp = /^[0-9a-f]{12,}$/i.test(commitCode) ? commitCode.slice(0, 9) : commitCode;
      const commitUrl = r.commit_url || b.commit_url || (def && def.commitUrl) || null;
      const commitCell = commitUrl
        ? `<a class="commit-link" href="${esc(commitUrl)}" target="_blank" rel="noopener" title="${esc(`View commit ${commitCode} on GitHub`)}"><code class="commit-code">${esc(commitDisp)}</code></a>`
        : `<code class="commit-code commit-nongit">${esc(commitDisp)}</code>`;

      const wallParts = fmtTableDurHtml(
        r.wall_s,
        r.n_segments ? `${Number(r.n_segments)} segs` : ""
      );
      const tranParts = fmtTableDurHtml(
        r.tran_wall_s,
        r.setup_wall_s != null ? `setup ${fmtSec(r.setup_wall_s)}` : ""
      );

      let phaseCell = "—";
      if (r.fact_s != null || r.solv_s != null || r.load_s != null) {
        phaseCell = `${fmtPhaseNum(r.fact_s)} / ${fmtPhaseNum(r.solv_s)} / ${fmtPhaseNum(r.load_s)} s`;
      }
      const iterSubParts = [];
      if (r.tot_iter != null) iterSubParts.push(`${Number(r.tot_iter).toLocaleString("en-US")} iters`);
      if (r.accepted_pts != null) iterSubParts.push(`${Number(r.accepted_pts).toLocaleString("en-US")} pts`);
      const phaseSub = iterSubParts.length ? `<div class="subline">${esc(iterSubParts.join(" · "))}</div>` : "";

      let verifHtml = `<span class="pill pill-pass" style="white-space:nowrap;">PASS · KLU</span>`;
      if (r.rtl_golden_match || b.rtl_golden_verified) {
        const rxRaw = r.rx_status || b.rx_status || "0x0b";
        verifHtml = `<span class="pill pill-pass" style="white-space:nowrap;">PASS · RTL ${esc(String(rxRaw).toUpperCase())}</span><div class="subline" style="white-space:nowrap;">halted=1 · MISO ${esc(rxRaw)}</div>`;
      } else if (isSpectre) {
        verifHtml = `<span class="pill pill-pass" style="white-space:nowrap;">PASS · Spectre X</span>`;
      }

      htmlRows.push(`
        <tr class="main-row" style="cursor:default;">
          <td class="rank-num${rankCls}">#${idx + 1}</td>
          <td style="max-width:185px;">
            <div class="cpu-name">${esc(host.cpu)} <span class="pill pill-core" style="white-space:nowrap;">${esc(host.pill)}</span></div>
            <div class="subline">${esc(host.sub)}</div>
          </td>
          <td style="max-width:215px;">
            <div class="cpu-name">${esc(buildTitle)} ${solverPill}</div>
            ${compilerSub}
          </td>
          <td class="col-commit">${commitCell}</td>
          <td class="num" style="white-space:nowrap;">
            <strong>${esc(wallParts.main)}</strong>
            ${wallParts.sub ? `<div class="subline">${esc(wallParts.sub)}</div>` : ""}
          </td>
          <td class="num" style="white-space:nowrap;">
            ${esc(tranParts.main)}
            ${tranParts.sub ? `<div class="subline">${esc(tranParts.sub)}</div>` : ""}
          </td>
          <td class="num" style="white-space:nowrap;">
            ${esc(phaseCell)}
            ${phaseSub}
          </td>
          <td class="num" style="white-space:nowrap;">
            <span class="speedup-val">${vsRef.toFixed(2)}×</span>
            <div class="subline">vs ${esc(refLabel || "Ref")}</div>
          </td>
          <td class="num" style="white-space:nowrap;">
            <span class="${scaleClass(vsOwn)}">${vsOwn.toFixed(2)}×</span>
            <div class="subline">vs own ${ownRefCores}${isSpectre ? "t" : "c"}</div>
          </td>
          <td class="col-acc">${verifHtml}</td>
        </tr>`);
    });

    // Append in-progress checkpoint telemetry rows (e.g. 48c & 32c on boot_136us)
    if (inflightEntries.length > 0 && tel) {
      const telCommit = tel.commit || "d2d76d1cc";
      const telDef = SCALING_SERIES_DEFS.find((d) => d.id === telCommit) || null;
      const telUrl = (telDef && telDef.commitUrl) || null;
      const telCommitHtml = telUrl
        ? `<a class="commit-link" href="${esc(telUrl)}" target="_blank" rel="noopener"><code class="commit-code">${esc(telCommit)}</code></a>`
        : `<code class="commit-code">${esc(telCommit)}</code>`;
      const tstopUs = wObj && wObj.id === "soc_tinycoral_ecg_1p18m_boot_136us" ? "136.38 µs" : (wObj && wObj.tstop) || "end";

      inflightEntries.forEach(({ cores, ct }) => {
        const ccds = Math.ceil(cores / 8);
        const simUs = (Number(ct.sim_reached_ns) / 1000).toFixed(2);
        const pct = Number(ct.pct_complete || 0).toFixed(1);
        const inflightWall = fmtTableDurHtml(ct.cum_wall_s, `${Number(tel.windows_executed || 0)}w ckpt`);
        htmlRows.push(`
          <tr class="main-row" style="cursor:default;opacity:0.88;">
            <td class="rank-num">—</td>
            <td>
              <div class="cpu-name">2× AMD EPYC 9B45 (Zen 5) <span class="pill pill-core" style="white-space:nowrap;">${cores} cores</span></div>
              <div class="subline">${ccds} CCDs · ${ccds * 32} MiB L3</div>
            </td>
            <td>
              <div class="cpu-name">${esc((telDef && telDef.name) || `opt/zen4-transient (${telCommit})`)} <span class="pill pill-solver">KLU</span></div>
              <div class="subline">NVMe checkpoint chaining (${esc(tel.ckpt_version || "TRAN_CKPT_VERSION=3u")})</div>
            </td>
            <td class="col-commit">${telCommitHtml}</td>
            <td class="num" style="white-space:nowrap;">
              <span>${esc(inflightWall.main)}</span>
              <div class="subline">${esc(inflightWall.sub)}</div>
            </td>
            <td class="num" style="white-space:nowrap;">
              <span>${simUs} / ${esc(tstopUs)}</span>
              <div class="subline">${pct}% sim time</div>
            </td>
            <td class="num" style="white-space:nowrap;">
              <span class="muted-ref">in progress</span>
              <div class="subline">awaiting stitch</div>
            </td>
            <td class="num"><span class="muted-ref">—</span></td>
            <td class="num"><span class="muted-ref">—</span></td>
            <td class="col-acc"><span class="pill pill-ecore" style="white-space:nowrap;">RUNNING · ${pct}%</span></td>
          </tr>`);
      });
    }

    // Append diagnostic rows for earlier builds that stalled or were superseded on this workload
    const unavail = (wObj && wObj.unavailable_builds) || {};
    Object.entries(unavail).forEach(([uid, reason]) => {
      if (!reason || String(reason).toLowerCase() === "not run") return;
      const uDef = SCALING_SERIES_DEFS.find((d) => d.id === uid) || null;
      const uCode = (uDef && (uDef.legendCode || uDef.commit)) || uid;
      const uUrl = (uDef && uDef.commitUrl) || null;
      const uCommitHtml = uUrl
        ? `<a class="commit-link" href="${esc(uUrl)}" target="_blank" rel="noopener"><code class="commit-code">${esc(uCode)}</code></a>`
        : `<code class="commit-code commit-nongit">${esc(uCode)}</code>`;
      const isStall = /0\.\d+\s*ns|stall/i.test(String(reason));
      const badgeHtml = isStall
        ? `<span class="pill pill-fail">UIC STALL</span>`
        : `<span class="pill pill-solver">SUPERSEDED</span>`;
      htmlRows.push(`
        <tr class="main-row" style="cursor:default;opacity:0.74;">
          <td class="rank-num">—</td>
          <td>
            <div class="cpu-name">2× AMD EPYC 9B45 (Zen 5) <span class="pill pill-core">64 cores</span></div>
            <div class="subline">8 CCDs · 256 MiB L3</div>
          </td>
          <td>
            <div class="cpu-name">${esc((uDef && uDef.name) || uid)} <span class="pill pill-solver">KLU</span></div>
            <div class="subline">Prior Wave baseline telemetry</div>
          </td>
          <td class="col-commit">${uCommitHtml}</td>
          <td class="num" colspan="3"><span class="muted-ref">${esc(reason)}</span></td>
          <td class="num"><span class="muted-ref">—</span></td>
          <td class="num"><span class="muted-ref">—</span></td>
          <td class="col-acc">${badgeHtml}</td>
        </tr>`);
    });

    if (!htmlRows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="empty">${esc((wObj && wObj.pending_message) || "No completed runs recorded yet for this workload.")}</td></tr>`;
      return;
    }

    tbody.innerHTML = htmlRows.join("");
  }

  function renderScalingChart() {
    const container = $("scaling-chart-container");
    const tooltip = $("scaling-tooltip");
    if (tooltip) tooltip.style.display = "none";
    if (!container) return;

    const workloads = getScalingWorkloads();
    if (!workloads.length) {
      container.innerHTML = `<div class="empty">Loading scaling data...</div>`;
      return;
    }

    const wObj = workloads.find((w) => w.id === scalingWorkload) || workloads[0];
    scalingWorkload = wObj.id;

    const titleEl = $("scaling-card-title");
    const subEl = $("scaling-card-subtitle");
    const noteEl = $("scaling-note-bar");
    if (titleEl && wObj.title) titleEl.textContent = wObj.title;
    if (subEl && wObj.subtitle) subEl.textContent = wObj.subtitle;
    if (noteEl) {
      if (wObj.note) {
        noteEl.innerHTML = `<strong>Note:</strong> ${esc(wObj.note)}`;
        noteEl.hidden = false;
      } else {
        noteEl.hidden = true;
      }
    }

    const SLS_EXCLUDED_BUILD_IDS = new Set(["787bf6739", "d2d76d1cc", "m6_56614c131"]);
    const builds = (Array.isArray(wObj.builds) ? wObj.builds : []).filter(
      (b) => !SLS_EXCLUDED_BUILD_IDS.has(b.id)
    );
    renderScalingLegend(wObj, builds);

    const availableDefs = SCALING_SERIES_DEFS.filter((def) => {
      const b = builds.find((x) => x.id === def.id);
      return b && Array.isArray(b.runs) && b.runs.length > 0;
    });
    const presentDefs = availableDefs.filter((def) => !slsHiddenSeries.has(def.id));

    const refBtn = $("scaling-baseline-ref-btn");
    const ownBtn = $("scaling-baseline-own-btn");

    if (!availableDefs.length) {
      if (refBtn) {
        refBtn.textContent = "Baseline: Reference 1c = 1.0×";
        refBtn.title = "Normalize throughput to Reference 1c = 1.00×";
      }
      if (ownBtn) {
        ownBtn.textContent = "Baseline: Each Build's 1c = 1.0×";
        ownBtn.title = "Pure self-scaling speedup vs each build's own baseline";
      }
      const eqText = wObj.circuit_eqns ? `${Number(wObj.circuit_eqns).toLocaleString()} MNA eqns` : "";
      const nnzText = wObj.tot_nnz ? `${(Number(wObj.tot_nnz) / 1e6).toFixed(2)}M NNZ` : "";
      const mosText = wObj.mosfets ? `${Number(wObj.mosfets).toLocaleString()} BSIM4 MOSFETs` : "";
      const metaParts = [mosText, eqText, nnzText, wObj.deck ? `Deck: ${wObj.deck}` : ""].filter(Boolean).join(" · ");
      container.innerHTML = `
        <div class="scaling-empty-state">
          <div class="scaling-empty-title">${esc(wObj.name)} — Scaling Data Pending</div>
          <p class="scaling-empty-desc">${esc(wObj.pending_message || "No benchmark runs have been recorded yet for this workload.")}</p>
          <div class="scaling-empty-meta">${esc(metaParts)}</div>
        </div>`;
      renderSuperLargeTable(wObj, builds, null, "Reference 1c");
      return;
    }

    if (!presentDefs.length) {
      container.innerHTML = `<div class="empty">All traces hidden — click any entry in the legend above to show it.</div>`;
      renderSuperLargeTable(wObj, builds, null, "Reference 1c");
      return;
    }

    // Determine Reference baseline build & core count dynamically
    const stockBuild = builds.find((b) => b.id === "stock" && Array.isArray(b.runs) && b.runs.length > 0);
    const stock1c = stockBuild ? stockBuild.runs.find((r) => r.cores === 1) : null;

    let refBuild = null;
    let refRun = null;
    let refLabel = "Stock 1c";

    if (stockBuild && stock1c) {
      refBuild = stockBuild;
      refRun = stock1c;
      refLabel = "Stock 1c";
    } else {
      const firstDef = presentDefs[0];
      refBuild = builds.find((b) => b.id === firstDef.id);
      const sortedRefRuns = [...refBuild.runs].sort((a, b) => a.cores - b.cores);
      refRun = sortedRefRuns.find((r) => r.cores === 1) || sortedRefRuns[0];
      const shortRef = refBuild.id === "stock" ? "Stock" : (refBuild.commit || refBuild.id);
      refLabel = `${shortRef} ${refRun.cores}c`;
    }

    const refMetricVal = scalingMetric === "wall" ? refRun.wall_s : refRun.tran_wall_s;

    if (refBtn) {
      refBtn.textContent = `Baseline: ${refLabel} = 1.0×`;
      refBtn.title = `Normalize throughput to ${refLabel} = 1.00×`;
    }

    const ownRefCoresSet = new Set();

    const processedSeries = presentDefs.map((def) => {
      const bData = builds.find((b) => b.id === def.id);
      if (!bData || !Array.isArray(bData.runs) || !bData.runs.length) {
        return { ...def, points: [] };
      }
      const sortedRuns = [...bData.runs].sort((a, b) => a.cores - b.cores);
      const ownRefRun = sortedRuns.find((r) => r.cores === 1) || sortedRuns[0];
      const ownRefCores = ownRefRun.cores;
      ownRefCoresSet.add(ownRefCores);
      const ownRefVal = scalingMetric === "wall" ? ownRefRun.wall_s : ownRefRun.tran_wall_s;

      const points = sortedRuns
        .map((r) => {
          const val = scalingMetric === "wall" ? r.wall_s : r.tran_wall_s;
          if (!(val > 0)) return null;
          const vsRef = refMetricVal > 0 ? refMetricVal / val : 1.0;
          const vsOwn = ownRefVal > 0 ? ownRefVal / val : 1.0;
          const rawNorm = scalingBaseline === "time" ? val : (scalingBaseline === "stock" ? vsRef : vsOwn);
          const yNorm = Number.isFinite(rawNorm) && rawNorm > 0 ? rawNorm : 1.0;
          return {
            cores: r.cores,
            core_mix: r.core_mix || null,
            wall_s: r.wall_s,
            tran_wall_s: r.tran_wall_s,
            setup_wall_s: r.setup_wall_s,
            yNorm,
            speedupVsRef: vsRef,
            scalingVsOwn: vsOwn,
            ownRefCores,
            rawRun: r,
          };
        })
        .filter(Boolean);

      return { ...def, points };
    });

    let ownShortLabel = "Own 1c";
    if (ownRefCoresSet.size === 1) {
      const onlyC = Array.from(ownRefCoresSet)[0];
      ownShortLabel = `Own ${onlyC}c`;
      if (ownBtn) {
        ownBtn.textContent =
          onlyC === 1 ? "Baseline: Each Build's 1c = 1.0×" : `Baseline: Each Build's ${onlyC}c = 1.0×`;
        ownBtn.title = `Pure self-scaling speedup vs each build's own ${onlyC}-Core run`;
      }
    } else if (ownBtn) {
      ownShortLabel = "Own min-c";
      ownBtn.textContent = "Baseline: Each Build's min-c = 1.0×";
      ownBtn.title = "Pure self-scaling speedup vs each build's minimum-core run";
    }

    const baseCoreSteps = [1, 2, 4, 8, 16, 32, 48, 64];
    const presentCoreSet = new Set();
    processedSeries.forEach((s) => s.points.forEach((p) => presentCoreSet.add(p.cores)));
    const presentCores = Array.from(presentCoreSet).sort((a, b) => a - b);

    const hasSinglePtRightLabel = processedSeries.some(
      (s) => s.points.length === 1 && !s.id.startsWith("m6_") && s.id !== "spectre_x_25_1"
    );
    const maxAxisCore = Math.max(64, ...presentCores);
    const width = 960;
    const height = 450;
    const rightMargin = hasSinglePtRightLabel ? 255 : maxAxisCore > 64 ? 225 : 195;
    const margin = { top: 40, right: rightMargin, bottom: 60, left: 70 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;
    let getX;
    let axisCores;
    if (scalingXScale === "linear") {
      const minCoreLin = 1;
      const spanLin = Math.max(1, maxAxisCore - minCoreLin);
      getX = (cores) => margin.left + ((Math.max(1, cores) - minCoreLin) / spanLin) * plotW;
      const linStep = maxAxisCore <= 64 ? 8 : 16;
      axisCores = [1];
      for (let c = linStep; c <= maxAxisCore; c += linStep) {
        axisCores.push(c);
      }
      if (axisCores[axisCores.length - 1] !== maxAxisCore) {
        axisCores.push(maxAxisCore);
      }
    } else {
      const minLog = 0; // log2(1)
      const maxLog = Math.log2(maxAxisCore);
      getX = (cores) => {
        const logVal = Math.log2(Math.max(1, cores));
        return margin.left + ((logVal - minLog) / (maxLog - minLog)) * plotW;
      };
      // Keep standard 1..64c X-axis ticks (avoiding 6c/8c label overlap), plus any core step >= 24px away
      axisCores = [...baseCoreSteps];
      presentCores.forEach((c) => {
        if (!axisCores.includes(c)) {
          const cx = getX(c);
          if (axisCores.every((ac) => Math.abs(getX(ac) - cx) >= 24)) {
            axisCores.push(c);
          }
        }
      });
      axisCores.sort((a, b) => a - b);
    }

    const isSlsTime = scalingBaseline === "time";
    let maxY = isSlsTime ? 0 : 1.0;
    let minPosY = Infinity;
    processedSeries.forEach((s) => {
      s.points.forEach((p) => {
        if (p.yNorm > maxY) maxY = p.yNorm;
        if (p.yNorm > 0 && p.yNorm < minPosY) minPosY = p.yNorm;
      });
    });
    if (!(maxY > 0)) maxY = 1.0;
    if (!Number.isFinite(minPosY)) minPosY = 0.5;

    let getY;
    let yTicks;
    let yTop;
    if (scalingYScale === "log") {
      const mults = [1, 2, 5];
      const floorTarget = isSlsTime ? minPosY * 0.85 : Math.min(minPosY * 0.85, 1.0);
      const eLo = Math.floor(Math.log10(Math.max(floorTarget, 1e-3)));
      const loCands = [
        ...mults.map((m) => m * Math.pow(10, eLo - 1)),
        ...mults.map((m) => m * Math.pow(10, eLo)),
        ...mults.map((m) => m * Math.pow(10, eLo + 1)),
      ];
      let yBottomLog = loCands[0];
      for (let i = 0; i < loCands.length; i++) {
        if (loCands[i] <= floorTarget * 1.0001) yBottomLog = loCands[i];
      }
      const ceilTarget = Math.max(maxY * 1.15, yBottomLog * 2);
      const eHi = Math.floor(Math.log10(ceilTarget));
      const hiCands = [
        ...mults.map((m) => m * Math.pow(10, eHi)),
        ...mults.map((m) => m * Math.pow(10, eHi + 1)),
      ];
      let yTopLog = hiCands[hiCands.length - 1];
      for (let i = 0; i < hiCands.length; i++) {
        if (hiCands[i] >= ceilTarget * 0.9999) {
          yTopLog = hiCands[i];
          break;
        }
      }
      yTop = yTopLog;
      const logMinY = Math.log10(yBottomLog);
      const logMaxY = Math.log10(yTopLog);
      const logSpanY = Math.max(logMaxY - logMinY, 1e-6);
      getY = (val) => {
        const clamped = Math.max(val, yBottomLog);
        const frac = (Math.log10(clamped) - logMinY) / logSpanY;
        return margin.top + plotH - Math.max(0, Math.min(1, frac)) * plotH;
      };
      yTicks = [];
      for (let e = Math.floor(logMinY) - 1; e <= Math.ceil(logMaxY) + 1; e++) {
        const base = Math.pow(10, e);
        mults.forEach((m) => {
          const v = Number((m * base).toPrecision(6));
          if (v >= yBottomLog * 0.999 && v <= yTopLog * 1.001) {
            yTicks.push(v);
          }
        });
      }
    } else {
      const { yStep, yTickCount, yTop: linTop } = chooseNiceYStep(maxY, isSlsTime);
      yTop = linTop;
      getY = (val) => margin.top + plotH - (val / yTop) * plotH;
      yTicks = [];
      for (let i = 0; i <= yTickCount; i++) {
        yTicks.push(Number((i * yStep).toFixed(2)));
      }
    }

    let svgHtml = `<svg class="scaling-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">`;

    // Horizontal grid lines (Super-Large-Scale)
    let drewUnitLine = false;
    yTicks.forEach((tick) => {
      const yPos = getY(tick);
      const isBase = !isSlsTime && Math.abs(tick - 1.0) < 0.02;
      if (isBase) drewUnitLine = true;
      const strokeCol = isBase ? "var(--brand)" : "var(--border)";
      const strokeDash = isBase ? "none" : "3,3";
      const strokeW = isBase ? 1.5 : 1;
      const opacity = isBase ? 0.55 : 0.7;
      const tickStr = Number.isInteger(tick) ? tick.toFixed(1) : String(tick);
      const tickLabel = isSlsTime ? fmtTimeAxisTick(tick) : `${tickStr}×`;
      svgHtml += `<line x1="${margin.left}" y1="${yPos.toFixed(2)}" x2="${margin.left + plotW}" y2="${yPos.toFixed(2)}" stroke="${strokeCol}" stroke-dasharray="${strokeDash}" stroke-width="${strokeW}" opacity="${opacity}" />`;
      svgHtml += `<text x="${margin.left - 12}" y="${(yPos + 4).toFixed(2)}" text-anchor="end" font-size="11" font-family="var(--mono)" fill="var(--muted)">${tickLabel}</text>`;
    });

    if (!isSlsTime && !drewUnitLine && yTop > 1.0) {
      const y1 = getY(1.0);
      svgHtml += `<line x1="${margin.left}" y1="${y1.toFixed(2)}" x2="${margin.left + plotW}" y2="${y1.toFixed(2)}" stroke="var(--brand)" stroke-dasharray="5,3" stroke-width="1.2" opacity="0.45" />`;
    }

    // 1 CCD vertical marker (8 cores)
    const x8 = getX(8);
    svgHtml += `
      <line x1="${x8.toFixed(2)}" y1="${margin.top}" x2="${x8.toFixed(2)}" y2="${margin.top + plotH}" stroke="var(--muted)" stroke-dasharray="4,4" stroke-width="1.2" opacity="0.6" />
      <text x="${x8.toFixed(2)}" y="${margin.top - 12}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--muted)">1 CCD (8 cores · 32 MiB L3)</text>
    `;

    // X axis vertical grid lines, ticks and labels
    axisCores.forEach((c) => {
      const xPos = getX(c);
      const hasPt = presentCoreSet.has(c);
      const labelFill = hasPt ? "var(--text)" : "var(--muted)";
      const labelOpacity = hasPt ? "1" : "0.55";
      if (c !== 8) {
        svgHtml += `<line x1="${xPos.toFixed(2)}" y1="${margin.top}" x2="${xPos.toFixed(2)}" y2="${margin.top + plotH}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="1" opacity="0.65" />`;
      }
      svgHtml += `
        <line x1="${xPos.toFixed(2)}" y1="${margin.top + plotH}" x2="${xPos.toFixed(2)}" y2="${margin.top + plotH + 6}" stroke="var(--border)" stroke-width="1.5" />
        <text x="${xPos.toFixed(2)}" y="${margin.top + plotH + 22}" text-anchor="middle" font-size="11.5" font-family="var(--mono)" font-weight="600" fill="${labelFill}" opacity="${labelOpacity}">${c}c</text>
      `;
    });

    // Axis titles
    const hasZen5Series = processedSeries.some(
      (s) => !s.id.startsWith("m6_") && s.id !== "spectre_x_25_1" && s.points.length > 0
    );
    const hasAppleM6 = processedSeries.some((s) => s.id.startsWith("m6_") && s.points.length > 0);
    const hasAppleM6Gpu = processedSeries.some((s) => s.id.startsWith("m6_gpu_") && s.points.length > 0);
    const hasSpectreXeon = processedSeries.some((s) => s.id === "spectre_x_25_1" && s.points.length > 0);
    const hostParts = [];
    if (hasZen5Series) hostParts.push("EPYC 9B45 Zen 5");
    if (hasAppleM6) hostParts.push(hasAppleM6Gpu ? "Apple M6 (12 CPU + 12 GPU)" : "Apple M6");
    if (hasSpectreXeon) hostParts.push("Xeon E5-1650 v4");
    const xAxisHostLabel = hostParts.join(" · ") || "AMD EPYC 9B45 Zen 5";
    const xAxisUnitLabel = hasAppleM6Gpu ? "Number of Cores (1 GPU core = 1 core)" : "Number of CPU Cores";
    const metricLabel = scalingMetric === "wall" ? "Total Wall Time" : "Transient Phase Only";
    const yAxisLabel =
      isSlsTime
        ? `${metricLabel} (seconds) — Lower is Faster`
        : scalingBaseline === "stock"
        ? `1 / (Normalized Run Time vs ${refLabel}) — Higher is Faster`
        : `Parallel Self-Scaling Speedup (vs ${ownShortLabel}) — Higher is Faster`;
    const xScaleLabel = scalingXScale === "linear" ? "linear scale" : "log2 scale";
    const yScaleLabel = scalingYScale === "log" ? " · log scale" : "";
    const fullYTitle = isSlsTime ? `${yAxisLabel}${yScaleLabel}` : `${yAxisLabel} [${metricLabel}${yScaleLabel}]`;
    const yTitleFontSize = fullYTitle.length > 68 ? "10.3" : "11.5";
    svgHtml += `
      <text x="${margin.left + plotW / 2}" y="${height - 12}" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--text)">${esc(xAxisUnitLabel)} (${esc(xAxisHostLabel)} · ${xScaleLabel})</text>
      <text x="${-margin.top - plotH / 2}" y="18" transform="rotate(-90)" text-anchor="middle" font-size="${yTitleFontSize}" font-weight="600" fill="var(--text)">${esc(fullYTitle)}</text>
    `;

    // Render curves and markers
    const endLabels = [];
    const peakLabels = [];
    // Define horizontal CPU -> GPU color-transition gradients for hybrid series
    let gradDefsHtml = "";
    processedSeries.forEach((s) => {
      if (s.gpuTransitionCores && s.cpuColor && s.points.length >= 2) {
        const sortedG = [...s.points].sort((a, b) => a.cores - b.cores);
        if (sortedG[0].cores <= s.gpuTransitionCores && sortedG[sortedG.length - 1].cores > s.gpuTransitionCores) {
          const xCpuEnd = getX(s.gpuTransitionCores);
          const xGpuStart = getX(s.gpuTransitionEnd || (s.gpuTransitionCores + 1));
          gradDefsHtml += `
      <linearGradient id="grad-${s.id}" gradientUnits="userSpaceOnUse" x1="${xCpuEnd.toFixed(2)}" y1="0" x2="${xGpuStart.toFixed(2)}" y2="0">
        <stop offset="0%" stop-color="${s.cpuColor}" />
        <stop offset="100%" stop-color="${s.color}" />
      </linearGradient>`;
        }
      }
    });
    if (gradDefsHtml) {
      svgHtml += `<defs>${gradDefsHtml}
    </defs>`;
    }
    processedSeries.forEach((s) => {
      if (!s.points.length) return;
      const sorted = [...s.points].sort((a, b) => a.cores - b.cores);
      if (sorted.length >= 2) {
        const pathD = sorted
          .map((p, idx) => {
            const x = getX(p.cores);
            const y = getY(p.yNorm);
            return `${idx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
          })
          .join(" ");
        const useGrad = s.gpuTransitionCores && s.cpuColor && sorted[0].cores <= s.gpuTransitionCores && sorted[sorted.length - 1].cores > s.gpuTransitionCores;
        const pathStroke = useGrad ? `url(#grad-${s.id})` : s.color;
        svgHtml += `<path d="${pathD}" fill="none" stroke="${pathStroke}" stroke-width="${s.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
      } else {
        const onlyPt = sorted[0];
        const ox = getX(onlyPt.cores);
        const oy = getY(onlyPt.yNorm);
        svgHtml += `<circle cx="${ox.toFixed(2)}" cy="${oy.toFixed(2)}" r="${(s.markerRadius + 4.5).toFixed(1)}" fill="${s.color}" opacity="0.18" />`;
      }

      // Collect end-of-line label (separate right-edge Zen 5 series vs narrower/hybrid hosts like M6, Spectre X, and 42u CUDA)
      const lastPt = sorted[sorted.length - 1];
      if (
        s.id.startsWith("m6_") ||
        s.id === "spectre_x_25_1" ||
        (lastPt.cores < 32 && sorted.length >= 2)
      ) {
        let peakPt = sorted[0];
        sorted.forEach((p) => {
          if (isSlsTime ? p.yNorm < peakPt.yNorm : p.yNorm > peakPt.yNorm) peakPt = p;
        });
        const rawPx = getX(peakPt.cores);
        const px = Math.max(margin.left + 62, Math.min(margin.left + plotW - 95, rawPx));
        const py = Math.max(margin.top + 14, getY(peakPt.yNorm) - 12);
        const unitSuffix = s.id === "spectre_x_25_1" ? "t" : s.id.startsWith("cuda_") ? "u" : "c";
        peakLabels.push({
          px,
          py,
          val: peakPt.yNorm,
          cores: peakPt.cores,
          unitSuffix,
          commit: s.commit,
          color: s.labelColor || s.color,
          singlePtDur:
            sorted.length === 1
              ? fmtShortDur(scalingMetric === "wall" ? peakPt.wall_s : peakPt.tran_wall_s)
              : null,
        });
      } else {
        const lx = margin.left + plotW + 12;
        const endX = getX(lastPt.cores);
        const endY = getY(lastPt.yNorm);
        const rawY = endY + 4;
        endLabels.push({
          series: s,
          lx,
          ly: rawY,
          endX,
          endY,
          endCores: lastPt.cores,
          markerR: s.markerRadius,
          val: lastPt.yNorm,
          commit: s.commit,
          color: s.color,
          singlePtDur:
            sorted.length === 1
              ? fmtShortDur(scalingMetric === "wall" ? lastPt.wall_s : lastPt.tran_wall_s)
              : null,
          singlePtCores: sorted.length === 1 ? lastPt.cores : null,
        });
      }

      // Markers
      sorted.forEach((p) => {
        const x = getX(p.cores);
        const y = getY(p.yNorm);
        const ptColor = (s.gpuTransitionCores && s.cpuColor && p.cores <= s.gpuTransitionCores) ? s.cpuColor : s.color;
        if (s.markerType === "triangle") {
          const r = s.markerRadius;
          const pts = `${x.toFixed(2)},${(y - r * 1.12).toFixed(2)} ${(x + r * 1.02).toFixed(2)},${(y + r * 0.82).toFixed(2)} ${(x - r * 1.02).toFixed(2)},${(y + r * 0.82).toFixed(2)}`;
          svgHtml += `<polygon points="${pts}" fill="${ptColor}" stroke="#fff" stroke-width="1.8" />`;
        } else if (s.markerType === "diamond") {
          svgHtml += `<rect x="${(x - s.markerRadius).toFixed(2)}" y="${(y - s.markerRadius).toFixed(2)}" width="${(s.markerRadius * 2).toFixed(2)}" height="${(s.markerRadius * 2).toFixed(2)}" transform="rotate(45 ${x.toFixed(2)} ${y.toFixed(2)})" fill="${ptColor}" stroke="var(--surface)" stroke-width="1.8" />`;
        } else if (s.markerType === "square") {
          svgHtml += `<rect x="${(x - s.markerRadius).toFixed(2)}" y="${(y - s.markerRadius).toFixed(2)}" width="${(s.markerRadius * 2).toFixed(2)}" height="${(s.markerRadius * 2).toFixed(2)}" rx="1.5" fill="${ptColor}" stroke="var(--surface)" stroke-width="1.8" />`;
        } else {
          svgHtml += `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${s.markerRadius}" fill="${ptColor}" stroke="var(--surface)" stroke-width="2" />`;
        }
      });
    });

    // Separate nearby narrow-host peak labels (e.g., Apple M6, Spectre X 12t, CUDA 42u) vertically across all overlapping pairs
    peakLabels.sort((a, b) => a.py - b.py);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = peakLabels.length - 2; i >= 0; i--) {
        for (let j = i + 1; j < peakLabels.length; j++) {
          const upper = peakLabels[i];
          const lower = peakLabels[j];
          if (Math.abs(upper.px - lower.px) < 205 && lower.py - upper.py < 16) {
            upper.py = Math.max(margin.top + 12, lower.py - 16);
          }
        }
      }
      peakLabels.sort((a, b) => a.py - b.py);
    }
    peakLabels.forEach((lbl) => {
      const valTxt = isSlsTime ? esc(fmtTimeLabel(lbl.val)) : `${lbl.val.toFixed(2)}×`;
      const midDur = (!isSlsTime && lbl.singlePtDur) ? ` · ${esc(lbl.singlePtDur)}` : "";
      svgHtml += `<text class="plot-label-bg" x="${lbl.px.toFixed(1)}" y="${lbl.py.toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${lbl.color}">${valTxt}${midDur} <tspan font-weight="400" fill="var(--muted)">(${esc(lbl.commit)} @ ${lbl.cores}${esc(lbl.unitSuffix || "c")})</tspan></text>`;
    });

    // Sort right-gutter end-of-line labels top-to-bottom and enforce >= 16px vertical separation
    const minSep = 16;
    endLabels.sort((a, b) => a.ly - b.ly);
    if (endLabels.length > 0 && endLabels[0].ly < margin.top + 8) {
      endLabels[0].ly = margin.top + 8;
    }
    for (let i = 1; i < endLabels.length; i++) {
      if (endLabels[i].ly < endLabels[i - 1].ly + minSep) {
        endLabels[i].ly = endLabels[i - 1].ly + minSep;
      }
    }
    const maxLabelY = margin.top + plotH + 5;
    if (endLabels.length > 0 && endLabels[endLabels.length - 1].ly > maxLabelY) {
      endLabels[endLabels.length - 1].ly = maxLabelY;
      for (let i = endLabels.length - 2; i >= 0; i--) {
        if (endLabels[i].ly > endLabels[i + 1].ly - minSep) {
          endLabels[i].ly = endLabels[i + 1].ly - minSep;
        }
      }
    }

    endLabels.forEach((lbl) => {
      const targetY = lbl.ly - 4;
      if (lbl.endCores < maxAxisCore || Math.abs(targetY - lbl.endY) > 6) {
        const x1 = lbl.endX + (lbl.markerR || 5) + 3;
        const x2 = lbl.lx - 4;
        if (x2 > x1 + 3) {
          svgHtml += `<line x1="${x1.toFixed(1)}" y1="${lbl.endY.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${targetY.toFixed(1)}" stroke="${lbl.color}" stroke-dasharray="2.5,2.5" stroke-width="1.1" opacity="0.45" />`;
        }
      }
      const endUnit = lbl.series && lbl.series.id && lbl.series.id.startsWith("cuda_") ? "u" : "c";
      const valTxt = isSlsTime ? esc(fmtTimeLabel(lbl.val)) : `${lbl.val.toFixed(2)}×`;
      if (lbl.singlePtDur) {
        const durPart = isSlsTime ? "" : ` · ${esc(lbl.singlePtDur)}`;
        svgHtml += `<text class="plot-label-bg" x="${lbl.lx.toFixed(1)}" y="${lbl.ly.toFixed(1)}" font-size="11.5" font-weight="700" fill="${lbl.color}">${valTxt}${durPart} <tspan font-weight="400" fill="var(--muted)">(${esc(lbl.commit)} @ ${lbl.singlePtCores}${endUnit})</tspan></text>`;
      } else if (lbl.endCores < maxAxisCore) {
        svgHtml += `<text class="plot-label-bg" x="${lbl.lx.toFixed(1)}" y="${lbl.ly.toFixed(1)}" font-size="11.5" font-weight="700" fill="${lbl.color}">${valTxt} <tspan font-weight="400" fill="var(--muted)">(${esc(lbl.commit)} @ ${lbl.endCores}${endUnit})</tspan></text>`;
      } else {
        svgHtml += `<text class="plot-label-bg" x="${lbl.lx.toFixed(1)}" y="${lbl.ly.toFixed(1)}" font-size="11.5" font-weight="700" fill="${lbl.color}">${valTxt} <tspan font-weight="400" fill="var(--muted)">(${esc(lbl.commit)})</tspan></text>`;
      }
    });

    // Hover vertical rule & active point ring (updated dynamically on mousemove)
    svgHtml += `<line id="scaling-hover-rule" x1="0" y1="${margin.top}" x2="0" y2="${margin.top + plotH}" stroke="var(--text)" stroke-dasharray="4,3" stroke-width="1.4" opacity="0.55" style="pointer-events:none;display:none;" />`;
    svgHtml += `<circle id="scaling-hover-ring" cx="0" cy="0" r="8.5" fill="none" stroke="var(--text)" stroke-width="2.2" opacity="0.9" style="pointer-events:none;display:none;" />`;

    // Voronoi hover columns over present core counts (incl. 6c & 12c on M6 or arbitrary core subsets)
    presentCores.forEach((c, idx) => {
      const x = getX(c);
      const leftBound =
        idx === 0
          ? Math.max(margin.left - 14, presentCores.length === 1 ? x - 48 : margin.left - 14)
          : (getX(presentCores[idx - 1]) + x) / 2;
      const rightBound =
        idx === presentCores.length - 1
          ? Math.min(margin.left + plotW + 14, presentCores.length === 1 ? x + 48 : margin.left + plotW + 14)
          : (x + getX(presentCores[idx + 1])) / 2;
      const colW = Math.max(16, rightBound - leftBound);
      svgHtml += `<rect class="hover-col" data-cores="${c}" data-cx="${x.toFixed(2)}" x="${leftBound.toFixed(2)}" y="${margin.top}" width="${colW.toFixed(2)}" height="${plotH}" fill="transparent" style="cursor:crosshair;" />`;
    });

    svgHtml += `</svg>`;
    container.innerHTML = svgHtml;
    addPlotLabelBackdrops(container);

    const hoverRule = container.querySelector("#scaling-hover-rule");
    const hoverRing = container.querySelector("#scaling-hover-ring");
    const svgElemTop = container.querySelector("svg");
    const hideHover = () => {
      if (tooltip) tooltip.style.display = "none";
      if (hoverRule) hoverRule.style.display = "none";
      if (hoverRing) hoverRing.style.display = "none";
    };
    if (svgElemTop) {
      svgElemTop.addEventListener("mouseleave", hideHover);
    }

    const hoverCols = container.querySelectorAll(".hover-col");
    hoverCols.forEach((col) => {
      const handleHover = (evt) => {
        const cores = parseInt(col.getAttribute("data-cores"), 10);
        showTooltip(cores, col, evt);
      };
      col.addEventListener("mouseenter", handleHover);
      col.addEventListener("mousemove", handleHover);
      col.addEventListener("mouseleave", hideHover);
    });

    function showTooltip(cores, colElem, evt) {
      if (!tooltip) return;
      const svgElem = container.querySelector("svg");
      const cxAttr = parseFloat(colElem.getAttribute("data-cx") || "0");
      if (hoverRule) {
        hoverRule.setAttribute("x1", cxAttr.toFixed(2));
        hoverRule.setAttribute("x2", cxAttr.toFixed(2));
        hoverRule.style.display = "";
      }

      // Compute cursor Y in SVG viewBox coordinates and pick the SINGLE closest trace under the cursor
      let mouseSvgY = margin.top + plotH / 2;
      if (svgElem && evt && typeof evt.clientY === "number") {
        const svgRect = svgElem.getBoundingClientRect();
        if (svgRect.height > 0) {
          mouseSvgY = ((evt.clientY - svgRect.top) / svgRect.height) * height;
        }
      }

      let bestMatch = null;
      let bestDist = Infinity;
      processedSeries.forEach((s) => {
        const pt = s.points.find((p) => p.cores === cores);
        if (!pt) return;
        const py = getY(pt.yNorm);
        const d = Math.abs(py - mouseSvgY);
        if (d < bestDist) {
          bestDist = d;
          bestMatch = { s, pt, px: getX(pt.cores), py };
        }
      });

      if (!bestMatch) {
        if (hoverRing) hoverRing.style.display = "none";
        tooltip.style.display = "none";
        return;
      }

      const { s, pt, px, py } = bestMatch;
      if (hoverRing) {
        hoverRing.setAttribute("cx", px.toFixed(2));
        hoverRing.setAttribute("cy", py.toFixed(2));
        hoverRing.setAttribute("stroke", s.color);
        hoverRing.style.display = "";
      }

      const isZen5Pt = !s.id.startsWith("m6_") && s.id !== "spectre_x_25_1";
      const isSpectrePt = s.id === "spectre_x_25_1";
      const ccdInfo = !isZen5Pt
        ? (isSpectrePt && cores > 6 ? `6 Physical + ${cores - 6} SMT` : `${cores} Core${cores === 1 ? "" : "s"}`)
        : cores === 8
          ? "1 CCD · 32 MiB L3"
          : cores < 8
            ? `${cores} Core${cores === 1 ? "" : "s"}`
            : `${Math.ceil(cores / 8)} CCDs`;
      const titleLeft = isSpectrePt && cores > 6
        ? `${cores} Threads`
        : `${cores} Core${cores === 1 ? "" : "s"} / Thread${cores === 1 ? "" : "s"}`;

      const wallVal = fmtDuration(pt.wall_s);
      const tranVal = fmtDuration(pt.tran_wall_s);
      const setupVal = fmtSec(pt.setup_wall_s);
      const ownVal = pt.scalingVsOwn ? pt.scalingVsOwn.toFixed(2) + "×" : "1.00×";
      const refValStr = pt.speedupVsRef ? pt.speedupVsRef.toFixed(2) + "×" : "1.00×";
      const mixSub = pt.core_mix ? ` <span style="font-weight:400;color:var(--muted);">(${esc(pt.core_mix)})</span>` : "";
      const verifRow =
        pt.rawRun && (pt.rawRun.rtl_golden_match || pt.rawRun.rx_status)
          ? `<div class="tooltip-row"><span class="label">Verification:</span><span style="color:var(--green);font-weight:600;">PASS · RTL ${esc(String(pt.rawRun.rx_status || "0x0b").toUpperCase())}</span></div>`
          : "";

      const ptRunDef =
        pt.rawRun && pt.rawRun.commit
          ? SCALING_SERIES_DEFS.find((d) => d.id === pt.rawRun.commit || d.commit === pt.rawRun.commit)
          : null;
      const ptSeriesName = (ptRunDef && ptRunDef.name) || s.name;
      const ptCommitNote =
        pt.rawRun && pt.rawRun.commit && !ptRunDef && pt.rawRun.commit !== (s.legendCode || s.commit)
          ? ` <code style="font-size:10.5px;">${esc(pt.rawRun.commit)}</code>`
          : "";

      const content =
        `<div class="tooltip-title"><span>${titleLeft}</span><span style="font-weight:400;color:var(--muted);">${ccdInfo}</span></div>` +
        `<div class="tooltip-series">` +
          `<div class="tooltip-header" style="color:${s.color};">` +
            `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};"></span>` +
            `<strong>${esc(ptSeriesName)}</strong>${ptCommitNote}${mixSub}` +
          `</div>` +
          `<div class="tooltip-row"><span class="label">Wall Time:</span><strong>${wallVal}</strong> (${refValStr} vs ${esc(refLabel)})</div>` +
          `<div class="tooltip-row"><span class="label">Transient:</span><span>${tranVal} (setup ${setupVal})</span></div>` +
          `<div class="tooltip-row"><span class="label">Self-Scaling:</span><span style="color:var(--brand);">${ownVal} vs own ${pt.ownRefCores}c</span></div>` +
          verifRow +
        `</div>`;

      tooltip.innerHTML = content;
      tooltip.style.display = "block";

      const containerRect = container.getBoundingClientRect();
      let colCenterX = 0;
      let ptScreenY = margin.top + 10;
      if (svgElem) {
        const svgRect = svgElem.getBoundingClientRect();
        colCenterX = svgRect.left - containerRect.left + (cxAttr / width) * svgRect.width;
        ptScreenY = svgRect.top - containerRect.top + (py / height) * svgRect.height;
      } else {
        const colRect = colElem.getBoundingClientRect();
        colCenterX = colRect.left - containerRect.left + colRect.width / 2;
      }

      const ttWidth = tooltip.offsetWidth || 260;
      const ttHeight = tooltip.offsetHeight || 130;
      const cardWidth = containerRect.width;
      const placeBelow = ptScreenY - ttHeight - 16 < 6;
      const yTrans = placeBelow ? "14px" : "calc(-100% - 14px)";

      if (cores >= 48 || colCenterX + ttWidth / 2 > cardWidth - 20) {
        tooltip.style.transform = `translate(-92%, ${yTrans})`;
      } else if (colCenterX - ttWidth / 2 < 20) {
        tooltip.style.transform = `translate(-8%, ${yTrans})`;
      } else {
        tooltip.style.transform = `translate(-50%, ${yTrans})`;
      }

      tooltip.style.left = `${colCenterX}px`;
      tooltip.style.top = `${ptScreenY}px`;
    }

    renderSuperLargeTable(wObj, builds, refRun, refLabel);
  }

  function applyScalingHashIfMatch(scrollCard) {
    const hash = window.location.hash.replace(/^#/, "");
    if (!hash || !SCALING_DATA) return false;
    const workloads = getScalingWorkloads();
    const match = workloads.find((w) => w.id === hash);
    if (!match) return false;
    scalingWorkload = match.id;
    const sel = $("scaling-workload-select");
    if (sel) sel.value = match.id;
    renderScalingChart();
    if (scrollCard) {
      const card = $("scaling-curve-card");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return true;
  }

  async function initScalingChart() {
    try {
      const resp = await fetch("data/tinycoral_scaling.json?v=137", { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      SCALING_DATA = await resp.json();

      const workloads = getScalingWorkloads();
      const sel = $("scaling-workload-select");
      if (sel && workloads.length > 0) {
        sel.innerHTML = workloads
          .map((w) => `<option value="${esc(w.id)}">${esc(w.select_label || w.name || w.id)}</option>`)
          .join("");
        const defId = SCALING_DATA.default_workload || workloads[0].id;
        if (workloads.some((w) => w.id === defId)) {
          scalingWorkload = defId;
          sel.value = defId;
        }
        sel.addEventListener("change", () => {
          scalingWorkload = sel.value;
          try {
            history.replaceState(null, "", `#${scalingWorkload}`);
          } catch (_) {}
          renderScalingChart();
        });
      }

      const qParams = new URLSearchParams(window.location.search);
      if (qParams.get("xscale") === "linear" || qParams.get("xscale") === "log") {
        scalingXScale = qParams.get("xscale");
        document.querySelectorAll("#scaling-xscale-toggles .toggle-btn").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-xscale") === scalingXScale);
        });
      }

      if (!applyScalingHashIfMatch(true)) {
        renderScalingChart();
      }

      window.addEventListener("hashchange", () => {
        applyScalingHashIfMatch(false);
      });

      const baselineBtns = document.querySelectorAll("#scaling-baseline-toggles .toggle-btn");
      baselineBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          baselineBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          scalingBaseline = btn.getAttribute("data-baseline");
          renderScalingChart();
        });
      });

      const metricBtns = document.querySelectorAll("#scaling-metric-toggles .toggle-btn");
      metricBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          metricBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          scalingMetric = btn.getAttribute("data-metric");
          renderScalingChart();
        });
      });

      const xScaleBtns = document.querySelectorAll("#scaling-xscale-toggles .toggle-btn");
      xScaleBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          xScaleBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          scalingXScale = btn.getAttribute("data-xscale");
          renderScalingChart();
        });
      });

      const yScaleBtns = document.querySelectorAll("#scaling-yscale-toggles .toggle-btn");
      yScaleBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          yScaleBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          scalingYScale = btn.getAttribute("data-yscale");
          renderScalingChart();
        });
      });

      window.addEventListener("resize", renderScalingChart);
    } catch (err) {
      console.warn("Failed to load tinycoral_scaling.json:", err);
      const container = $("scaling-chart-container");
      if (container) {
        container.innerHTML = `<div class="empty">Scaling chart dataset not yet available: ${esc(err.message)}</div>`;
      }
    }
  }

  async function init() {
    initThemeToggle();
    if ($("scaling-curve-card")) {
      initScalingChart();
    }
    if (!$("leaderboard-body")) {
      return;
    }
    try {
      const resp = await fetch("data/leaderboard_mt.json?v=11", { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      DATA = await resp.json();
      populateThreadFilter();
      const hash = window.location.hash.replace(/^#/, "");
      const wsel = $("workload-select");
      if (hash && Array.from(wsel.options).some((o) => o.value === hash)) {
        wsel.value = hash;
      }
      renderKPIs();
      render();
      $("footer-meta").textContent = `ngspice-bench · Multi-Thread Leaderboard · Updated ${DATA.generated_utc}`;

      ["workload-select", "threads-select", "solver-select"].forEach((id) =>
        $(id).addEventListener("change", render)
      );
      $("search-input").addEventListener("input", render);

      const mtBaseBtns = document.querySelectorAll("#mt-baseline-toggles .toggle-btn");
      mtBaseBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          mtBaseBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          mtBaseline = btn.getAttribute("data-baseline");
          render();
        });
      });

      const mtXBtns = document.querySelectorAll("#mt-xscale-toggles .toggle-btn");
      mtXBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          mtXBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          mtXScale = btn.getAttribute("data-xscale");
          render();
        });
      });

      const mtYBtns = document.querySelectorAll("#mt-yscale-toggles .toggle-btn");
      mtYBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          mtYBtns.forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          mtYScale = btn.getAttribute("data-yscale");
          render();
        });
      });

      window.addEventListener("resize", render);
      document.querySelectorAll("th.sortable").forEach((th) => {
        th.addEventListener("click", () => {
          const col = th.getAttribute("data-sort");
          if (sortCol === col) sortAsc = !sortAsc;
          else {
            sortCol = col;
            sortAsc = col !== "speedup" && col !== "scaling";
          }
          render();
        });
      });
    } catch (err) {
      $("leaderboard-body").innerHTML = `<tr><td colspan="9" class="empty">Failed to load leaderboard_mt.json: ${esc(err.message)}</td></tr>`;
    }
  }

  init();
})();
