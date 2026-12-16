/*
 * runners.js -- Interactive Runner Details page (Core-to-Core 20x20 Latency Heatmap
 * and Per-Core CPU-to-GPU UMA Coherency / Launch Latency visualizations).
 */
(function () {
  "use strict";

  const DATA_URL = "data/runner_details.json?v=1";
  let DATA = null;
  let ACTIVE_RUNNER = null;
  let C2C_MODE = "half";      /* "half" (RTT/2 ns) | "rtt" (full RTT ns) */
  let C2G_MODE = "compare";   /* "compare" | "mapped" | "managed" | "launch" */

  const TIER_COLORS = {
    "C0-A725": "#0284c7",
    "C0-X925": "#ea580c",
    "C1-A725": "#0d9488",
    "C1-X925": "#16a34a",
    default: "#c4372f",
  };

  function $(id) {
    return typeof document !== "undefined" ? document.getElementById(id) : null;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(v, decimals) {
    if (v == null || !isFinite(Number(v))) return "—";
    return Number(v).toFixed(decimals == null ? 1 : decimals);
  }

  function tierKey(cluster, arch) {
    const cStr = String(cluster == null ? "" : cluster);
    const cPrefix = cStr.startsWith("C") ? cStr : `C${cStr}`;
    const aStr = String(arch || "");
    const aShort = /x925/i.test(aStr)
      ? "X925"
      : /a725/i.test(aStr)
      ? "A725"
      : aStr.replace(/^Cortex-/i, "");
    return `${cPrefix}-${aShort}`;
  }

  function tierColor(cluster, arch) {
    return TIER_COLORS[tierKey(cluster, arch)] || TIER_COLORS.default;
  }

  /* Smooth perceptual heatmap ramp: deep teal -> emerald -> warm gold -> amber -> coral/red */
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function heatColor(val, vmin, vmax) {
    const stops = [
      [0.0,  [13,  148, 136]], /* #0d9488 fast intra-cluster teal */
      [0.25, [34,  197,  94]], /* #22c55e bright green */
      [0.50, [250, 204,  21]], /* #facc15 warm gold */
      [0.75, [249, 115,  22]], /* #f97316 orange */
      [1.0,  [220,  38,  38]], /* #dc2626 high cross-cluster red */
    ];
    let t = vmax > vmin ? (val - vmin) / (vmax - vmin) : 0;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (t <= t1) {
        const u = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
        const r = Math.round(lerp(c0[0], c1[0], u));
        const g = Math.round(lerp(c0[1], c1[1], u));
        const b = Math.round(lerp(c0[2], c1[2], u));
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return {
          fill: `rgb(${r},${g},${b})`,
          text: lum > 0.58 ? "#1a1210" : "#ffffff",
        };
      }
    }
    return { fill: "rgb(220,38,38)", text: "#ffffff" };
  }

  function coreMeta(runner, cpuId) {
    const cores = (runner && runner.topology && runner.topology.cores) || [];
    const found = cores.find((c) => Number(c.id) === Number(cpuId));
    if (found) return found;
    const cl = cpuId < 10 ? 0 : 1;
    const isX = (cpuId % 10) >= 5;
    return {
      id: cpuId,
      arch: isX ? "Cortex-X925" : "Cortex-A725",
      codename: isX ? "Blackhawk" : "Chaberton",
      cluster: cl,
      l2_kib: isX ? 2048 : 512,
      l3_kib: cl === 0 ? 8192 : 16384,
      max_freq_mhz: isX ? 4004 : 2808,
    };
  }

  function computeGroupSpans(runner, n) {
    const spans = [];
    for (let i = 0; i < n; i++) {
      const m = coreMeta(runner, i);
      const tk = tierKey(m.cluster, m.arch);
      if (spans.length && spans[spans.length - 1].key === tk) {
        spans[spans.length - 1].end = i;
      } else {
        spans.push({
          key: tk,
          label: tk.replace("-", " · "),
          cluster: m.cluster,
          arch: m.arch,
          color: tierColor(m.cluster, m.arch),
          start: i,
          end: i,
        });
      }
    }
    return spans;
  }

  /* ---- Tooltip helpers ---- */
  function showTooltip(evt, html) {
    const tt = $("runner-tooltip");
    if (!tt) return;
    tt.innerHTML = html;
    tt.hidden = false;
    positionTooltip(evt);
  }

  function positionTooltip(evt) {
    const tt = $("runner-tooltip");
    if (!tt || tt.hidden || !evt) return;
    const pad = 14;
    const w = tt.offsetWidth || 260;
    const h = tt.offsetHeight || 110;
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + w + 8 > window.innerWidth) x = Math.max(8, evt.clientX - w - pad);
    if (y + h + 8 > window.innerHeight) y = Math.max(8, evt.clientY - h - pad);
    tt.style.left = `${x}px`;
    tt.style.top = `${y}px`;
  }

  function hideTooltip() {
    const tt = $("runner-tooltip");
    if (tt) tt.hidden = true;
  }

  /* ---- 1. KPI Cards & Hardware Topology / GPU Spec Cards ---- */
  function renderOverview(runner) {
    const c2c = runner.core_to_core || {};
    const c2g = runner.core_to_gpu || {};
    const domains = c2c.domain_summary || [];
    const perCore = c2g.per_core || [];

    /* Find fastest intra-cluster and overall cross-cluster medians */
    const intraDomains = domains.filter((d) => !/cross/i.test(d.domain || d.name || ""));
    const crossDomains = domains.filter((d) => /cross/i.test(d.domain || d.name || ""));
    let bestIntra = null;
    intraDomains.forEach((d) => {
      const med = Number(d.median_ns != null ? d.median_ns : d.median);
      if (isFinite(med) && (!bestIntra || med < bestIntra.med)) {
        bestIntra = { label: d.domain || d.name, med };
      }
    });
    let mainCross = null;
    if (crossDomains.length) {
      const allCross = crossDomains.find((d) => /all|overall|c0.*c1$/i.test(d.domain || d.name || "")) || crossDomains[0];
      mainCross = {
        label: allCross.domain || allCross.name,
        med: Number(allCross.median_ns != null ? allCross.median_ns : allCross.median),
      };
    }

    if ($("kpi-intra-val")) {
      $("kpi-intra-val").textContent = bestIntra ? `${fmtNum(bestIntra.med, 1)} ns` : "—";
      $("kpi-intra-sub").textContent = bestIntra ? `Fastest intra-cluster median (${bestIntra.label})` : "No data";
    }
    if ($("kpi-cross-val")) {
      $("kpi-cross-val").textContent = mainCross ? `${fmtNum(mainCross.med, 1)} ns` : "—";
      const ratio = bestIntra && mainCross && bestIntra.med > 0
        ? ` (${(mainCross.med / bestIntra.med).toFixed(2)}× vs intra)`
        : "";
      $("kpi-cross-sub").textContent = mainCross ? `${mainCross.label}${ratio}` : "No data";
    }

    /* Best CPU<->GPU ping-pong & launch latency */
    let bestMapped = null;
    let bestManaged = null;
    let bestLaunch = null;
    perCore.forEach((r) => {
      const mp = Number(r.pingpong_mapped_half_rtt_ns);
      const mg = Number(r.pingpong_managed_half_rtt_ns);
      const ln = Number(r.launch_sync_rtt_us);
      if (isFinite(mp) && mp > 0 && (!bestMapped || mp < bestMapped.val)) bestMapped = { val: mp, cpu: r.cpu, tier: tierKey(r.cluster, r.arch) };
      if (isFinite(mg) && mg > 0 && (!bestManaged || mg < bestManaged.val)) bestManaged = { val: mg, cpu: r.cpu, tier: tierKey(r.cluster, r.arch) };
      if (isFinite(ln) && ln > 0 && (!bestLaunch || ln < bestLaunch.val)) bestLaunch = { val: ln, cpu: r.cpu, tier: tierKey(r.cluster, r.arch) };
    });

    if ($("kpi-gpu-pp-val")) {
      const best =
        bestManaged && bestMapped
          ? (bestManaged.val <= bestMapped.val ? bestManaged : bestMapped)
          : (bestManaged || bestMapped);
      $("kpi-gpu-pp-val").textContent = best
        ? (best.val >= 1000 ? `${(best.val / 1000).toFixed(2)} µs` : `${fmtNum(best.val, 1)} ns`)
        : "—";
      const parts = [];
      if (bestManaged) parts.push(`Managed UM: ${fmtNum(bestManaged.val, 1)} ns (cpu${bestManaged.cpu} ${bestManaged.tier})`);
      if (bestMapped) parts.push(`Mapped ZC: ${fmtNum(bestMapped.val, 1)} ns`);
      $("kpi-gpu-pp-sub").textContent = parts.join(" · ") || "Persistent-kernel UMA ping-pong";
    }
    if ($("kpi-gpu-launch-val")) {
      $("kpi-gpu-launch-val").textContent = bestLaunch ? `${fmtNum(bestLaunch.val, 2)} µs` : "—";
      $("kpi-gpu-launch-sub").textContent = bestLaunch
        ? `Best empty kernel + StreamSync (cpu${bestLaunch.cpu} ${bestLaunch.tier})`
        : "Empty CUDA kernel launch + sync";
    }

    /* CPU Topology Card */
    const topo = runner.topology || {};
    const host = runner.host || {};
    const clusters = topo.clusters || [];
    const cpuBody = $("cpu-topo-body");
    if (cpuBody) {
      let html = `<div class="cluster-grid">`;
      clusters.forEach((cl) => {
        const l3Mib =
          cl.l3_mib != null
            ? `${cl.l3_mib} MiB L3`
            : cl.l3_kib != null
            ? `${(cl.l3_kib / 1024).toFixed(0)} MiB L3`
            : (cl.l3 || "");
        html += `<div class="cluster-box">
          <div class="cluster-box-hdr">
            <span class="cluster-box-title">${esc(cl.name || `Cluster ${cl.id}`)}</span>
            ${l3Mib ? `<span class="cluster-l3-pill">${esc(l3Mib)}</span>` : ""}
          </div>`;
        const groups = cl.groups || [];
        groups.forEach((g) => {
          const col = tierColor(cl.id != null ? cl.id : cl.name, g.arch);
          const freq = g.max_freq_mhz ? `${(g.max_freq_mhz / 1000).toFixed(2)} GHz` : "";
          const l2 = g.l2_kib ? (g.l2_kib >= 1024 ? `${(g.l2_kib / 1024).toFixed(0)}M L2` : `${g.l2_kib}K L2`) : "";
          const pipes = g.simd_pipes || "";
          const cpus = g.cpus ? `cpu${g.cpus}` : (g.cpu_range || "");
          html += `<div class="core-group-row">
            <span class="core-chip"><span class="core-dot" style="background:${col};"></span>${esc(g.count)}&times; ${esc(g.arch)}</span>
            <span style="font-family:var(--mono);font-size:11px;color:var(--muted);">${esc([cpus, freq, l2, pipes].filter(Boolean).join(" · "))}</span>
          </div>`;
        });
        html += `</div>`;
      });
      html += `</div>`;
      html += `<div class="spec-kv-grid">
        <div class="spec-kv"><span class="spec-kv-label">Processor / Platform</span><span class="spec-kv-val">${esc(runner.name || host.machine_model || "—")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Architecture / NUMA</span><span class="spec-kv-val">${esc(host.arch || "aarch64")} &middot; ${esc(runner.numa_desc || topo.numa_mode || "NPS1 (UMA)")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Memory</span><span class="spec-kv-val">${esc(host.memory || host.ram || "—")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">OS / Kernel</span><span class="spec-kv-val">${esc(host.os || host.kernel || "—")}</span></div>
      </div>`;
      if (Array.isArray(host.isa_features) && host.isa_features.length) {
        html += `<div class="badge-row">`;
        if (runner.platform_flag) html += `<span class="meta-badge ok">${esc(runner.platform_flag)}</span>`;
        host.isa_features.forEach((f) => {
          html += `<span class="meta-badge">${esc(f)}</span>`;
        });
        html += `</div>`;
      }
      cpuBody.innerHTML = html;
    }

    /* GPU Spec Card */
    const gpu = runner.gpu || {};
    const gpuBody = $("gpu-spec-body");
    if (gpuBody) {
      const smStr = gpu.sm_count != null
        ? `${gpu.sm_count} SMs` + (gpu.cuda_cores ? ` (${gpu.cuda_cores} cores)` : "")
        : "—";
      let html = `<div class="spec-kv-grid">
        <div class="spec-kv"><span class="spec-kv-label">GPU Model</span><span class="spec-kv-val">${esc(gpu.name || "—")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Compute Capability / SMs</span><span class="spec-kv-val">${esc(gpu.arch || "—")} &middot; ${esc(smStr)}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">GPU Clock / L2 Cache</span><span class="spec-kv-val">${gpu.clock_mhz ? `${esc(gpu.clock_mhz)} MHz` : "—"} &middot; ${gpu.l2_mib != null ? `${esc(gpu.l2_mib)} MiB L2` : "—"}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Memory / Bus</span><span class="spec-kv-val">${gpu.mem_gib != null ? `${fmtNum(gpu.mem_gib, 1)} GiB` : "—"} &middot; ${esc(gpu.bus || "UMA")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Driver / CUDA Toolkit</span><span class="spec-kv-val">Driver ${esc(gpu.driver || "—")} &middot; CUDA ${esc(gpu.cuda_version || "—")}</span></div>
        <div class="spec-kv"><span class="spec-kv-label">Compiler Stack</span><span class="spec-kv-val">${esc(host.compiler || "GCC 15.2.0 / NVCC 13.5")}</span></div>
      </div>`;
      html += `<div class="badge-row">`;
      if (gpu.integrated) html += `<span class="meta-badge ok">Integrated UMA (Zero-Copy)</span>`;
      if (gpu.concurrent_managed) html += `<span class="meta-badge ok">concurrentManagedAccess=1</span>`;
      if (gpu.can_map_host) html += `<span class="meta-badge ok">canMapHostMemory=1</span>`;
      if (gpu.peak_sustained_gemm) {
        const g = gpu.peak_sustained_gemm;
        if (g.tf32_tflops != null) html += `<span class="meta-badge">TF32: ${fmtNum(g.tf32_tflops, 1)} TFLOP/s</span>`;
        if (g.fp32_tflops != null) html += `<span class="meta-badge">FP32: ${fmtNum(g.fp32_tflops, 1)} TFLOP/s</span>`;
        if (g.ozaki_fp64_tflops != null) html += `<span class="meta-badge">Ozaki FP64: ${fmtNum(g.ozaki_fp64_tflops, 2)} TFLOP/s</span>`;
        if (g.fp64_tflops != null) html += `<span class="meta-badge">Native FP64: ${fmtNum(g.fp64_tflops, 2)} TFLOP/s</span>`;
      }
      html += `</div>`;
      gpuBody.innerHTML = html;
    }

    if ($("runner-generated-meta")) {
      const gen = (DATA && DATA.generated_at) ? `Measured ${DATA.generated_at}` : "";
      $("runner-generated-meta").textContent = gen;
    }
    if ($("meth-c2c-text") && c2c.notes) {
      $("meth-c2c-text").textContent = c2c.notes;
    }
    if ($("meth-c2g-text") && c2g.notes) {
      $("meth-c2g-text").textContent = c2g.notes;
    }
  }

  /* ---- 2. Interactive 20x20 Core-to-Core Latency Heatmap (SVG) ---- */
  function buildC2CHeatmapSVG(runner, mode) {
    const c2c = runner.core_to_core || {};
    const mat = c2c.matrix || [];
    const n = mat.length;
    if (!n) return `<p class="hint">No core-to-core latency matrix available.</p>`;

    const mult = mode === "rtt" ? 2.0 : 1.0;
    const spans = computeGroupSpans(runner, n);

    let vmin = Infinity;
    let vmax = -Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const raw = mat[i] && mat[i][j];
        if (raw == null || !isFinite(Number(raw))) continue;
        const v = Number(raw) * mult;
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }
    if (!isFinite(vmin)) { vmin = 0; vmax = 100; }

    const cell = 34;
    const padLeft = 106;
    const padTop = 76;
    const padRight = 24;
    const padBottom = 64;
    const gridW = n * cell;
    const gridH = n * cell;
    const svgW = padLeft + gridW + padRight;
    const svgH = padTop + gridH + padBottom;

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Core-to-Core Latency Heatmap (${n}x${n})">`;

    /* Group brackets on top & left */
    spans.forEach((sp) => {
      const x0 = padLeft + sp.start * cell + 2;
      const x1 = padLeft + (sp.end + 1) * cell - 2;
      const xm = (x0 + x1) / 2;
      svg += `<rect x="${x0}" y="12" width="${x1 - x0}" height="20" rx="5" fill="${sp.color}" fill-opacity="0.16" stroke="${sp.color}" stroke-width="1.2"/>`;
      svg += `<text x="${xm}" y="25.5" text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--sans)" fill="${sp.color}">${esc(sp.label)}</text>`;

      const y0 = padTop + sp.start * cell + 2;
      const y1 = padTop + (sp.end + 1) * cell - 2;
      const ym = (y0 + y1) / 2;
      svg += `<rect x="8" y="${y0}" width="54" height="${y1 - y0}" rx="5" fill="${sp.color}" fill-opacity="0.16" stroke="${sp.color}" stroke-width="1.2"/>`;
      svg += `<text x="35" y="${ym + 3.5}" text-anchor="middle" font-size="10" font-weight="700" font-family="var(--sans)" fill="${sp.color}">${esc(sp.key)}</text>`;
    });

    /* Column & Row CPU labels */
    for (let i = 0; i < n; i++) {
      const cx = padLeft + i * cell + cell / 2;
      const cy = padTop + i * cell + cell / 2;
      svg += `<text x="${cx}" y="${padTop - 10}" text-anchor="middle" font-size="10.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">c${i}</text>`;
      svg += `<text x="${padLeft - 8}" y="${cy + 3.8}" text-anchor="end" font-size="10.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">cpu${i}</text>`;
    }

    /* 400 Heatmap cells */
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = padLeft + j * cell;
        const y = padTop + i * cell;
        const raw = mat[i] ? mat[i][j] : null;
        if (i === j || raw == null || !isFinite(Number(raw))) {
          const diagTxt = (raw != null && isFinite(Number(raw))) ? fmtNum(Number(raw) * mult, 0) : "—";
          svg += `<rect x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" rx="3" fill="var(--surface-2)" stroke="var(--border)" stroke-width="0.6"/>`;
          svg += `<text x="${x + cell / 2}" y="${y + cell / 2 + 3.5}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" fill="var(--muted)">${diagTxt}</text>`;
        } else {
          const v = Number(raw) * mult;
          const c = heatColor(v, vmin, vmax);
          const lbl = v >= 100 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, "");
          svg += `<rect class="heatmap-cell" data-i="${i}" data-j="${j}" x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" rx="3" fill="${c.fill}"/>`;
          svg += `<text x="${x + cell / 2}" y="${y + cell / 2 + 3.5}" text-anchor="middle" font-size="9.8" font-family="var(--mono)" font-weight="700" fill="${c.text}" pointer-events="none">${lbl}</text>`;
        }
      }
    }

    /* Group / Cluster boundary dividers */
    for (let s = 1; s < spans.length; s++) {
      const idx = spans[s].start;
      const isClusterBoundary = spans[s].cluster !== spans[s - 1].cluster;
      const sw = isClusterBoundary ? 2.6 : 1.2;
      const dash = isClusterBoundary ? "" : ' stroke-dasharray="4,3"';
      const strokeCol = isClusterBoundary ? "var(--text)" : "var(--muted)";
      const gx = padLeft + idx * cell;
      const gy = padTop + idx * cell;
      svg += `<line x1="${gx}" y1="${padTop}" x2="${gx}" y2="${padTop + gridH}" stroke="${strokeCol}" stroke-width="${sw}"${dash} pointer-events="none"/>`;
      svg += `<line x1="${padLeft}" y1="${gy}" x2="${padLeft + gridW}" y2="${gy}" stroke="${strokeCol}" stroke-width="${sw}"${dash} pointer-events="none"/>`;
    }

    /* Outer border */
    svg += `<rect x="${padLeft}" y="${padTop}" width="${gridW}" height="${gridH}" fill="none" stroke="var(--border)" stroke-width="1.2" pointer-events="none"/>`;

    /* Continuous color scale legend bar */
    const legW = 280;
    const legH = 12;
    const legX = padLeft + (gridW - legW) / 2;
    const legY = padTop + gridH + 22;
    svg += `<defs><linearGradient id="c2c-grad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0d9488"/>
      <stop offset="25%" stop-color="#22c55e"/>
      <stop offset="50%" stop-color="#facc15"/>
      <stop offset="75%" stop-color="#f97316"/>
      <stop offset="100%" stop-color="#dc2626"/>
    </linearGradient></defs>`;
    svg += `<rect x="${legX}" y="${legY}" width="${legW}" height="${legH}" rx="4" fill="url(#c2c-grad)" stroke="var(--border)" stroke-width="0.8"/>`;
    const unitLbl = mode === "rtt" ? "ns RTT" : "ns one-way (RTT/2)";
    svg += `<text x="${legX - 8}" y="${legY + 10}" text-anchor="end" font-size="11" font-family="var(--mono)" font-weight="600" fill="var(--text)">${fmtNum(vmin, 1)} ns</text>`;
    svg += `<text x="${legX + legW / 2}" y="${legY + 28}" text-anchor="middle" font-size="11" font-family="var(--sans)" fill="var(--muted)">Faster &larr; ${unitLbl} &rarr; Slower (solid line = Cluster 0 / Cluster 1 boundary)</text>`;
    svg += `<text x="${legX + legW + 8}" y="${legY + 10}" text-anchor="start" font-size="11" font-family="var(--mono)" font-weight="600" fill="var(--text)">${fmtNum(vmax, 1)} ns</text>`;

    svg += `</svg>`;
    return svg;
  }

  function renderC2C(runner) {
    const wrap = $("c2c-heatmap-wrap");
    if (wrap) {
      wrap.innerHTML = buildC2CHeatmapSVG(runner, C2C_MODE);
      const cells = wrap.querySelectorAll(".heatmap-cell");
      const mat = (runner.core_to_core && runner.core_to_core.matrix) || [];
      cells.forEach((el) => {
        el.addEventListener("mouseenter", (evt) => {
          const i = Number(el.getAttribute("data-i"));
          const j = Number(el.getAttribute("data-j"));
          const mi = coreMeta(runner, i);
          const mj = coreMeta(runner, j);
          const half = Number(mat[i][j]);
          const rtt = half * 2.0;
          const sameCluster = mi.cluster === mj.cluster;
          const html = `
            <div class="tt-title">cpu${i} &harr; cpu${j}</div>
            <div class="tt-row"><span class="tt-muted">Source</span><span>C${mi.cluster} ${esc(mi.arch)}</span></div>
            <div class="tt-row"><span class="tt-muted">Target</span><span>C${mj.cluster} ${esc(mj.arch)}</span></div>
            <div class="tt-row"><span class="tt-muted">Domain</span><span>${sameCluster ? `Intra-Cluster (C${mi.cluster})` : "Cross-Cluster (C0&harr;C1)"}</span></div>
            <div class="tt-row"><span class="tt-muted">One-Way (RTT/2)</span><strong>${fmtNum(half, 1)} ns</strong></div>
            <div class="tt-row"><span class="tt-muted">Full RTT</span><span>${fmtNum(rtt, 1)} ns</span></div>`;
          showTooltip(evt, html);
        });
        el.addEventListener("mousemove", positionTooltip);
        el.addEventListener("mouseleave", hideTooltip);
      });
    }

    const tbody = $("c2c-domain-body");
    if (tbody) {
      const domains = (runner.core_to_core && runner.core_to_core.domain_summary) || [];
      const mult = C2C_MODE === "rtt" ? 2.0 : 1.0;
      tbody.innerHTML = domains
        .map((d) => {
          const minV = Number(d.min_ns != null ? d.min_ns : d.min) * mult;
          const medV = Number(d.median_ns != null ? d.median_ns : d.median) * mult;
          const maxV = Number(d.max_ns != null ? d.max_ns : d.max) * mult;
          const cnt = d.pairs != null ? d.pairs : (d.count != null ? d.count : "—");
          return `<tr>
            <td><strong>${esc(d.domain || d.name || "—")}</strong></td>
            <td class="num">${fmtNum(minV, 1)}</td>
            <td class="num"><strong>${fmtNum(medV, 1)}</strong></td>
            <td class="num">${fmtNum(maxV, 1)}</td>
            <td class="num">${esc(cnt)}</td>
          </tr>`;
        })
        .join("");
    }
  }

  /* ---- 3. Interactive Per-Core CPU-to-GPU Latency Chart & Tables ---- */
  function buildC2GChartSVG(runner, mode) {
    const c2g = runner.core_to_gpu || {};
    const rows = (c2g.per_core || []).slice().sort((a, b) => Number(a.cpu) - Number(b.cpu));
    const n = rows.length;
    if (!n) return `<p class="hint">No per-core CPU-to-GPU latency measurements available.</p>`;

    const spans = computeGroupSpans(runner, n);
    let maxVal = 0;
    rows.forEach((r) => {
      if (mode === "compare") {
        maxVal = Math.max(maxVal, Number(r.pingpong_mapped_half_rtt_ns) || 0, Number(r.pingpong_managed_half_rtt_ns) || 0);
      } else if (mode === "mapped") {
        maxVal = Math.max(maxVal, Number(r.pingpong_mapped_half_rtt_ns) || 0);
      } else if (mode === "managed") {
        maxVal = Math.max(maxVal, Number(r.pingpong_managed_half_rtt_ns) || 0);
      } else {
        maxVal = Math.max(maxVal, Number(r.launch_sync_rtt_us) || 0);
      }
    });
    if (!(maxVal > 0)) maxVal = 1;
    const yMax = maxVal * 1.18;

    const svgW = 960;
    const svgH = 360;
    const padLeft = 72;
    const padRight = 24;
    const padTop = 32;
    const padBottom = 74;
    const plotW = svgW - padLeft - padRight;
    const plotH = svgH - padTop - padBottom;
    const slotW = plotW / n;

    const unit = mode === "launch" ? "µs" : "ns";
    const yTitle =
      mode === "launch"
        ? "Kernel Launch + Sync RTT (µs)"
        : "CPU↔GPU Ping-Pong Half-RTT (ns)";

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Per-Core CPU-to-GPU Latency Chart">`;

    /* Horizontal gridlines */
    const nTicks = 5;
    for (let t = 0; t <= nTicks; t++) {
      const val = (yMax * t) / nTicks;
      const y = padTop + plotH - (val / yMax) * plotH;
      svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${t === 0 ? 1.2 : 0.8}" stroke-dasharray="${t === 0 ? "" : "3,3"}"/>`;
      const lbl = mode === "launch" ? val.toFixed(1) : Math.round(val).toString();
      svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${lbl} ${unit}</text>`;
    }

    /* Y-axis title */
    svg += `<text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" font-family="var(--sans)" fill="var(--muted)" transform="rotate(-90 16 ${padTop + plotH / 2})">${esc(yTitle)}</text>`;

    /* Cluster / tier dividers */
    for (let s = 1; s < spans.length; s++) {
      const idx = spans[s].start;
      const isCluster = spans[s].cluster !== spans[s - 1].cluster;
      const x = padLeft + idx * slotW;
      svg += `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${padTop + plotH}" stroke="${isCluster ? "var(--text)" : "var(--border)"}" stroke-width="${isCluster ? 1.8 : 1}" stroke-dasharray="${isCluster ? "5,3" : "3,3"}"/>`;
    }

    /* Bars */
    rows.forEach((r, idx) => {
      const col = tierColor(r.cluster, r.arch);
      const xSlot = padLeft + idx * slotW;
      if (mode === "compare") {
        const bw = Math.max(6, slotW * 0.36);
        const gap = 2;
        const x1 = xSlot + (slotW - (2 * bw + gap)) / 2;
        const x2 = x1 + bw + gap;
        const v1 = Number(r.pingpong_mapped_half_rtt_ns) || 0;
        const v2 = Number(r.pingpong_managed_half_rtt_ns) || 0;
        const h1 = (v1 / yMax) * plotH;
        const h2 = (v2 / yMax) * plotH;
        const y1 = padTop + plotH - h1;
        const y2 = padTop + plotH - h2;
        svg += `<rect class="gpu-bar" data-idx="${idx}" x="${x1.toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h1).toFixed(1)}" rx="2.5" fill="${col}"/>`;
        svg += `<rect class="gpu-bar" data-idx="${idx}" x="${x2.toFixed(1)}" y="${y2.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h2).toFixed(1)}" rx="2.5" fill="${col}" fill-opacity="0.42" stroke="${col}" stroke-width="1.2"/>`;
        const topY = Math.min(y1, y2) - 4;
        svg += `<text x="${(xSlot + slotW / 2).toFixed(1)}" y="${topY.toFixed(1)}" text-anchor="middle" font-size="8.8" font-family="var(--mono)" fill="var(--muted)">${Math.round(Math.min(v1, v2))}</text>`;
      } else {
        const bw = Math.max(10, slotW * 0.62);
        const bx = xSlot + (slotW - bw) / 2;
        const v =
          mode === "mapped"
            ? Number(r.pingpong_mapped_half_rtt_ns) || 0
            : mode === "managed"
            ? Number(r.pingpong_managed_half_rtt_ns) || 0
            : Number(r.launch_sync_rtt_us) || 0;
        const bh = (v / yMax) * plotH;
        const by = padTop + plotH - bh;
        const fillOp = mode === "managed" ? ' fill-opacity="0.72"' : "";
        svg += `<rect class="gpu-bar" data-idx="${idx}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" rx="3" fill="${col}"${fillOp}/>`;
        const lbl = mode === "launch" ? v.toFixed(1) : Math.round(v).toString();
        svg += `<text x="${(xSlot + slotW / 2).toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" font-weight="600" fill="var(--text)">${lbl}</text>`;
      }
      svg += `<text x="${(xSlot + slotW / 2).toFixed(1)}" y="${padTop + plotH + 16}" text-anchor="middle" font-size="10" font-family="var(--mono)" font-weight="600" fill="var(--muted)">c${r.cpu}</text>`;
    });

    /* Tier group brackets under X axis */
    spans.forEach((sp) => {
      const x0 = padLeft + sp.start * slotW + 3;
      const x1 = padLeft + (sp.end + 1) * slotW - 3;
      const xm = (x0 + x1) / 2;
      const by = padTop + plotH + 26;
      svg += `<rect x="${x0.toFixed(1)}" y="${by}" width="${(x1 - x0).toFixed(1)}" height="20" rx="5" fill="${sp.color}" fill-opacity="0.14" stroke="${sp.color}" stroke-width="1.1"/>`;
      svg += `<text x="${xm.toFixed(1)}" y="${by + 13.5}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--sans)" fill="${sp.color}">${esc(sp.label)}</text>`;
    });

    svg += `</svg>`;
    return svg;
  }

  function renderC2G(runner) {
    const c2g = runner.core_to_gpu || {};
    const rows = (c2g.per_core || []).slice().sort((a, b) => Number(a.cpu) - Number(b.cpu));

    /* Legend */
    const leg = $("c2g-legend");
    if (leg) {
      const spans = computeGroupSpans(runner, rows.length);
      let html = spans
        .map(
          (sp) =>
            `<span class="gpu-legend-item"><span class="gpu-legend-swatch" style="background:${sp.color};"></span>${esc(sp.label)}</span>`
        )
        .join("");
      if (C2G_MODE === "compare") {
        html += `<span style="margin-left:auto;font-family:var(--mono);font-size:11.5px;">Solid bar = Mapped Zero-Copy &middot; Light bar = Managed UMA</span>`;
      }
      leg.innerHTML = html;
    }

    const wrap = $("c2g-chart-wrap");
    if (wrap) {
      wrap.innerHTML = buildC2GChartSVG(runner, C2G_MODE);
      const bars = wrap.querySelectorAll(".gpu-bar");
      bars.forEach((el) => {
        el.addEventListener("mouseenter", (evt) => {
          const r = rows[Number(el.getAttribute("data-idx"))];
          if (!r) return;
          const tk = tierKey(r.cluster, r.arch);
          const html = `
            <div class="tt-title">cpu${r.cpu} (${esc(tk)}) &harr; GPU</div>
            <div class="tt-row"><span class="tt-muted">Mapped Half-RTT</span><strong>${fmtNum(r.pingpong_mapped_half_rtt_ns, 1)} ns</strong></div>
            <div class="tt-row"><span class="tt-muted">Mapped Full RTT</span><span>${fmtNum(r.pingpong_mapped_rtt_us, 3)} &micro;s</span></div>
            <div class="tt-row"><span class="tt-muted">Managed Half-RTT</span><strong>${fmtNum(r.pingpong_managed_half_rtt_ns, 1)} ns</strong></div>
            <div class="tt-row"><span class="tt-muted">Managed Full RTT</span><span>${fmtNum(r.pingpong_managed_rtt_us, 3)} &micro;s</span></div>
            <div class="tt-row"><span class="tt-muted">Launch + Sync RTT</span><strong>${fmtNum(r.launch_sync_rtt_us, 2)} &micro;s</strong></div>`;
          showTooltip(evt, html);
        });
        el.addEventListener("mousemove", positionTooltip);
        el.addEventListener("mouseleave", hideTooltip);
      });
    }

    /* Tier Summary Table */
    const tierBody = $("c2g-tier-body");
    if (tierBody) {
      const tiers = c2g.tier_summary || [];
      tierBody.innerHTML = tiers
        .map((t) => {
          const label = t.tier || tierKey(t.cluster, t.arch);
          const col = TIER_COLORS[label] || tierColor(t.cluster, t.arch);
          const cpuRange = Array.isArray(t.cpus) && t.cpus.length
            ? ` (cpu${t.cpus[0]}&ndash;${t.cpus[t.cpus.length - 1]})`
            : "";
          const mgMed = t.managed_half_rtt_median_ns != null ? t.managed_half_rtt_median_ns : t.pingpong_managed_half_rtt_ns;
          const mgRange = (t.managed_half_rtt_min_ns != null && t.managed_half_rtt_max_ns != null)
            ? `${fmtNum(t.managed_half_rtt_min_ns, 1)}&ndash;${fmtNum(t.managed_half_rtt_max_ns, 1)}`
            : "—";
          const mpMed = t.mapped_half_rtt_median_ns != null ? t.mapped_half_rtt_median_ns : t.pingpong_mapped_half_rtt_ns;
          const mpRange = (t.mapped_half_rtt_min_ns != null && t.mapped_half_rtt_max_ns != null)
            ? `${fmtNum(t.mapped_half_rtt_min_ns, 1)}&ndash;${fmtNum(t.mapped_half_rtt_max_ns, 1)}`
            : "—";
          const lnMed = t.launch_sync_median_us != null ? t.launch_sync_median_us : t.launch_sync_rtt_us;
          return `<tr>
            <td><span class="tier-pill"><span class="core-dot" style="background:${col};"></span>${esc(label)}${cpuRange}</span></td>
            <td class="num"><strong>${fmtNum(mgMed, 1)}</strong></td>
            <td class="num">${mgRange}</td>
            <td class="num"><strong>${fmtNum(mpMed, 1)}</strong></td>
            <td class="num">${mpRange}</td>
            <td class="num"><strong>${fmtNum(lnMed, 3)}</strong></td>
          </tr>`;
        })
        .join("");
    }

    /* Transfer Latency / Bandwidth Table */
    const xferBody = $("c2g-xfer-body");
    if (xferBody) {
      const xfers = c2g.transfer_bench || [];
      xferBody.innerHTML = xfers
        .map((x) => {
          const tier = x.tier || tierKey(x.cluster, x.arch);
          const col = TIER_COLORS[tier] || TIER_COLORS.default;
          const cpuTxt = x.cpu != null ? ` (cpu${x.cpu})` : "";
          return `<tr>
            <td><span class="tier-pill"><span class="core-dot" style="background:${col};"></span>${esc(tier)}${esc(cpuTxt)}</span></td>
            <td style="font-family:var(--mono);font-weight:600;">${esc(x.size_label || x.size || "—")}</td>
            <td class="num">${fmtNum(x.h2d_us, 2)}</td>
            <td class="num"><strong>${fmtNum(x.h2d_gbps, 2)}</strong></td>
            <td class="num">${fmtNum(x.d2h_us, 2)}</td>
            <td class="num"><strong>${fmtNum(x.d2h_gbps, 2)}</strong></td>
            <td class="num">${fmtNum(x.managed_rt_us, 2)}</td>
            <td class="num"><strong>${fmtNum(x.managed_eff_gbps, 2)}</strong></td>
          </tr>`;
        })
        .join("");
    }
  }

  function renderRunner(runner) {
    ACTIVE_RUNNER = runner;
    if (!runner) return;
    renderOverview(runner);
    renderC2C(runner);
    renderC2G(runner);
  }

  function setupControls() {
    const themeBtn = $("theme");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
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

    const sel = $("runner-select");
    if (sel) {
      sel.addEventListener("change", () => {
        if (!DATA || !Array.isArray(DATA.runners)) return;
        const r = DATA.runners.find((x) => x.id === sel.value) || DATA.runners[0];
        renderRunner(r);
      });
    }

    const c2cGrp = $("c2c-metric-toggles");
    if (c2cGrp) {
      c2cGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          C2C_MODE = btn.getAttribute("data-c2c-mode") || "half";
          c2cGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderC2C(ACTIVE_RUNNER);
        });
      });
    }

    const c2gGrp = $("c2g-metric-toggles");
    if (c2gGrp) {
      c2gGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          C2G_MODE = btn.getAttribute("data-c2g-mode") || "compare";
          c2gGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderC2G(ACTIVE_RUNNER);
        });
      });
    }
  }

  async function init() {
    setupControls();
    try {
      const resp = await fetch(DATA_URL, { cache: "no-cache" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      DATA = await resp.json();
      const runners = (DATA && DATA.runners) || [];
      const sel = $("runner-select");
      if (sel) {
        sel.innerHTML = runners
          .map((r) => `<option value="${esc(r.id)}">${esc(r.name || r.id)}</option>`)
          .join("");
      }
      if (runners.length) {
        renderRunner(runners[0]);
      }
    } catch (err) {
      const wrap = $("c2c-heatmap-wrap");
      if (wrap) wrap.innerHTML = `<p class="hint">Failed to load runner details (${esc(err.message)}).</p>`;
    }
  }

  /* Export pure SVG builders for headless gjs verification */
  if (typeof globalThis !== "undefined") {
    globalThis.NgspiceRunnerDetails = {
      buildC2CHeatmapSVG,
      buildC2GChartSVG,
    };
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }
})();
