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
    });
  }

  async function init() {
    initThemeToggle();
    try {
      const resp = await fetch("data/leaderboard_mt.json", { cache: "no-cache" });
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
