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

  function fmtSpeedup(v) {
    if (v == null || Number.isNaN(v)) return "—";
    return v.toFixed(2) + "×";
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
    return `<code class="commit-code commit-nongit">N/A</code>`;
  }

  function shortCpuName(cpu) {
    return String(cpu || "Unknown CPU")
      .replace(/\s+with\s+Radeon\s+Graphics$/i, "")
      .replace(/\s+Processor$/i, "")
      .replace(/\s+\d+-Core$/i, "")
      .trim();
  }

  function enabledOptFlagsLabel(build) {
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
        : `${d.sdm_bits_count} cyc MISMATCH`;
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
      $("kpi-hero-sub").textContent = `${shortCpuName(bestHero.host.cpu_model)} [${bestHero.num_threads}t] · ${bestHero.build.name} (${bestHero.solver.toUpperCase()})`;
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

  function renderBarChart(rows, workload) {
    const chart = $("bar-chart");
    $("chart-title").textContent = `Multi-Thread Wall Time — ${workload} (Lower is Faster)`;

    if (!rows.length) {
      chart.innerHTML = `<div class="empty">No matching multi-thread entries for the current filters.</div>`;
      return;
    }

    const visible = rows.slice(0, 14);
    const maxWall = Math.max(...visible.map((r) => r.m.wall || 0), 0.01);

    chart.innerHTML = visible
      .map(({ e, m }) => {
        const pct = Math.max(2, ((m.wall || 0) / maxWall) * 100);
        const cls = e.solver === "sparse" ? "sparse" : "klu-std";
        const cpuTier = `${shortCpuName(e.host.cpu_model)} · ${e.num_threads}t`;
        const line2 = `${enabledOptFlagsLabel(e.build)} · ${e.solver.toUpperCase()}`;
        const scaleHtml =
          m.scaling != null
            ? ` <span class="${scaleClass(m.scaling)}">[${fmtSpeedup(m.scaling)} vs 1t]</span>`
            : "";
        return `
          <div class="bar-row">
            <div class="bar-label" title="${esc(e.host.cpu_model)} [${e.num_threads}t] — ${esc(e.build.name)} (${e.solver})">
              <div class="bar-label-main">${esc(cpuTier)}</div>
              <div class="bar-label-sub">${esc(line2)}</div>
            </div>
            <div class="bar-track">
              <div class="bar-fill ${cls}" style="width:${pct.toFixed(1)}%"></div>
            </div>
            <div class="bar-metric">${fmtSec(m.wall)} <span style="color:var(--green)">(${fmtSpeedup(m.speedup)})</span>${scaleHtml}</div>
          </div>`;
      })
      .join("");
  }

  function renderDetailRow(e) {
    const ff = (e.build && e.build.feature_flags) || {};
    const optGen = ff.NGSPICE_OPT_GENERAL == null ? "n/a" : String(ff.NGSPICE_OPT_GENERAL);
    const optZen4 = ff.NGSPICE_OPT_ZEN4 == null ? "n/a" : String(ff.NGSPICE_OPT_ZEN4);
    const optApple = ff.NGSPICE_OPT_APPLE == null ? null : String(ff.NGSPICE_OPT_APPLE);
    const ffStr = `NGSPICE_OPT_GENERAL=${optGen}, NGSPICE_OPT_ZEN4=${optZen4}` + (optApple != null ? `, NGSPICE_OPT_APPLE=${optApple}` : "");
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
          acc = `${d.sdm_bits_count}/${d.sdm_bits_count} PDM bits (Δt ${d.sdm_pdm_max_dt_ps != null ? d.sdm_pdm_max_dt_ps.toFixed(1) + " ps" : "—"})`;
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
              <h4>Build &amp; Compile Flags</h4>
              <div class="kv-list">
                <div class="kv-k">Build Name</div><div class="kv-v">${esc(e.build.name)}</div>
                <div class="kv-k">Commit</div><div class="kv-v">${renderCommitBadge(e, true)}</div>
                <div class="kv-k">Repo / Ref</div><div class="kv-v">${repoHtml}${refHtml}</div>
                <div class="kv-k">Compiler</div><div class="kv-v">${esc(e.build.compiler || "—")}</div>
                <div class="kv-k">Feature Flags</div><div class="kv-v">${esc(ffStr)}</div>
                <div class="kv-k">./configure</div><div class="kv-v">${esc(e.build.configure_flags || "—")}</div>
                <div class="kv-k">CFLAGS</div><div class="kv-v">${esc(e.build.cflags || "—")}</div>
                <div class="kv-k">LDFLAGS</div><div class="kv-v">${esc(e.build.ldflags || "—")}</div>
                ${e.build.notes ? `<div class="kv-k">Notes</div><div class="kv-v">${esc(e.build.notes)}</div>` : ""}
              </div>
            </div>
            <div class="detail-box">
              <h4>Processor, Threading &amp; Host</h4>
              <div class="kv-list">
                <div class="kv-k">CPU Model</div><div class="kv-v">${esc(e.host.cpu_model)}</div>
                ${e.host.platform ? `<div class="kv-k">Platform</div><div class="kv-v">${esc(e.host.platform)}</div>` : ""}
                <div class="kv-k">Threads</div><div class="kv-v">${e.num_threads} OpenMP threads (<code>OMP_PROC_BIND=close</code>, <code>OMP_PLACES=cores</code>)</div>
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
        const ff = (e.build && e.build.feature_flags) || {};
        const pills = [];
        if (ff.NGSPICE_OPT_GENERAL === 1) pills.push(`<span class="pill pill-opt">OPT_GENERAL</span>`);
        if (ff.NGSPICE_OPT_ZEN4 === 1) pills.push(`<span class="pill pill-opt">OPT_ZEN4</span>`);
        if (ff.NGSPICE_OPT_APPLE === 1) pills.push(`<span class="pill pill-opt">OPT_APPLE</span>`);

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
            <td><span class="pill pill-solver">${esc(e.solver)}</span></td>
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
  let scalingBaseline = "stock";
  let scalingMetric = "wall";

  function renderScalingChart() {
    const container = $("scaling-chart-container");
    if (!container) return;
    if (!SCALING_DATA || !SCALING_DATA.builds) {
      container.innerHTML = `<div class="empty">Loading scaling data...</div>`;
      return;
    }

    const builds = SCALING_DATA.builds;
    const stockBuild = builds.find((b) => b.id === "stock");
    const stock1c = stockBuild ? stockBuild.runs.find((r) => r.cores === 1) : null;
    const stock1cVal = stock1c ? (scalingMetric === "wall" ? stock1c.wall_s : stock1c.tran_wall_s) : 831.91;

    const seriesDefs = [
      {
        id: "stock",
        name: "Stock ngspice-47",
        commit: "a80f6e3e9",
        commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/a80f6e3e9",
        color: "#64748b",
        strokeWidth: 2.3,
        markerType: "circle",
        markerRadius: 4.2,
      },
      {
        id: "787bf6739",
        name: "opt/zen4-transient (787bf6739)",
        commit: "787bf6739",
        commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/787bf6739",
        color: "#f59e0b",
        strokeWidth: 2.4,
        markerType: "diamond",
        markerRadius: 4.8,
      },
      {
        id: "ca8271f90",
        name: "opt/zen4-transient (ca8271f90 · Parallel KLU)",
        commit: "ca8271f90",
        commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/ca8271f901ad6c0682e4085ec61ca2bb3b037b89",
        color: "#8b5cf6",
        strokeWidth: 2.8,
        markerType: "square",
        markerRadius: 4.6,
      },
      {
        id: "765aacb74",
        name: "opt/zen4-transient (765aacb74 · Full Parallel Loop)",
        commit: "765aacb74",
        commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/765aacb743a8d425c4b99a71340b7d706daa43b8",
        color: "#d9423a",
        strokeWidth: 3.6,
        markerType: "circle",
        markerRadius: 6,
      },
      {
        id: "m6_56614c131",
        name: "Apple M6 · opt/apple-silicon (56614c131)",
        commit: "M6 56614c131",
        commitUrl: "https://github.com/AL-255/ngspice-sf-mirror/commit/56614c131",
        color: "#0ea5e9",
        strokeWidth: 3.2,
        markerType: "diamond",
        markerRadius: 5.5,
      },
    ];

    const coreSteps = [1, 2, 4, 8, 16, 32, 48, 64];
    const hoverCoreSteps = [1, 2, 4, 6, 8, 12, 16, 32, 48, 64];

    const processedSeries = seriesDefs.map((def) => {
      const bData = builds.find((b) => b.id === def.id);
      if (!bData) return { ...def, points: [] };
      const own1c = bData.runs.find((r) => r.cores === 1);
      const own1cVal = own1c ? (scalingMetric === "wall" ? own1c.wall_s : own1c.tran_wall_s) : null;

      const points = bData.runs.map((r) => {
        const val = scalingMetric === "wall" ? r.wall_s : r.tran_wall_s;
        let yNorm = 0;
        if (scalingBaseline === "stock") {
          yNorm = stock1cVal && val ? stock1cVal / val : 0;
        } else {
          yNorm = own1cVal && val ? own1cVal / val : 0;
        }
        return {
          cores: r.cores,
          wall_s: r.wall_s,
          tran_wall_s: r.tran_wall_s,
          setup_wall_s: r.setup_wall_s,
          yNorm: yNorm,
          speedupVsStock1c: stock1c ? (scalingMetric === "wall" ? stock1c.wall_s / r.wall_s : stock1c.tran_wall_s / r.tran_wall_s) : null,
          scalingVsOwn1c: own1cVal && val ? own1cVal / val : null,
        };
      });
      return { ...def, points };
    });

    const width = 960;
    const height = 450;
    const margin = { top: 40, right: 195, bottom: 60, left: 70 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const minLog = 0; // log2(1)
    const maxLog = 6; // log2(64)
    const getX = (cores) => {
      const logVal = Math.log2(cores);
      return margin.left + ((logVal - minLog) / (maxLog - minLog)) * plotW;
    };

    let maxY = 1.0;
    processedSeries.forEach((s) => {
      s.points.forEach((p) => {
        if (p.yNorm > maxY) maxY = p.yNorm;
      });
    });
    const yTop = Math.max(2, Math.ceil((maxY * 1.12) / 2) * 2);
    const getY = (val) => margin.top + plotH - (val / yTop) * plotH;

    const yTickCount = 6;
    const yStep = yTop / yTickCount;
    const yTicks = [];
    for (let i = 0; i <= yTickCount; i++) {
      yTicks.push(Number((i * yStep).toFixed(1)));
    }

    let svgHtml = `<svg class="scaling-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">`;

    // Horizontal grid lines
    yTicks.forEach((tick) => {
      const yPos = getY(tick);
      const isBase = Math.abs(tick - 1.0) < 0.05 && scalingBaseline === "stock";
      const strokeCol = isBase ? "var(--brand)" : "var(--border)";
      const strokeDash = isBase ? "none" : "3,3";
      const strokeW = isBase ? 1.5 : 1;
      const opacity = isBase ? 0.6 : 0.7;
      svgHtml += `<line x1="${margin.left}" y1="${yPos}" x2="${margin.left + plotW}" y2="${yPos}" stroke="${strokeCol}" stroke-dasharray="${strokeDash}" stroke-width="${strokeW}" opacity="${opacity}" />`;
      svgHtml += `<text x="${margin.left - 12}" y="${yPos + 4}" text-anchor="end" font-size="11" font-family="var(--mono)" fill="var(--muted)">${tick.toFixed(1)}×</text>`;
    });

    // 1 CCD vertical marker (8 cores)
    const x8 = getX(8);
    svgHtml += `
      <line x1="${x8}" y1="${margin.top}" x2="${x8}" y2="${margin.top + plotH}" stroke="var(--muted)" stroke-dasharray="4,4" stroke-width="1.2" opacity="0.6" />
      <text x="${x8}" y="${margin.top - 12}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--muted)">1 CCD (8 cores · 32 MiB L3)</text>
    `;

    // X axis ticks and labels
    coreSteps.forEach((c) => {
      const xPos = getX(c);
      svgHtml += `
        <line x1="${xPos}" y1="${margin.top + plotH}" x2="${xPos}" y2="${margin.top + plotH + 6}" stroke="var(--border)" stroke-width="1.5" />
        <text x="${xPos}" y="${margin.top + plotH + 22}" text-anchor="middle" font-size="11.5" font-family="var(--mono)" font-weight="600" fill="var(--text)">${c}c</text>
      `;
    });

    // Axis titles
    const yAxisLabel = scalingBaseline === "stock"
      ? "1 / (Normalized Run Time vs Stock 1c) — Higher is Faster"
      : "Parallel Self-Scaling Speedup (vs Own 1c) — Higher is Faster";
    const metricLabel = scalingMetric === "wall" ? "Total Wall Time" : "Transient Phase Only";
    svgHtml += `
      <text x="${margin.left + plotW / 2}" y="${height - 12}" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--text)">Number of CPU Cores (EPYC 9B45 Zen 5 &amp; Apple M6 · log2 scale)</text>
      <text x="${-margin.top - plotH / 2}" y="18" transform="rotate(-90)" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text)">${yAxisLabel} [${metricLabel}]</text>
    `;

    // Render curves and markers
    const endLabels = [];
    processedSeries.forEach((s) => {
      if (!s.points.length) return;
      const sorted = [...s.points].sort((a, b) => a.cores - b.cores);
      const pathD = sorted
        .map((p, idx) => {
          const x = getX(p.cores);
          const y = getY(p.yNorm);
          return `${idx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
        })
        .join(" ");

      svgHtml += `<path d="${pathD}" fill="none" stroke="${s.color}" stroke-width="${s.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;

      // Collect end-of-line label (separate right-edge vs mid-plot labels)
      const lastPt = sorted[sorted.length - 1];
      if (lastPt.cores < 48) {
        // Place peak annotation directly above the peak point for narrower core-count hosts (e.g. Apple M6 12c)
        let peakPt = sorted[0];
        sorted.forEach((p) => { if (p.yNorm > peakPt.yNorm) peakPt = p; });
        const px = getX(peakPt.cores);
        const py = Math.max(margin.top + 14, getY(peakPt.yNorm) - 12);
        svgHtml += `<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${s.color}">${peakPt.yNorm.toFixed(2)}× <tspan font-weight="400" fill="var(--muted)">(${s.commit} @ ${peakPt.cores}c)</tspan></text>`;
      } else {
        const lx = getX(lastPt.cores) + 12;
        const rawY = getY(lastPt.yNorm) + 4;
        endLabels.push({
          series: s,
          lx,
          ly: rawY,
          val: lastPt.yNorm,
          commit: s.commit,
          color: s.color,
        });
      }

      // Markers
      sorted.forEach((p) => {
        const x = getX(p.cores);
        const y = getY(p.yNorm);
        if (s.markerType === "diamond") {
          svgHtml += `<rect x="${(x - s.markerRadius).toFixed(2)}" y="${(y - s.markerRadius).toFixed(2)}" width="${(s.markerRadius * 2).toFixed(2)}" height="${(s.markerRadius * 2).toFixed(2)}" transform="rotate(45 ${x.toFixed(2)} ${y.toFixed(2)})" fill="${s.color}" stroke="var(--surface)" stroke-width="1.8" />`;
        } else if (s.markerType === "square") {
          svgHtml += `<rect x="${(x - s.markerRadius).toFixed(2)}" y="${(y - s.markerRadius).toFixed(2)}" width="${(s.markerRadius * 2).toFixed(2)}" height="${(s.markerRadius * 2).toFixed(2)}" rx="1.5" fill="${s.color}" stroke="var(--surface)" stroke-width="1.8" />`;
        } else {
          svgHtml += `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${s.markerRadius}" fill="${s.color}" stroke="var(--surface)" stroke-width="2" />`;
        }
      });
    });

    // Sort end-of-line labels top-to-bottom and enforce >= 16px vertical separation across all 4 series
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
    // Guard against exceeding bottom plot area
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
      svgHtml += `<text x="${lbl.lx}" y="${lbl.ly.toFixed(1)}" font-size="11.5" font-weight="700" fill="${lbl.color}">${lbl.val.toFixed(2)}× <tspan font-weight="400" fill="var(--muted)">(${lbl.commit})</tspan></text>`;
    });

    // Hover columns for tooltip (Voronoi boundaries across all plotted core counts incl. 6c & 12c)
    hoverCoreSteps.forEach((c, idx) => {
      const x = getX(c);
      const xLeft = idx === 0 ? margin.left - 12 : (getX(hoverCoreSteps[idx - 1]) + x) / 2;
      const xRight = idx === hoverCoreSteps.length - 1 ? margin.left + plotW + 12 : (x + getX(hoverCoreSteps[idx + 1])) / 2;
      svgHtml += `<rect class="hover-col" data-cores="${c}" x="${xLeft.toFixed(2)}" y="${margin.top}" width="${(xRight - xLeft).toFixed(2)}" height="${plotH}" fill="transparent" style="cursor:crosshair;" />`;
    });

    svgHtml += `</svg>`;
    container.innerHTML = svgHtml;

    const tooltip = $("scaling-tooltip");
    const hoverCols = container.querySelectorAll(".hover-col");
    hoverCols.forEach((col) => {
      const handleHover = () => {
        const cores = parseInt(col.getAttribute("data-cores"), 10);
        showTooltip(cores, col);
      };
      col.addEventListener("mouseenter", handleHover);
      col.addEventListener("mousemove", handleHover);
      col.addEventListener("mouseleave", () => {
        if (tooltip) tooltip.style.display = "none";
      });
    });

    function showTooltip(cores, colElem) {
      if (!tooltip) return;
      const ccdInfo = cores === 8 ? "1 CCD · 32 MiB L3" : cores < 8 ? `${cores} Cores` : `${Math.ceil(cores / 8)} CCDs`;
      let content = `<div class="tooltip-title"><span>${cores} Physical Cores</span><span style="font-weight:400;color:var(--muted);">${ccdInfo}</span></div>`;

      processedSeries.forEach((s) => {
        const pt = s.points.find((p) => p.cores === cores);
        if (!pt) return;
        const wallVal = fmtSec(pt.wall_s);
        const tranVal = fmtSec(pt.tran_wall_s);
        const setupVal = fmtSec(pt.setup_wall_s);
        const ownVal = pt.scalingVsOwn1c ? pt.scalingVsOwn1c.toFixed(2) + "×" : "1.00×";
        const stockVal = pt.speedupVsStock1c ? pt.speedupVsStock1c.toFixed(2) + "×" : "1.00×";

        content += `
          <div class="tooltip-series">
            <div class="tooltip-header" style="color:${s.color};">
              <span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};"></span>
              <strong>${esc(s.name)}</strong>
            </div>
            <div class="tooltip-row"><span class="label">Wall Time:</span><strong>${wallVal}</strong> (${stockVal} vs Stock 1c)</div>
            <div class="tooltip-row"><span class="label">Transient:</span><span>${tranVal} (setup ${setupVal})</span></div>
            <div class="tooltip-row"><span class="label">Self-Scaling:</span><span style="color:var(--brand);">${ownVal} vs own 1c</span></div>
          </div>`;
      });

      tooltip.innerHTML = content;
      tooltip.style.display = "block";

      const containerRect = container.getBoundingClientRect();
      const colRect = colElem.getBoundingClientRect();
      const colCenterX = colRect.left - containerRect.left + colRect.width / 2;
      const top = margin.top + 10;

      // Clamp / flip tooltip horizontally if near right or left border
      const ttWidth = tooltip.offsetWidth || 260;
      const cardWidth = containerRect.width;

      if (cores >= 48 || colCenterX + ttWidth / 2 > cardWidth - 20) {
        tooltip.style.transform = "translate(-92%, -100%)";
      } else if (colCenterX - ttWidth / 2 < 20) {
        tooltip.style.transform = "translate(-8%, -100%)";
      } else {
        tooltip.style.transform = "translate(-50%, -100%)";
      }

      tooltip.style.left = `${colCenterX}px`;
      tooltip.style.top = `${top}px`;
    }
  }

  async function initScalingChart() {
    try {
      const resp = await fetch("data/tinycoral_scaling.json?v=5", { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      SCALING_DATA = await resp.json();
      renderScalingChart();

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
    initScalingChart();
    try {
      const resp = await fetch("data/leaderboard_mt.json?v=3", { cache: "no-cache" });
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
