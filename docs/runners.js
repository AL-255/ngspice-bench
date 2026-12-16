/*
 * runners.js -- Interactive Runner Details page (Core-to-Core 20x20 Latency Heatmap
 * and Per-Core CPU-to-GPU UMA Coherency / Launch Latency visualizations).
 */
(function () {
  "use strict";

  const DATA_URL = "data/runner_details.json?v=3";
  let DATA = null;
  let ACTIVE_RUNNER = null;
  let C2C_MODE = "half";       /* "half" (RTT/2 ns) | "rtt" (full RTT ns) */
  let C2G_MODE = "compare";    /* "compare" | "mapped" | "managed" | "launch" */
  let BW_C2G_MODE = "sweep";   /* "sweep" | "percore" */
  let BW_HIER_OP = "triad";    /* "triad" | "read" | "copy" | "write" */
  let BW_HIER_YSCALE = "log";  /* "log" | "linear" */
  let BW_SCALE_OP = "read";    /* "read" | "triad" | "copy" | "write" */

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

  function heatColor(val, vmin, vmax, invert) {
    const stops = [
      [0.0,  [13,  148, 136]], /* #0d9488 fastest teal */
      [0.25, [34,  197,  94]], /* #22c55e bright green */
      [0.50, [250, 204,  21]], /* #facc15 warm gold */
      [0.75, [249, 115,  22]], /* #f97316 orange */
      [1.0,  [220,  38,  38]], /* #dc2626 slowest red */
    ];
    let t = vmax > vmin ? (val - vmin) / (vmax - vmin) : 0;
    if (invert) t = 1 - t;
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

    /* Bandwidth KPIs (strictly Pure LPDDR5X DRAM from pure_dram_summary) */
    const bw = runner.bandwidth || {};
    const pds = bw.pure_dram_summary || null;
    const dramScale = (pds && pds.cpu) || (bw.core_to_memory && bw.core_to_memory.dram_scaling) || [];
    const devDram = (pds && pds.gpu && pds.gpu.device) || ((bw.gpu_to_memory && bw.gpu_to_memory.device) || []).slice(-1)[0];
    const manDram = (pds && pds.gpu && pds.gpu.managed) || ((bw.gpu_to_memory && bw.gpu_to_memory.managed) || []).slice(-1)[0];
    if ($("kpi-cpu-bw-val")) {
      let peakCpu = null;
      dramScale.forEach((d) => {
        const bestOp = Math.max(Number(d.copy_gbs) || 0, Number(d.read_gbs) || 0, Number(d.triad_gbs) || 0);
        if (!peakCpu || bestOp > peakCpu.val) peakCpu = { val: bestOp, row: d };
      });
      $("kpi-cpu-bw-val").textContent = peakCpu ? `${fmtNum(peakCpu.val, 1)} GB/s` : "—";
      $("kpi-cpu-bw-sub").textContent = peakCpu
        ? `${peakCpu.row.label} pure DRAM (256-768M): Copy ${fmtNum(peakCpu.row.copy_gbs, 1)} · Read ${fmtNum(peakCpu.row.read_gbs, 1)} · Triad ${fmtNum(peakCpu.row.triad_gbs, 1)} GB/s`
        : "No CPU DRAM data";
    }
    if ($("kpi-gpu-bw-val")) {
      const peakVal = devDram ? Math.max(Number(devDram.read_gbs) || 0, Number(devDram.triad_gbs) || 0) : 0;
      $("kpi-gpu-bw-val").textContent = peakVal > 0 ? `${fmtNum(peakVal, 1)} GB/s` : "—";
      const subParts = [];
      if (devDram) subParts.push(`Device (512M-1.5G): Read ${fmtNum(devDram.read_gbs, 1)} / Triad ${fmtNum(devDram.triad_gbs, 1)}`);
      if (manDram) subParts.push(`Managed UM: ${fmtNum(manDram.read_gbs, 1)} GB/s`);
      $("kpi-gpu-bw-sub").textContent = subParts.join(" · ") || "No GPU DRAM data";
    }
    if ($("bw-unit-note") && bw.unit_note) {
      $("bw-unit-note").textContent = bw.unit_note;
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

  /* ---- 4. Core-to-Core Transfer Bandwidth (20x20 SVG Heatmap + Table) ---- */
  function buildBwC2CHeatmapSVG(runner) {
    const bwC2C = runner.bandwidth && runner.bandwidth.core_to_core;
    const mat = (bwC2C && bwC2C.matrix) || [];
    const n = mat.length;
    if (!n) return `<p class="hint">No core-to-core bandwidth matrix available.</p>`;

    const spans = computeGroupSpans(runner, n);
    let vmin = Infinity;
    let vmax = -Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const raw = mat[i] && mat[i][j];
        if (raw == null || !isFinite(Number(raw))) continue;
        const v = Number(raw);
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }
    if (!isFinite(vmin)) { vmin = 0; vmax = 50; }

    const cell = 34;
    const padLeft = 106;
    const padTop = 76;
    const padRight = 24;
    const padBottom = 64;
    const gridW = n * cell;
    const gridH = n * cell;
    const svgW = padLeft + gridW + padRight;
    const svgH = padTop + gridH + padBottom;

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Core-to-Core Bandwidth Heatmap (${n}x${n})">`;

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

    for (let i = 0; i < n; i++) {
      const cx = padLeft + i * cell + cell / 2;
      const cy = padTop + i * cell + cell / 2;
      svg += `<text x="${cx}" y="${padTop - 10}" text-anchor="middle" font-size="10.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">c${i}</text>`;
      svg += `<text x="${padLeft - 8}" y="${cy + 3.8}" text-anchor="end" font-size="10.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">cpu${i}</text>`;
    }

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = padLeft + j * cell;
        const y = padTop + i * cell;
        const raw = mat[i] ? mat[i][j] : null;
        if (i === j || raw == null || !isFinite(Number(raw))) {
          svg += `<rect x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" rx="3" fill="var(--surface-2)" stroke="var(--border)" stroke-width="0.6"/>`;
          svg += `<text x="${x + cell / 2}" y="${y + cell / 2 + 3.5}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" fill="var(--muted)">—</text>`;
        } else {
          const v = Number(raw);
          const c = heatColor(v, vmin, vmax, true); /* higher GB/s = greener */
          const lbl = v.toFixed(1).replace(/\.0$/, "");
          svg += `<rect class="heatmap-cell bw-c2c-cell" data-i="${i}" data-j="${j}" x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" rx="3" fill="${c.fill}"/>`;
          svg += `<text x="${x + cell / 2}" y="${y + cell / 2 + 3.5}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" font-weight="700" fill="${c.text}" pointer-events="none">${lbl}</text>`;
        }
      }
    }

    for (let s = 1; s < spans.length; s++) {
      const idx = spans[s].start;
      const isCluster = spans[s].cluster !== spans[s - 1].cluster;
      const sw = isCluster ? 2.6 : 1.2;
      const dash = isCluster ? "" : ' stroke-dasharray="4,3"';
      const col = isCluster ? "var(--text)" : "var(--muted)";
      const gx = padLeft + idx * cell;
      const gy = padTop + idx * cell;
      svg += `<line x1="${gx}" y1="${padTop}" x2="${gx}" y2="${padTop + gridH}" stroke="${col}" stroke-width="${sw}"${dash} pointer-events="none"/>`;
      svg += `<line x1="${padLeft}" y1="${gy}" x2="${padLeft + gridW}" y2="${gy}" stroke="${col}" stroke-width="${sw}"${dash} pointer-events="none"/>`;
    }
    svg += `<rect x="${padLeft}" y="${padTop}" width="${gridW}" height="${gridH}" fill="none" stroke="var(--border)" stroke-width="1.2" pointer-events="none"/>`;

    const legW = 280;
    const legH = 12;
    const legX = padLeft + (gridW - legW) / 2;
    const legY = padTop + gridH + 22;
    svg += `<defs><linearGradient id="bw-c2c-grad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#dc2626"/>
      <stop offset="25%" stop-color="#f97316"/>
      <stop offset="50%" stop-color="#facc15"/>
      <stop offset="75%" stop-color="#22c55e"/>
      <stop offset="100%" stop-color="#0d9488"/>
    </linearGradient></defs>`;
    svg += `<rect x="${legX}" y="${legY}" width="${legW}" height="${legH}" rx="4" fill="url(#bw-c2c-grad)" stroke="var(--border)" stroke-width="0.8"/>`;
    svg += `<text x="${legX - 8}" y="${legY + 10}" text-anchor="end" font-size="11" font-family="var(--mono)" font-weight="600" fill="var(--text)">${fmtNum(vmin, 1)} GB/s</text>`;
    svg += `<text x="${legX + legW / 2}" y="${legY + 28}" text-anchor="middle" font-size="11" font-family="var(--sans)" fill="var(--muted)">Slower &larr; Producer cpu_i &rarr; Consumer cpu_j (GB/s) &rarr; Faster</text>`;
    svg += `<text x="${legX + legW + 8}" y="${legY + 10}" text-anchor="start" font-size="11" font-family="var(--mono)" font-weight="600" fill="var(--text)">${fmtNum(vmax, 1)} GB/s</text>`;

    svg += `</svg>`;
    return svg;
  }

  function renderBwC2C(runner) {
    const bwC2C = runner.bandwidth && runner.bandwidth.core_to_core;
    const wrap = $("bw-c2c-heatmap-wrap");
    if (wrap) {
      wrap.innerHTML = buildBwC2CHeatmapSVG(runner);
      const mat = (bwC2C && bwC2C.matrix) || [];
      wrap.querySelectorAll(".bw-c2c-cell").forEach((el) => {
        el.addEventListener("mouseenter", (evt) => {
          const i = Number(el.getAttribute("data-i"));
          const j = Number(el.getAttribute("data-j"));
          const mi = coreMeta(runner, i);
          const mj = coreMeta(runner, j);
          const v = Number(mat[i][j]);
          const rev = mat[j] && mat[j][i] != null ? Number(mat[j][i]) : null;
          const html = `
            <div class="tt-title">cpu${i} &rarr; cpu${j} (256 KiB stream)</div>
            <div class="tt-row"><span class="tt-muted">Producer</span><span>C${mi.cluster} ${esc(mi.arch)}</span></div>
            <div class="tt-row"><span class="tt-muted">Consumer</span><span>C${mj.cluster} ${esc(mj.arch)}</span></div>
            <div class="tt-row"><span class="tt-muted">Scope</span><span>${mi.cluster === mj.cluster ? `Intra-Cluster (C${mi.cluster})` : "Cross-Cluster (C0&harr;C1)"}</span></div>
            <div class="tt-row"><span class="tt-muted">Bandwidth</span><strong>${fmtNum(v, 2)} GB/s</strong></div>
            ${rev != null ? `<div class="tt-row"><span class="tt-muted">Reverse (c${j}&rarr;c${i})</span><span>${fmtNum(rev, 2)} GB/s</span></div>` : ""}`;
          showTooltip(evt, html);
        });
        el.addEventListener("mousemove", positionTooltip);
        el.addEventListener("mouseleave", hideTooltip);
      });
    }

    const tbody = $("bw-c2c-domain-body");
    if (tbody) {
      const domains = (bwC2C && bwC2C.domain_summary) || [];
      tbody.innerHTML = domains
        .map(
          (d) => `<tr>
          <td><strong>${esc(d.domain)}</strong></td>
          <td><span class="meta-badge">${esc(d.scope || "")}</span></td>
          <td class="num">${fmtNum(d.min_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(d.median_gbs, 2)}</strong></td>
          <td class="num">${fmtNum(d.max_gbs, 2)}</td>
          <td class="num">${esc(d.pairs)}</td>
        </tr>`
        )
        .join("");
    }
  }

  /* ---- 5. Core-to-GPU Transfer Bandwidth (Size Sweep & Per-Core 64 MiB) ---- */
  const C2G_BW_SERIES = [
    { key: "mapped_gpu_read_gbs",  label: "Mapped ZC GPU Read",   color: "#16a34a", dash: "" },
    { key: "mapped_gpu_write_gbs", label: "Mapped ZC GPU Write",  color: "#0d9488", dash: "6,3" },
    { key: "managed_gpu_read_gbs", label: "Managed UM GPU Read",  color: "#2563eb", dash: "" },
    { key: "pinned_bidir_gbs",     label: "Pinned DMA Bidir",     color: "#ea580c", dash: "" },
    { key: "pinned_h2d_gbs",       label: "Pinned DMA H2D",       color: "#f59e0b", dash: "4,3" },
    { key: "pinned_d2h_gbs",       label: "Pinned DMA D2H",       color: "#d946ef", dash: "2,3" },
    { key: "managed_cpu_read_gbs", label: "Managed UM 1c CPU Rd", color: "#64748b", dash: "5,3" },
  ];

  function buildBwC2GChartSVG(runner, mode) {
    const bwG = runner.bandwidth && runner.bandwidth.core_to_gpu;
    if (!bwG) return `<p class="hint">No core-to-GPU bandwidth data available.</p>`;

    const svgW = 960;
    const svgH = 370;
    const padLeft = 72;
    const padRight = 28;
    const padTop = 28;
    const padBottom = 68;
    const plotW = svgW - padLeft - padRight;
    const plotH = svgH - padTop - padBottom;

    if (mode === "percore") {
      const rows = (bwG.per_core_64m || []).slice().sort((a, b) => Number(a.cpu) - Number(b.cpu));
      const n = rows.length;
      if (!n) return `<p class="hint">No per-core 64 MiB data.</p>`;
      const spans = computeGroupSpans(runner, n);
      let maxVal = 0;
      rows.forEach((r) => {
        maxVal = Math.max(maxVal, Number(r.pinned_h2d_gbs) || 0, Number(r.pinned_d2h_gbs) || 0);
      });
      const yMax = Math.max(10, Math.ceil((maxVal * 1.18) / 10) * 10);
      const slotW = plotW / n;

      let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Per-Core 64 MiB Pinned DMA Bandwidth">`;
      for (let t = 0; t <= 5; t++) {
        const val = (yMax * t) / 5;
        const y = padTop + plotH - (val / yMax) * plotH;
        svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${t === 0 ? 1.2 : 0.8}" stroke-dasharray="${t === 0 ? "" : "3,3"}"/>`;
        svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${Math.round(val)} GB/s</text>`;
      }
      svg += `<text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" font-family="var(--sans)" fill="var(--muted)" transform="rotate(-90 16 ${padTop + plotH / 2})">Pinned DMA Bandwidth @ 64 MiB (GB/s)</text>`;

      for (let s = 1; s < spans.length; s++) {
        const x = padLeft + spans[s].start * slotW;
        const isCl = spans[s].cluster !== spans[s - 1].cluster;
        svg += `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${padTop + plotH}" stroke="${isCl ? "var(--text)" : "var(--border)"}" stroke-width="${isCl ? 1.8 : 1}" stroke-dasharray="4,3"/>`;
      }

      rows.forEach((r, idx) => {
        const col = tierColor(r.cluster, r.arch);
        const xSlot = padLeft + idx * slotW;
        const bw = Math.max(6, slotW * 0.36);
        const x1 = xSlot + (slotW - (2 * bw + 2)) / 2;
        const x2 = x1 + bw + 2;
        const v1 = Number(r.pinned_h2d_gbs) || 0;
        const v2 = Number(r.pinned_d2h_gbs) || 0;
        const h1 = (v1 / yMax) * plotH;
        const h2 = (v2 / yMax) * plotH;
        svg += `<rect class="gpu-bar bw-c2g-bar" data-idx="${idx}" x="${x1.toFixed(1)}" y="${(padTop + plotH - h1).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h1).toFixed(1)}" rx="2.5" fill="${col}"/>`;
        svg += `<rect class="gpu-bar bw-c2g-bar" data-idx="${idx}" x="${x2.toFixed(1)}" y="${(padTop + plotH - h2).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h2).toFixed(1)}" rx="2.5" fill="${col}" fill-opacity="0.45" stroke="${col}" stroke-width="1.1"/>`;
        svg += `<text x="${(xSlot + slotW / 2).toFixed(1)}" y="${(padTop + plotH - Math.max(h1, h2) - 4).toFixed(1)}" text-anchor="middle" font-size="8.6" font-family="var(--mono)" fill="var(--muted)">${v1.toFixed(1)}</text>`;
        svg += `<text x="${(xSlot + slotW / 2).toFixed(1)}" y="${padTop + plotH + 16}" text-anchor="middle" font-size="10" font-family="var(--mono)" font-weight="600" fill="var(--muted)">c${r.cpu}</text>`;
      });

      spans.forEach((sp) => {
        const x0 = padLeft + sp.start * slotW + 3;
        const x1 = padLeft + (sp.end + 1) * slotW - 3;
        const by = padTop + plotH + 26;
        svg += `<rect x="${x0.toFixed(1)}" y="${by}" width="${(x1 - x0).toFixed(1)}" height="20" rx="5" fill="${sp.color}" fill-opacity="0.14" stroke="${sp.color}" stroke-width="1.1"/>`;
        svg += `<text x="${((x0 + x1) / 2).toFixed(1)}" y="${by + 13.5}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--sans)" fill="${sp.color}">${esc(sp.label)}</text>`;
      });
      svg += `</svg>`;
      return svg;
    }

    /* Size Sweep log-X multi-series line chart */
    const sweep = bwG.size_sweep || [];
    if (!sweep.length) return `<p class="hint">No core-to-GPU size sweep data.</p>`;
    const logMin = Math.log2(sweep[0].size_bytes);
    const logMax = Math.log2(sweep[sweep.length - 1].size_bytes);
    let maxVal = 0;
    sweep.forEach((pt) => {
      C2G_BW_SERIES.forEach((s) => {
        const v = Number(pt[s.key]) || 0;
        if (v > maxVal) maxVal = v;
      });
    });
    const yMax = Math.max(50, Math.ceil((maxVal * 1.12) / 50) * 50);
    const xPos = (bytes) =>
      padLeft + (logMax > logMin ? ((Math.log2(bytes) - logMin) / (logMax - logMin)) * plotW : plotW / 2);
    const yPos = (v) => padTop + plotH - (v / yMax) * plotH;

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Core-to-GPU Bandwidth Size Sweep">`;
    for (let t = 0; t <= 6; t++) {
      const val = (yMax * t) / 6;
      const y = yPos(val);
      svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${t === 0 ? 1.2 : 0.8}" stroke-dasharray="${t === 0 ? "" : "3,3"}"/>`;
      svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${Math.round(val)}</text>`;
    }
    svg += `<text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" font-family="var(--sans)" fill="var(--muted)" transform="rotate(-90 16 ${padTop + plotH / 2})">Transfer Bandwidth (SI GB/s)</text>`;

    sweep.forEach((pt) => {
      const x = xPos(pt.size_bytes);
      svg += `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${padTop + plotH}" stroke="var(--border)" stroke-width="0.6" stroke-dasharray="2,4"/>`;
      svg += `<text x="${x.toFixed(1)}" y="${padTop + plotH + 18}" text-anchor="middle" font-size="10.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">${esc(pt.size_label)}</text>`;
    });
    svg += `<text x="${padLeft + plotW / 2}" y="${padTop + plotH + 42}" text-anchor="middle" font-size="11" font-family="var(--sans)" fill="var(--muted)">Transfer Size (log2 scale, pinned on C1-X925 cpu15)</text>`;

    C2G_BW_SERIES.forEach((s, si) => {
      const pts = sweep.map((pt) => `${xPos(pt.size_bytes).toFixed(1)},${yPos(Number(pt[s.key]) || 0).toFixed(1)}`).join(" ");
      const dashAttr = s.dash ? ` stroke-dasharray="${s.dash}"` : "";
      svg += `<polyline fill="none" stroke="${s.color}" stroke-width="2.6"${dashAttr} points="${pts}"/>`;
      sweep.forEach((pt, pi) => {
        const v = Number(pt[s.key]) || 0;
        const cx = xPos(pt.size_bytes);
        const cy = yPos(v);
        svg += `<circle class="svg-pt bw-c2g-pt" data-si="${si}" data-pi="${pi}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.2" fill="${s.color}" stroke="var(--surface)" stroke-width="1.4"/>`;
      });
    });

    /* Right-edge peak labels for top 3 curves */
    const last = sweep[sweep.length - 1];
    [
      { s: C2G_BW_SERIES[0], dy: -6 },
      { s: C2G_BW_SERIES[1], dy: -6 },
      { s: C2G_BW_SERIES[2], dy: -6 },
      { s: C2G_BW_SERIES[3], dy: -6 },
    ].forEach(({ s, dy }) => {
      const v = Number(last[s.key]) || 0;
      svg += `<text x="${(xPos(last.size_bytes) - 6).toFixed(1)}" y="${(yPos(v) + dy).toFixed(1)}" text-anchor="end" font-size="10" font-family="var(--mono)" font-weight="700" fill="${s.color}">${v.toFixed(1)} GB/s</text>`;
    });

    svg += `</svg>`;
    return svg;
  }

  function renderBwC2G(runner) {
    const bwG = runner.bandwidth && runner.bandwidth.core_to_gpu;
    if (!bwG) return;

    const leg = $("bw-c2g-legend");
    if (leg) {
      if (BW_C2G_MODE === "sweep") {
        leg.innerHTML = C2G_BW_SERIES.map(
          (s) =>
            `<span class="gpu-legend-item"><span class="gpu-legend-swatch" style="background:${s.color};"></span>${esc(s.label)}</span>`
        ).join("");
      } else {
        const rows = bwG.per_core_64m || [];
        const spans = computeGroupSpans(runner, rows.length);
        leg.innerHTML =
          spans
            .map(
              (sp) =>
                `<span class="gpu-legend-item"><span class="gpu-legend-swatch" style="background:${sp.color};"></span>${esc(sp.label)}</span>`
            )
            .join("") +
          `<span style="margin-left:auto;font-family:var(--mono);font-size:11.5px;">Solid = Pinned H2D &middot; Light = Pinned D2H (64 MiB)</span>`;
      }
    }

    const wrap = $("bw-c2g-chart-wrap");
    if (wrap) {
      wrap.innerHTML = buildBwC2GChartSVG(runner, BW_C2G_MODE);
      if (BW_C2G_MODE === "sweep") {
        const sweep = bwG.size_sweep || [];
        wrap.querySelectorAll(".bw-c2g-pt").forEach((el) => {
          el.addEventListener("mouseenter", (evt) => {
            const s = C2G_BW_SERIES[Number(el.getAttribute("data-si"))];
            const pt = sweep[Number(el.getAttribute("data-pi"))];
            if (!s || !pt) return;
            const html = `
              <div class="tt-title">${esc(s.label)} @ ${esc(pt.size_label)}</div>
              <div class="tt-row"><span class="tt-muted">Selected</span><strong>${fmtNum(pt[s.key], 2)} GB/s</strong></div>
              <div class="tt-row"><span class="tt-muted">Mapped GPU Rd / Wr</span><span>${fmtNum(pt.mapped_gpu_read_gbs, 1)} / ${fmtNum(pt.mapped_gpu_write_gbs, 1)} GB/s</span></div>
              <div class="tt-row"><span class="tt-muted">Managed GPU / CPU Rd</span><span>${fmtNum(pt.managed_gpu_read_gbs, 1)} / ${fmtNum(pt.managed_cpu_read_gbs, 1)} GB/s</span></div>
              <div class="tt-row"><span class="tt-muted">Pinned H2D / D2H / Bidir</span><span>${fmtNum(pt.pinned_h2d_gbs, 1)} / ${fmtNum(pt.pinned_d2h_gbs, 1)} / ${fmtNum(pt.pinned_bidir_gbs, 1)}</span></div>`;
            showTooltip(evt, html);
          });
          el.addEventListener("mousemove", positionTooltip);
          el.addEventListener("mouseleave", hideTooltip);
        });
      } else {
        const rows = (bwG.per_core_64m || []).slice().sort((a, b) => Number(a.cpu) - Number(b.cpu));
        wrap.querySelectorAll(".bw-c2g-bar").forEach((el) => {
          el.addEventListener("mouseenter", (evt) => {
            const r = rows[Number(el.getAttribute("data-idx"))];
            if (!r) return;
            const html = `
              <div class="tt-title">cpu${r.cpu} (${esc(r.tier)}) @ 64 MiB</div>
              <div class="tt-row"><span class="tt-muted">Pinned H2D</span><strong>${fmtNum(r.pinned_h2d_gbs, 2)} GB/s</strong></div>
              <div class="tt-row"><span class="tt-muted">Pinned D2H</span><strong>${fmtNum(r.pinned_d2h_gbs, 2)} GB/s</strong></div>`;
            showTooltip(evt, html);
          });
          el.addEventListener("mousemove", positionTooltip);
          el.addEventListener("mouseleave", hideTooltip);
        });
      }
    }

    const sweepBody = $("bw-c2g-sweep-body");
    if (sweepBody) {
      sweepBody.innerHTML = (bwG.size_sweep || [])
        .map(
          (p) => `<tr>
          <td style="font-family:var(--mono);font-weight:600;">${esc(p.size_label)}</td>
          <td class="num">${fmtNum(p.pinned_h2d_gbs, 2)}</td>
          <td class="num">${fmtNum(p.pinned_d2h_gbs, 2)}</td>
          <td class="num">${fmtNum(p.pinned_bidir_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(p.mapped_gpu_read_gbs, 2)}</strong></td>
          <td class="num">${fmtNum(p.mapped_gpu_write_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(p.managed_gpu_read_gbs, 2)}</strong></td>
          <td class="num">${fmtNum(p.managed_cpu_read_gbs, 2)}</td>
        </tr>`
        )
        .join("");
    }

    const tierBody = $("bw-c2g-tier-body");
    if (tierBody) {
      tierBody.innerHTML = (bwG.tier_summary_64m || [])
        .map((t) => {
          const col = TIER_COLORS[t.tier] || TIER_COLORS.default;
          const cr = Array.isArray(t.cpus) && t.cpus.length ? ` (cpu${t.cpus[0]}&ndash;${t.cpus[t.cpus.length - 1]})` : "";
          return `<tr>
            <td><span class="tier-pill"><span class="core-dot" style="background:${col};"></span>${esc(t.tier)}${cr}</span></td>
            <td class="num"><strong>${fmtNum(t.h2d_median_gbs, 2)}</strong></td>
            <td class="num">${fmtNum(t.h2d_min_gbs, 2)}&ndash;${fmtNum(t.h2d_max_gbs, 2)}</td>
            <td class="num"><strong>${fmtNum(t.d2h_median_gbs, 2)}</strong></td>
            <td class="num">${fmtNum(t.d2h_min_gbs, 2)}&ndash;${fmtNum(t.d2h_max_gbs, 2)}</td>
          </tr>`;
        })
        .join("");
    }
  }

  /* ---- 6. Core-to-Memory & GPU-to-Memory Hierarchy + Multi-Core/UMA Scaling ---- */
  function opField(op) {
    return `${op}_gbs`;
  }

  function buildBwHierarchySVG(runner, op, yscale) {
    const bw = runner.bandwidth || {};
    const cSweep = (bw.core_to_memory && bw.core_to_memory.cache_sweep) || {};
    const gMem = bw.gpu_to_memory || {};
    const field = opField(op);

    const curves = [
      { id: "x925", label: "C1-X925 (1c CPU)",      color: "#16a34a", dash: "",    pts: cSweep["C1-X925"] || [] },
      { id: "a725", label: "C1-A725 (1c CPU)",      color: "#0284c7", dash: "5,3", pts: cSweep["C1-A725"] || [] },
      { id: "gdev", label: "GPU Device (cudaMalloc)", color: "#dc2626", dash: "",  pts: gMem.device || [] },
      { id: "gman", label: "GPU Managed (UM)",      color: "#ea580c", dash: "6,3", pts: gMem.managed || [] },
    ].filter((c) => c.pts.length > 0);

    if (!curves.length) return `<p class="hint">No memory hierarchy sweep data.</p>`;

    let minBytes = Infinity;
    let maxBytes = 0;
    let minVal = Infinity;
    let maxVal = 0;
    curves.forEach((c) => {
      c.pts.forEach((p) => {
        if (p.size_bytes < minBytes) minBytes = p.size_bytes;
        if (p.size_bytes > maxBytes) maxBytes = p.size_bytes;
        const v = Number(p[field]) || 0;
        if (v > 0 && v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      });
    });

    const svgW = 960;
    const svgH = 385;
    const padLeft = 74;
    const padRight = 28;
    const padTop = 34;
    const padBottom = 64;
    const plotW = svgW - padLeft - padRight;
    const plotH = svgH - padTop - padBottom;

    const logXMin = Math.log2(minBytes);
    const logXMax = Math.log2(maxBytes);
    const xPos = (b) => padLeft + ((Math.log2(b) - logXMin) / Math.max(1, logXMax - logXMin)) * plotW;

    const useLogY = yscale === "log";
    const yLogMin = Math.log10(Math.max(10, Math.pow(10, Math.floor(Math.log10(Math.max(10, minVal))))));
    const yLogMax = Math.log10(Math.max(100, maxVal * 1.25));
    const yLinMax = Math.max(100, Math.ceil((maxVal * 1.12) / 100) * 100);
    const yPos = (v) => {
      if (useLogY) {
        const lv = Math.log10(Math.max(10, v));
        return padTop + plotH - ((lv - yLogMin) / Math.max(0.1, yLogMax - yLogMin)) * plotH;
      }
      return padTop + plotH - (v / yLinMax) * plotH;
    };

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="Cache Hierarchy vs DRAM Transition Sweep">`;

    /* Shaded On-Chip Cache Zone (<= 24 MiB) vs Pure LPDDR5X DRAM Zone (>= 256 MiB) */
    const x24M = xPos(Math.min(maxBytes, 24 * 1024 * 1024));
    const x256M = xPos(Math.max(minBytes, 256 * 1024 * 1024));
    svg += `<rect x="${padLeft}" y="${padTop}" width="${Math.max(0, x24M - padLeft).toFixed(1)}" height="${plotH}" fill="#f59e0b" fill-opacity="0.09"/>`;
    svg += `<text x="${((padLeft + x24M) / 2).toFixed(1)}" y="${padTop + 14}" text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--sans)" fill="#b45309">On-Chip Cache Zone (L1 / L2 / L3 / GPU L2 &le; 24 MiB)</text>`;
    if (maxBytes >= 256 * 1024 * 1024) {
      svg += `<rect x="${x256M.toFixed(1)}" y="${padTop}" width="${Math.max(0, padLeft + plotW - x256M).toFixed(1)}" height="${plotH}" fill="#16a34a" fill-opacity="0.11"/>`;
      svg += `<line x1="${x256M.toFixed(1)}" y1="${padTop}" x2="${x256M.toFixed(1)}" y2="${padTop + plotH}" stroke="#16a34a" stroke-width="1.6" stroke-dasharray="5,3"/>`;
      svg += `<text x="${((x256M + padLeft + plotW) / 2).toFixed(1)}" y="${padTop + 14}" text-anchor="middle" font-size="10.2" font-weight="700" font-family="var(--sans)" fill="#15803d">Pure DRAM (&ge; 256M)</text>`;
    }

    /* Y gridlines */
    if (useLogY) {
      const ticks = [10, 20, 50, 100, 200, 500, 1000, 2000, 3000].filter(
        (t) => Math.log10(t) >= yLogMin - 0.01 && Math.log10(t) <= yLogMax + 0.01
      );
      ticks.forEach((t) => {
        const y = yPos(t);
        svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="0.8" stroke-dasharray="3,3"/>`;
        svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${t}</text>`;
      });
    } else {
      for (let i = 0; i <= 5; i++) {
        const val = (yLinMax * i) / 5;
        const y = yPos(val);
        svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${i === 0 ? 1.2 : 0.8}" stroke-dasharray="${i === 0 ? "" : "3,3"}"/>`;
        svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${Math.round(val)}</text>`;
      }
    }
    svg += `<text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" font-family="var(--sans)" fill="var(--muted)" transform="rotate(-90 16 ${padTop + plotH / 2})">STREAM ${op.toUpperCase()} Bandwidth (SI GB/s)</text>`;

    /* Vertical cache boundary reference markers */
    const cacheRefs = [
      { bytes: 64 * 1024,        label: "64K L1d" },
      { bytes: 2 * 1024 * 1024,  label: "2M L2" },
      { bytes: 16 * 1024 * 1024, label: "16M L3" },
      { bytes: 24 * 1024 * 1024, label: "24M GPU L2" },
    ];
    cacheRefs.forEach((cr) => {
      if (cr.bytes >= minBytes && cr.bytes <= maxBytes) {
        const x = xPos(cr.bytes);
        svg += `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${padTop + plotH}" stroke="var(--muted)" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="4,4"/>`;
        svg += `<text x="${x.toFixed(1)}" y="${padTop - 8}" text-anchor="middle" font-size="9.5" font-family="var(--mono)" font-weight="600" fill="var(--muted)">${cr.label}</text>`;
      }
    });

    /* X-axis ticks */
    const xTicks = [
      [16 * 1024, "16K"],
      [64 * 1024, "64K"],
      [256 * 1024, "256K"],
      [1024 * 1024, "1M"],
      [4 * 1024 * 1024, "4M"],
      [16 * 1024 * 1024, "16M"],
      [64 * 1024 * 1024, "64M"],
      [256 * 1024 * 1024, "256M"],
      [1024 * 1024 * 1024, "1G"],
      [1610612736, "1.5G"],
    ];
    xTicks.forEach(([bytes, lbl]) => {
      if (bytes >= minBytes && bytes <= maxBytes) {
        const x = xPos(bytes);
        svg += `<text x="${x.toFixed(1)}" y="${padTop + plotH + 18}" text-anchor="middle" font-size="10.2" font-family="var(--mono)" font-weight="600" fill="var(--muted)">${lbl}</text>`;
      }
    });
    svg += `<text x="${padLeft + plotW / 2}" y="${padTop + plotH + 42}" text-anchor="middle" font-size="11" font-family="var(--sans)" fill="var(--muted)">Working Set Size (log2 scale, 16 KiB &rarr; 1.5 GiB)</text>`;

    /* Draw curves */
    curves.forEach((c, ci) => {
      const ptsStr = c.pts.map((p) => `${xPos(p.size_bytes).toFixed(1)},${yPos(Number(p[field]) || 10).toFixed(1)}`).join(" ");
      const dashAttr = c.dash ? ` stroke-dasharray="${c.dash}"` : "";
      svg += `<polyline fill="none" stroke="${c.color}" stroke-width="2.7"${dashAttr} points="${ptsStr}"/>`;
      c.pts.forEach((p, pi) => {
        const cx = xPos(p.size_bytes);
        const cy = yPos(Number(p[field]) || 10);
        svg += `<circle class="svg-pt bw-hier-pt" data-ci="${ci}" data-pi="${pi}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.2" fill="${c.color}" stroke="var(--surface)" stroke-width="1.4"/>`;
      });
    });

    svg += `</svg>`;
    return svg;
  }

  function buildDramBarItems(runner, op) {
    const bw = runner.bandwidth || {};
    const pds = bw.pure_dram_summary || null;
    const dram = (pds && pds.cpu) || (bw.core_to_memory && bw.core_to_memory.dram_scaling) || [];
    const devDram = (pds && pds.gpu && pds.gpu.device) || ((bw.gpu_to_memory && bw.gpu_to_memory.device) || []).slice(-1)[0];
    const manDram = (pds && pds.gpu && pds.gpu.managed) || ((bw.gpu_to_memory && bw.gpu_to_memory.managed) || []).slice(-1)[0];
    const uma = (pds && pds.concurrent_uma) || bw.concurrent_uma || {};
    const field = opField(op);

    const bars = dram.map((d) => ({
      label: d.label.replace(/ \(.*\)/, ""),
      fullLabel: d.label,
      wsMib: d.working_set_mib && d.working_set_mib[op] ? d.working_set_mib[op] : (op === "triad" ? 768 : op === "copy" ? 512 : 256),
      llcNote: (pds && pds.cpu_llc_multiple && pds.cpu_llc_multiple.vs_l3_24m) || "10.7x-32.0x L3",
      val: Number(d[field]) || 0,
      color: /C1-X925|All X925|All N1X/.test(d.label)
        ? "#16a34a"
        : /C0-X925/.test(d.label)
        ? "#ea580c"
        : "#0284c7",
      kind: "cpu",
      row: d,
    }));

    if (manDram) {
      bars.push({
        label: "GPU Managed (UM)",
        fullLabel: manDram.label || "GPU Managed (cudaMallocManaged)",
        wsMib: manDram.working_set_mib && manDram.working_set_mib[op] ? manDram.working_set_mib[op] : 512,
        llcNote: (pds && pds.gpu_llc_multiple && pds.gpu_llc_multiple.vs_gpu_l2_24m) || "21.3x-64.0x GPU L2",
        val: Number(manDram[field]) || 0,
        color: "#f59e0b",
        kind: "gpu",
        row: manDram,
      });
    }
    if (devDram) {
      bars.push({
        label: "GPU Device",
        fullLabel: devDram.label || "GPU Device (cudaMalloc)",
        wsMib: devDram.working_set_mib && devDram.working_set_mib[op] ? devDram.working_set_mib[op] : 512,
        llcNote: (pds && pds.gpu_llc_multiple && pds.gpu_llc_multiple.vs_gpu_l2_24m) || "21.3x-64.0x GPU L2",
        val: Number(devDram[field]) || 0,
        color: "#dc2626",
        kind: "gpu",
        row: devDram,
      });
    }
    const umaObj = op === "triad" ? uma.triad : (op === "read" ? uma.read : null);
    if (umaObj && umaObj.concurrent_combined_gbs) {
      bars.push({
        label: "Conc. 20c+GPU",
        fullLabel: `Concurrent 20c CPU + 48-SM GPU (${op.toUpperCase()})`,
        wsMib: (umaObj.cpu_working_set_mib || 640) + (umaObj.gpu_working_set_mib || 512),
        llcNote: "26.7x-80x L3 + 21x-64x GPU L2",
        val: Number(umaObj.concurrent_combined_gbs) || 0,
        cpuPart: Number(umaObj.concurrent_cpu_gbs) || 0,
        gpuPart: Number(umaObj.concurrent_gpu_gbs) || 0,
        color: "#7c3aed",
        kind: "uma",
        row: umaObj,
      });
    }
    return bars;
  }

  function buildBwDramScalingSVG(runner, op) {
    const bars = buildDramBarItems(runner, op);
    if (!bars.length) return `<p class="hint">No pure-DRAM scaling data.</p>`;

    let maxVal = 0;
    bars.forEach((b) => { if (b.val > maxVal) maxVal = b.val; });
    const yMax = Math.max(300, Math.ceil((maxVal * 1.12) / 50) * 50);

    const svgW = 960;
    const svgH = 340;
    const padLeft = 68;
    const padRight = 24;
    const padTop = 28;
    const padBottom = 86;
    const plotW = svgW - padLeft - padRight;
    const plotH = svgH - padTop - padBottom;
    const slotW = plotW / bars.length;

    let svg = `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" role="img" aria-label="DRAM Bandwidth Scaling Chart">`;
    for (let t = 0; t <= 6; t++) {
      const val = (yMax * t) / 6;
      const y = padTop + plotH - (val / yMax) * plotH;
      svg += `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="${t === 0 ? 1.2 : 0.8}" stroke-dasharray="${t === 0 ? "" : "3,3"}"/>`;
      svg += `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="var(--mono)" fill="var(--muted)">${Math.round(val)}</text>`;
    }
    svg += `<text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" font-family="var(--sans)" fill="var(--muted)" transform="rotate(-90 16 ${padTop + plotH / 2})">DRAM ${op.toUpperCase()} Bandwidth (SI GB/s)</text>`;

    bars.forEach((b, idx) => {
      const bwPx = Math.min(48, slotW * 0.62);
      const bx = padLeft + idx * slotW + (slotW - bwPx) / 2;
      const bh = (b.val / yMax) * plotH;
      const by = padTop + plotH - bh;
      if (b.kind === "uma") {
        const gpuH = (b.gpuPart / yMax) * plotH;
        const cpuH = Math.max(1, bh - gpuH);
        svg += `<rect class="gpu-bar bw-scale-bar" data-idx="${idx}" x="${bx.toFixed(1)}" y="${(padTop + plotH - gpuH).toFixed(1)}" width="${bwPx.toFixed(1)}" height="${Math.max(1, gpuH).toFixed(1)}" rx="2" fill="#dc2626"/>`;
        svg += `<rect class="gpu-bar bw-scale-bar" data-idx="${idx}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bwPx.toFixed(1)}" height="${cpuH.toFixed(1)}" rx="2" fill="#16a34a"/>`;
      } else {
        svg += `<rect class="gpu-bar bw-scale-bar" data-idx="${idx}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bwPx.toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" rx="3" fill="${b.color}"/>`;
      }
      svg += `<text x="${(bx + bwPx / 2).toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-family="var(--mono)" font-weight="700" fill="var(--text)">${b.val.toFixed(1)}</text>`;
      const lx = bx + bwPx / 2;
      const ly = padTop + plotH + 14;
      svg += `<text x="${lx.toFixed(1)}" y="${ly}" text-anchor="end" font-size="10" font-family="var(--sans)" font-weight="600" fill="var(--muted)" transform="rotate(-28 ${lx.toFixed(1)} ${ly})">${esc(b.label)}</text>`;
    });

    svg += `</svg>`;
    return svg;
  }

  function renderBwMemory(runner) {
    const bw = runner.bandwidth || {};
    const cSweep = (bw.core_to_memory && bw.core_to_memory.cache_sweep) || {};
    const gMem = bw.gpu_to_memory || {};
    const curves = [
      { id: "x925", label: "C1-X925 (1c CPU)",        color: "#16a34a", pts: cSweep["C1-X925"] || [] },
      { id: "a725", label: "C1-A725 (1c CPU)",        color: "#0284c7", pts: cSweep["C1-A725"] || [] },
      { id: "gdev", label: "GPU Device (cudaMalloc)", color: "#dc2626", pts: gMem.device || [] },
      { id: "gman", label: "GPU Managed (UM)",        color: "#ea580c", pts: gMem.managed || [] },
    ].filter((c) => c.pts.length > 0);

    const hLeg = $("bw-hier-legend");
    if (hLeg) {
      hLeg.innerHTML = curves
        .map(
          (c) =>
            `<span class="gpu-legend-item"><span class="gpu-legend-swatch" style="background:${c.color};"></span>${esc(c.label)}</span>`
        )
        .join("");
    }

    const hWrap = $("bw-hier-chart-wrap");
    if (hWrap) {
      hWrap.innerHTML = buildBwHierarchySVG(runner, BW_HIER_OP, BW_HIER_YSCALE);
      hWrap.querySelectorAll(".bw-hier-pt").forEach((el) => {
        el.addEventListener("mouseenter", (evt) => {
          const c = curves[Number(el.getAttribute("data-ci"))];
          const p = c && c.pts[Number(el.getAttribute("data-pi"))];
          if (!c || !p) return;
          const html = `
            <div class="tt-title">${esc(c.label)} @ ${esc(p.size_label)}</div>
            <div class="tt-row"><span class="tt-muted">Read</span><strong>${fmtNum(p.read_gbs, 1)} GB/s</strong></div>
            <div class="tt-row"><span class="tt-muted">Write</span><span>${fmtNum(p.write_gbs, 1)} GB/s</span></div>
            <div class="tt-row"><span class="tt-muted">Copy</span><span>${fmtNum(p.copy_gbs, 1)} GB/s</span></div>
            <div class="tt-row"><span class="tt-muted">Triad</span><strong>${fmtNum(p.triad_gbs, 1)} GB/s</strong></div>
            ${p.d2d_memcpy_gbs != null ? `<div class="tt-row"><span class="tt-muted">D2D memcpy</span><span>${fmtNum(p.d2d_memcpy_gbs, 1)} GB/s</span></div>` : ""}`;
          showTooltip(evt, html);
        });
        el.addEventListener("mousemove", positionTooltip);
        el.addEventListener("mouseleave", hideTooltip);
      });
    }

    const pds = bw.pure_dram_summary || null;
    if ($("bw-dram-badge") && pds && pds.badge) {
      $("bw-dram-badge").textContent = pds.badge;
    }
    const wsNote = $("bw-write-stream-note");
    if (wsNote && pds && pds.write_streaming_note) {
      wsNote.innerHTML = `<strong>Pure-DRAM Verification Note:</strong> ${esc(pds.write_streaming_note)}`;
      wsNote.hidden = false;
    }

    const sWrap = $("bw-scale-chart-wrap");
    if (sWrap) {
      sWrap.innerHTML = buildBwDramScalingSVG(runner, BW_SCALE_OP);
      const barItems = buildDramBarItems(runner, BW_SCALE_OP);
      sWrap.querySelectorAll(".bw-scale-bar").forEach((el) => {
        el.addEventListener("mouseenter", (evt) => {
          const b = barItems[Number(el.getAttribute("data-idx"))];
          if (!b) return;
          let extra = "";
          if (b.kind === "uma") {
            extra = `<div class="tt-row"><span class="tt-muted">CPU Share / GPU Share</span><span>${fmtNum(b.cpuPart, 1)} + ${fmtNum(b.gpuPart, 1)} GB/s</span></div>`;
          } else if (b.row) {
            extra = `<div class="tt-row"><span class="tt-muted">R / W / C / T</span><span>${fmtNum(b.row.read_gbs, 1)} / ${fmtNum(b.row.write_gbs, 1)} / ${fmtNum(b.row.copy_gbs, 1)} / ${fmtNum(b.row.triad_gbs, 1)}</span></div>`;
          }
          const html = `
            <div class="tt-title">${esc(b.fullLabel)}</div>
            <div class="tt-row"><span class="tt-muted">Pure DRAM (${BW_SCALE_OP.toUpperCase()})</span><strong>${fmtNum(b.val, 2)} GB/s</strong></div>
            <div class="tt-row"><span class="tt-muted">Working Set</span><span>${esc(b.wsMib)} MiB (${esc(b.llcNote)})</span></div>
            ${extra}`;
          showTooltip(evt, html);
        });
        el.addEventListener("mousemove", positionTooltip);
        el.addEventListener("mouseleave", hideTooltip);
      });
    }

    const cpuBody = $("bw-cpu-scale-body");
    if (cpuBody) {
      const dram = (pds && pds.cpu) || (bw.core_to_memory && bw.core_to_memory.dram_scaling) || [];
      cpuBody.innerHTML = dram
        .map(
          (d) => `<tr>
          <td><strong>${esc(d.label)}</strong></td>
          <td class="num">${fmtNum(d.read_gbs, 2)}</td>
          <td class="num">${fmtNum(d.write_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(d.copy_gbs, 2)}</strong></td>
          <td class="num"><strong>${fmtNum(d.triad_gbs, 2)}</strong></td>
        </tr>`
        )
        .join("");
    }

    const gpuBody = $("bw-gpu-mem-body");
    if (gpuBody) {
      const rows = [];
      if (pds && pds.gpu && pds.gpu.device) rows.push({ tag: "Device (cudaMalloc)", r: pds.gpu.device });
      if (pds && pds.gpu && pds.gpu.managed) rows.push({ tag: "Managed (UM)", r: pds.gpu.managed });
      if (!rows.length) {
        (gMem.device || []).slice(-1).forEach((r) => rows.push({ tag: `Device ${r.size_label}`, r }));
        (gMem.managed || []).slice(-1).forEach((r) => rows.push({ tag: `Managed ${r.size_label}`, r }));
      }
      gpuBody.innerHTML = rows
        .map(
          ({ tag, r }) => `<tr>
          <td style="font-family:var(--mono);font-weight:600;">${esc(tag)}</td>
          <td class="num"><strong>${fmtNum(r.read_gbs, 2)}</strong></td>
          <td class="num">${fmtNum(r.write_gbs, 2)}</td>
          <td class="num">${fmtNum(r.copy_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(r.triad_gbs, 2)}</strong></td>
          <td class="num">${fmtNum(r.d2d_memcpy_gbs, 2)}</td>
        </tr>`
        )
        .join("");
    }

    const umaBody = $("bw-uma-body");
    if (umaBody) {
      const uma = (pds && pds.concurrent_uma) || bw.concurrent_uma || {};
      const items = [];
      if (uma.read) items.push({ label: `DRAM Read (${uma.read.cpu_working_set_mib || 640}M + ${uma.read.gpu_working_set_mib || 512}M)`, u: uma.read });
      if (uma.triad) items.push({ label: `DRAM Triad (${uma.triad.cpu_working_set_mib || 1920}M + ${uma.triad.gpu_working_set_mib || 1536}M)`, u: uma.triad });
      umaBody.innerHTML = items
        .map(
          ({ label, u }) => `<tr>
          <td><strong>${esc(label)}</strong></td>
          <td class="num">${fmtNum(u.cpu_solo_gbs, 2)}</td>
          <td class="num">${fmtNum(u.gpu_solo_gbs, 2)}</td>
          <td class="num">${fmtNum(u.concurrent_cpu_gbs, 2)}</td>
          <td class="num">${fmtNum(u.concurrent_gpu_gbs, 2)}</td>
          <td class="num"><strong>${fmtNum(u.concurrent_combined_gbs, 2)}</strong></td>
        </tr>`
        )
        .join("");
    }
  }

  function renderRunner(runner) {
    ACTIVE_RUNNER = runner;
    if (!runner) return;
    renderOverview(runner);
    renderC2C(runner);
    renderC2G(runner);
    renderBwC2C(runner);
    renderBwC2G(runner);
    renderBwMemory(runner);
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

    const bwC2gGrp = $("bw-c2g-mode-toggles");
    if (bwC2gGrp) {
      bwC2gGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          BW_C2G_MODE = btn.getAttribute("data-bw-c2g-mode") || "sweep";
          bwC2gGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderBwC2G(ACTIVE_RUNNER);
        });
      });
    }

    const bwOpGrp = $("bw-hier-op-toggles");
    if (bwOpGrp) {
      bwOpGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          BW_HIER_OP = btn.getAttribute("data-bw-op") || "triad";
          bwOpGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderBwMemory(ACTIVE_RUNNER);
        });
      });
    }

    const bwYsGrp = $("bw-hier-yscale-toggles");
    if (bwYsGrp) {
      bwYsGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          BW_HIER_YSCALE = btn.getAttribute("data-bw-yscale") || "log";
          bwYsGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderBwMemory(ACTIVE_RUNNER);
        });
      });
    }

    const bwScGrp = $("bw-scale-op-toggles");
    if (bwScGrp) {
      bwScGrp.querySelectorAll(".toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          BW_SCALE_OP = btn.getAttribute("data-bw-scale-op") || "read";
          bwScGrp.querySelectorAll(".toggle-btn").forEach((b) => b.classList.toggle("active", b === btn));
          if (ACTIVE_RUNNER) renderBwMemory(ACTIVE_RUNNER);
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
      buildBwC2CHeatmapSVG,
      buildBwC2GChartSVG,
      buildBwHierarchySVG,
      buildBwDramScalingSVG,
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
