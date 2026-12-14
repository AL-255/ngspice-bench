(function (global) {
  "use strict";

  const VENDOR_PALETTE = {
    amd: { label: "AMD (opt KLU)", top: "#ef4444", bottom: "#b91c1c" },
    experiment: { label: "AMD (opt/experiment)", top: "#10b981", bottom: "#047857" },
    "amd-muted": { label: "AMD (Sparse / Stock)", top: "#fb923c", bottom: "#ea580c" },
    apple: { label: "Apple Silicon (opt KLU)", top: "#4b5563", bottom: "#1f2937" },
    "apple-muted": { label: "Apple Silicon (Sparse / Stock)", top: "#94a3b8", bottom: "#64748b" },
    nvidia: { label: "NVIDIA (opt KLU)", top: "#76b900", bottom: "#3d6b00" },
    "nvidia-muted": { label: "NVIDIA (Sparse / Stock)", top: "#a3cf56", bottom: "#628f1a" },
    spectre: { label: "Spectre X", top: "#9333ea", bottom: "#6d28d9" },
    xyce: { label: "Sandia Xyce", top: "#14b8a6", bottom: "#0f766e" },
    cuda: { label: "CUDA", top: "#84cc16", bottom: "#65a30d" },
    intel: { label: "Intel (opt KLU)", top: "#3b82f6", bottom: "#1d4ed8" },
    "intel-muted": { label: "Intel (Sparse / Stock)", top: "#93c5fd", bottom: "#60a5fa" },
  };

  const LEGEND_ORDER = [
    "experiment",
    "amd",
    "amd-muted",
    "apple",
    "apple-muted",
    "nvidia",
    "nvidia-muted",
    "spectre",
    "xyce",
    "cuda",
    "intel",
    "intel-muted",
  ];

  let uidCounter = 0;

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtSecShort(v) {
    if (v == null || Number.isNaN(v)) return "—";
    if (v >= 100) return v.toFixed(0) + "s";
    if (v >= 10) return v.toFixed(1) + "s";
    return v.toFixed(2) + "s";
  }

  function fmtSecFull(v) {
    if (v == null || Number.isNaN(v)) return "—";
    if (v >= 100) return v.toFixed(1) + " s";
    return v.toFixed(2) + " s";
  }

  function fmtSpeedup(v) {
    if (v == null || Number.isNaN(v)) return "—";
    if (v > 0 && v < 0.01) return v.toFixed(4) + "×";
    if (v > 0 && v < 0.1) return v.toFixed(3) + "×";
    return v.toFixed(2) + "×";
  }

  function truncate(s, maxLen) {
    const str = String(s || "");
    if (str.length <= maxLen) return str;
    return str.slice(0, maxLen - 1) + "…";
  }

  function classifyVendor(e) {
    const solver = String((e && e.solver) || "").toLowerCase();
    const build = (e && e.build) || {};
    const bname = String(build.name || "").toLowerCase();
    const gref = String(build.git_ref || "").toLowerCase();
    const isSpectre =
      solver === "spectrex" ||
      solver === "spectre-x" ||
      build.simulator === "spectre";
    if (isSpectre) return "spectre";
    const isXyce =
      solver === "xyce-klu" ||
      solver === "shylu-basker" ||
      build.simulator === "xyce";
    if (isXyce) return "xyce";
    if (bname.includes("cuda") || gref.includes("cuda")) return "cuda";
    if (bname.includes("opt/experiment") || gref.includes("opt/experiment")) return "experiment";
    const isMuted = bname.includes("stock") || solver === "sparse";
    const cpu = String((e && e.host && e.host.cpu_model) || "").toLowerCase();
    if (cpu.includes("apple") || /\bm[1-9]\b/.test(cpu)) {
      return isMuted ? "apple-muted" : "apple";
    }
    if (cpu.includes("nvidia") || /\bn1x\b/.test(cpu)) {
      return isMuted ? "nvidia-muted" : "nvidia";
    }
    if (cpu.includes("amd") || cpu.includes("ryzen") || cpu.includes("epyc")) {
      return isMuted ? "amd-muted" : "amd";
    }
    return isMuted ? "intel-muted" : "intel";
  }

  function compactCpuName(cpu) {
    return String(cpu || "Unknown CPU")
      .replace(/^Intel\(R\)\s+Core\(TM\)\s+/i, "")
      .replace(/^Intel\(R\)\s+Xeon\(R\)\s+(?:CPU\s+)?/i, "Xeon ")
      .replace(/^AMD\s+/i, "")
      .replace(/\s+@\s+[0-9.]+GHz$/i, "")
      .replace(/\s+with\s+Radeon\s+Graphics$/i, "")
      .replace(/\s+Processor$/i, "")
      .replace(/\s+\d+-Core$/i, "")
      .trim();
  }

  function niceLogAxis(minVal, maxVal) {
    const safeMin = Math.max(minVal || 0.01, 1e-4);
    const safeMax = Math.max(maxVal || 1, safeMin * 1.2);

    const floorMults = [1, 2, 5];
    let yMin = Math.pow(10, Math.floor(Math.log10(safeMin * 0.6)));
    {
      const target = safeMin * 0.65;
      const e = Math.floor(Math.log10(target));
      const candidates = [
        ...floorMults.map((m) => m * Math.pow(10, e - 1)),
        ...floorMults.map((m) => m * Math.pow(10, e)),
        ...floorMults.map((m) => m * Math.pow(10, e + 1)),
      ];
      let best = candidates[0];
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i] <= target * 1.0001) best = candidates[i];
      }
      yMin = best;
    }

    let yMax = Math.pow(10, Math.ceil(Math.log10(safeMax * 1.2)));
    {
      const target = safeMax * 1.18;
      const e = Math.floor(Math.log10(target));
      const candidates = [
        ...floorMults.map((m) => m * Math.pow(10, e)),
        ...floorMults.map((m) => m * Math.pow(10, e + 1)),
      ];
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i] >= target * 0.9999) {
          yMax = candidates[i];
          break;
        }
      }
    }

    if (yMax <= yMin * 1.2) {
      yMax = yMin * 10;
    }

    const decades = Math.log10(yMax / yMin);
    const tickMults = decades <= 1.2 ? [1, 2, 3, 5] : decades <= 2.5 ? [1, 2, 5] : [1, 3];
    const eStart = Math.floor(Math.log10(yMin)) - 1;
    const eEnd = Math.ceil(Math.log10(yMax)) + 1;
    const ticks = [];
    for (let e = eStart; e <= eEnd; e++) {
      const base = Math.pow(10, e);
      for (let j = 0; j < tickMults.length; j++) {
        const v = tickMults[j] * base;
        if (v >= yMin * 0.999 && v <= yMax * 1.001) {
          ticks.push(Number(v.toPrecision(6)));
        }
      }
    }
    if (!ticks.length || Math.abs(ticks[0] - yMin) > yMin * 0.01) {
      ticks.unshift(Number(yMin.toPrecision(6)));
    }
    if (Math.abs(ticks[ticks.length - 1] - yMax) > yMax * 0.01) {
      ticks.push(Number(yMax.toPrecision(6)));
    }
    return { yMin, yMax, ticks };
  }

  function fmtLogTick(v) {
    if (v >= 1000) return Math.round(v) + " s";
    if (v >= 1) return (Number.isInteger(v) ? v : Number(v.toFixed(1))) + " s";
    return Number(v.toFixed(2)) + " s";
  }

  function barPath(x, yTop, w, yBase, r) {
    const h = Math.max(0, yBase - yTop);
    if (h <= 0.5) {
      return `M${x.toFixed(1)},${yBase.toFixed(1)} h${w.toFixed(1)}`;
    }
    const rad = Math.min(r, w / 2, h);
    const x2 = x + w;
    return [
      `M${x.toFixed(1)},${yBase.toFixed(1)}`,
      `L${x.toFixed(1)},${(yTop + rad).toFixed(1)}`,
      `Q${x.toFixed(1)},${yTop.toFixed(1)} ${(x + rad).toFixed(1)},${yTop.toFixed(1)}`,
      `L${(x2 - rad).toFixed(1)},${yTop.toFixed(1)}`,
      `Q${x2.toFixed(1)},${yTop.toFixed(1)} ${x2.toFixed(1)},${(yTop + rad).toFixed(1)}`,
      `L${x2.toFixed(1)},${yBase.toFixed(1)}`,
      "Z",
    ].join(" ");
  }

  function render(container, items, opts) {
    if (!container) return;
    const options = opts || {};
    const maxBars = options.maxBars || 16;
    const emptyText = options.emptyText || "No matching entries for the current filters.";

    container.classList.add("bar-chart-vertical");

    if (!items || !items.length) {
      container.innerHTML = `<div class="empty">${esc(emptyText)}</div>`;
      return;
    }

    const visible = items.slice(0, maxBars);
    const n = visible.length;
    const posWalls = visible.map((it) => it.wall).filter((w) => w != null && w > 0);
    const minWall = posWalls.length ? Math.min(...posWalls) : 0.1;
    const maxWall = posWalls.length ? Math.max(...posWalls) : 1;
    const axis = niceLogAxis(minWall, maxWall);
    const logMin = Math.log10(axis.yMin);
    const logMax = Math.log10(axis.yMax);
    const logSpan = Math.max(logMax - logMin, 1e-6);
    const yForVal = (v) => {
      const clamped = Math.max(v, axis.yMin);
      const frac = (Math.log10(clamped) - logMin) / logSpan;
      return yBase - Math.max(0, Math.min(1, frac)) * plotH;
    };

    const uid = ++uidCounter;
    const W = 1120;
    const padLeft = 88;
    const padRight = 24;
    const padTop = 28;
    const plotH = 188;
    const padBottom = 112;
    const H = padTop + plotH + padBottom;
    const plotW = W - padLeft - padRight;
    const yBase = padTop + plotH;

    const slotW = plotW / n;
    const barW = Math.min(40, Math.max(16, slotW * 0.56));
    const rx = Math.min(4.5, barW / 4);

    // Legend: only show vendors present in visible bars
    const present = new Set(visible.map((it) => it.vendor));
    const hasExpFast = visible.some((it) => it.isExpFast);
    const legendParts = LEGEND_ORDER.filter((k) => present.has(k)).map((k) => {
      const p = VENDOR_PALETTE[k];
      return `<span class="vbar-leg-item"><i class="vbar-swatch" style="background:linear-gradient(180deg,${p.top},${p.bottom})"></i>${esc(p.label)}</span>`;
    });
    if (hasExpFast) {
      legendParts.unshift(
        `<span class="vbar-leg-item"><i class="vbar-swatch" style="background:repeating-linear-gradient(-45deg,rgba(255,255,255,0.45) 0 2px,transparent 2px 5px),linear-gradient(180deg,#10b981,#047857);border:1px solid rgba(16,185,129,0.75)"></i>exp_fast (striped)</span>`
      );
    }
    const legendHtml = legendParts.join("");

    // SVG gradient defs + diagonal stripe overlay for exp_fast category
    const defsHtml =
      Object.entries(VENDOR_PALETTE)
        .map(
          ([k, p]) =>
            `<linearGradient id="vbg-${uid}-${k}" x1="0" y1="0" x2="0" y2="1">` +
            `<stop offset="0%" stop-color="${p.top}"/><stop offset="100%" stop-color="${p.bottom}"/>` +
            `</linearGradient>`
        )
        .join("") +
      `<pattern id="vpat-expfast-${uid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
        `<line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,0.34)" stroke-width="2.2"/>` +
      `</pattern>`;

    // Gridlines and Y-axis ticks (log scale)
    const gridHtml =
      axis.ticks
        .map((v, idx) => {
          const y = yForVal(v);
          const isBase = idx === 0;
          const lbl = fmtLogTick(v);
          return (
            `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${W - padRight}" y2="${y.toFixed(1)}" ` +
            `stroke="var(--border)" stroke-width="${isBase ? "1.5" : "1"}" ` +
            `${isBase ? "" : 'stroke-dasharray="3,4" opacity="0.75"'}/>` +
            `<text x="${padLeft - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" ` +
            `font-size="11" font-family="var(--mono)" fill="var(--muted)">${esc(lbl)}</text>`
          );
        })
        .join("") +
      `<text x="${padLeft - 10}" y="${(padTop - 10).toFixed(1)}" text-anchor="end" ` +
      `font-size="9.5" font-family="var(--mono)" fill="var(--muted)" opacity="0.85">log y</text>`;

    // Bars, top value labels, bottom ticks, angled X-axis labels, and hit zones
    const barsHtml = visible
      .map((it, i) => {
        const cx = padLeft + (i + 0.5) * slotW;
        const x = cx - barW / 2;
        const wall = Math.max(0, it.wall || 0);
        const yTop = wall > 0 ? Math.min(yBase - 3, yForVal(wall)) : yBase;
        const vendorKey = VENDOR_PALETTE[it.vendor] ? it.vendor : "intel";
        const pathD = barPath(x, yTop, barW, yBase, rx);
        const valText = fmtSecShort(it.wall);
        const mainLbl = truncate(it.label, 20);
        const subLbl = it.sublabel ? truncate(it.sublabel, 16) : "";
        const labelX = cx + 2;
        const labelY = yBase + 12;

        return (
          `<g class="vbar-group${it.isExpFast ? " is-expfast" : ""}" data-idx="${i}">` +
            `<path class="vbar-rect" d="${pathD}" fill="url(#vbg-${uid}-${vendorKey})"/>` +
            (it.isExpFast
              ? `<path class="vbar-rect vbar-rect-hatch" d="${pathD}" fill="url(#vpat-expfast-${uid})" stroke="rgba(255,255,255,0.45)" stroke-width="0.9"/>`
              : "") +
            `<text class="vbar-val-text" x="${cx.toFixed(1)}" y="${(yTop - 6).toFixed(1)}" ` +
            `text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--mono)" fill="var(--text)">${esc(valText)}</text>` +
            `<line x1="${cx.toFixed(1)}" y1="${yBase.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(yBase + 4).toFixed(1)}" stroke="var(--border)" stroke-width="1.2"/>` +
            `<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="end" ` +
            `transform="rotate(-40 ${labelX.toFixed(1)} ${labelY.toFixed(1)})" font-size="10.5" font-family="var(--sans)">` +
              `<tspan x="${labelX.toFixed(1)}" dy="0" font-weight="600" fill="var(--text)">${esc(mainLbl)}</tspan>` +
              (subLbl ? `<tspan x="${labelX.toFixed(1)}" dy="12" fill="${it.isExpFast ? "var(--accent)" : "var(--muted)"}" font-weight="${it.isExpFast ? "600" : "400"}" font-family="var(--mono)" font-size="9.5">${esc(subLbl)}</tspan>` : "") +
            `</text>` +
            `<rect class="vbar-hit" x="${(padLeft + i * slotW).toFixed(1)}" y="${padTop}" width="${slotW.toFixed(1)}" height="${(plotH + padBottom).toFixed(1)}" fill="transparent"/>` +
          `</g>`
        );
      })
      .join("");

    container.innerHTML =
      `<div class="vbar-legend">${legendHtml}</div>` +
      `<div class="vbar-wrap">` +
        `<div class="vbar-svg-scroll">` +
          `<svg class="vbar-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Wall time bar chart">` +
            `<defs>${defsHtml}</defs>` +
            `<g class="vbar-grid-lines">${gridHtml}</g>` +
            `<g class="vbar-bars">${barsHtml}</g>` +
          `</svg>` +
        `</div>` +
        `<div class="chart-tooltip vbar-tooltip" aria-hidden="true"></div>` +
      `</div>`;

    // Wire interactive hover tooltip
    const wrap = container.querySelector(".vbar-wrap");
    const tooltip = container.querySelector(".vbar-tooltip");
    const groups = container.querySelectorAll(".vbar-group");

    function showTooltip(idx, evt) {
      const it = visible[idx];
      if (!it || !tooltip || !wrap) return;
      const p = VENDOR_PALETTE[it.vendor] || VENDOR_PALETTE.intel;
      const rows = [
        ...(it.category ? [`<div class="tooltip-row"><span class="label">Category</span><strong>${esc(it.category)}</strong></div>`] : []),
        `<div class="tooltip-row"><span class="label">Wall Time</span><strong>${esc(fmtSecFull(it.wall))}</strong></div>`,
      ];
      if (it.speedup != null) {
        rows.push(
          `<div class="tooltip-row"><span class="label">vs Stock 1c</span><strong style="color:var(--green)">${esc(fmtSpeedup(it.speedup))}</strong></div>`
        );
      }
      if (it.scaling != null) {
        rows.push(
          `<div class="tooltip-row"><span class="label">vs Same-CPU 1t</span><strong>${esc(fmtSpeedup(it.scaling))}</strong></div>`
        );
      }
      tooltip.innerHTML =
        `<div class="tooltip-title">` +
          `<span><i class="vbar-swatch" style="background:linear-gradient(180deg,${p.top},${p.bottom});margin-right:6px;vertical-align:-1px"></i>${esc(it.tooltipTitle || it.label)}</span>` +
        `</div>` +
        (it.tooltipBuild ? `<div class="vbar-tip-sub">${esc(it.tooltipBuild)}</div>` : "") +
        rows.join("");
      tooltip.style.display = "block";

      const wrapRect = wrap.getBoundingClientRect();
      let left = evt.clientX - wrapRect.left;
      const top = evt.clientY - wrapRect.top;
      const halfW = (tooltip.offsetWidth || 240) / 2;
      left = Math.max(halfW + 8, Math.min(wrapRect.width - halfW - 8, left));
      tooltip.style.left = left.toFixed(1) + "px";
      tooltip.style.top = Math.max(24, top - 8).toFixed(1) + "px";
    }

    groups.forEach((g) => {
      const idx = Number(g.getAttribute("data-idx"));
      g.addEventListener("mouseenter", (evt) => {
        g.classList.add("is-hovered");
        showTooltip(idx, evt);
      });
      g.addEventListener("mousemove", (evt) => {
        showTooltip(idx, evt);
      });
      g.addEventListener("mouseleave", () => {
        g.classList.remove("is-hovered");
        if (tooltip) tooltip.style.display = "none";
      });
    });
  }

  function fmtMultTick(v) {
    if (v >= 1000) return Math.round(v) + "×";
    if (v >= 1) return (Number.isInteger(v) ? v : Number(v.toFixed(1))) + "×";
    if (v >= 0.01) return Number(v.toFixed(2)) + "×";
    return Number(v.toFixed(3)) + "×";
  }

  function renderGroupedSpeedupChart(container, groups, seriesDefs, opts) {
    if (!container) return;
    const options = opts || {};
    const scale = options.scale === "linear" ? "linear" : "log";
    const emptyText = options.emptyText || "No matching entries.";
    const baselineLabel = options.baselineLabel || "Fastest non-exp_fast = 1.00×";

    container.classList.add("bar-chart-vertical", "bar-chart-grouped");

    if (!groups || !groups.length || !seriesDefs || !seriesDefs.length) {
      container.innerHTML = `<div class="empty">${esc(emptyText)}</div>`;
      return;
    }

    const allVals = [];
    groups.forEach((g) => {
      seriesDefs.forEach((s) => {
        const pt = g.values && g.values[s.key];
        if (pt && pt.rel != null && pt.rel > 0) allVals.push(pt.rel);
      });
    });

    const minVal = allVals.length ? Math.min(...allVals) : 0.01;
    const maxVal = allVals.length ? Math.max(...allVals) : 10;

    let yMin, yMax, ticks;
    if (scale === "linear") {
      yMin = 0;
      const rawStep = maxVal / 5;
      const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-6))));
      const niceSteps = [1, 2, 2.5, 5, 10];
      let step = niceSteps[niceSteps.length - 1] * pow10;
      for (let k = 0; k < niceSteps.length; k++) {
        if (niceSteps[k] * pow10 >= rawStep) {
          step = niceSteps[k] * pow10;
          break;
        }
      }
      yMax = Math.ceil(maxVal / step) * step;
      if (yMax <= 0) yMax = 10;
      ticks = [];
      for (let v = 0; v <= yMax + step * 0.001; v += step) {
        ticks.push(Number(v.toPrecision(6)));
      }
    } else {
      const logBounds = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
      yMin = logBounds[0];
      for (let k = 0; k < logBounds.length; k++) {
        if (logBounds[k] <= minVal * 0.8) yMin = logBounds[k];
      }
      if (yMin > 0.5) yMin = 0.5;
      yMax = logBounds[logBounds.length - 1];
      for (let k = 0; k < logBounds.length; k++) {
        if (logBounds[k] >= maxVal * 1.15) {
          yMax = logBounds[k];
          break;
        }
      }
      if (yMax <= yMin * 2) yMax = yMin * 10;
      const decades = Math.log10(yMax / yMin);
      const tickMults = decades > 4 ? [1, 5] : [1, 2, 5];
      const eStart = Math.floor(Math.log10(yMin)) - 1;
      const eEnd = Math.ceil(Math.log10(yMax)) + 1;
      const tickSet = new Set([yMin, 1, yMax]);
      for (let e = eStart; e <= eEnd; e++) {
        const base = Math.pow(10, e);
        for (let j = 0; j < tickMults.length; j++) {
          const v = Number((tickMults[j] * base).toPrecision(6));
          if (v >= yMin * 0.999 && v <= yMax * 1.001) tickSet.add(v);
        }
      }
      ticks = Array.from(tickSet).sort((a, b) => a - b);
    }

    const nGroups = groups.length;
    const nSeries = seriesDefs.length;
    const barW = 4.5;
    const barGap = 1;
    const groupInnerW = nSeries * barW + (nSeries - 1) * barGap;
    const groupGap = 8.5;
    const groupStep = groupInnerW + groupGap;
    const padTop = 30;
    const plotH = 248;
    const padRight = 18;

    // Dynamically size padLeft & padBottom so full (untruncated) -50° labels never clip
    const angRad = (50 * Math.PI) / 180;
    const cosA = Math.cos(angRad);
    const sinA = Math.sin(angRad);
    let padLeft = 64;
    let padBottom = 132;
    groups.forEach((g, gi) => {
      const mainLen = String(g.label || "").length * 6.3;
      const subLen = String(g.sublabel || "").length * 5.6;
      const maxLen = Math.max(mainLen, subLen);
      const localCenter = gi * groupStep + groupGap / 2 + groupInnerW / 2 + 2;
      const leftOverhang = maxLen * cosA - localCenter + 12;
      if (leftOverhang > padLeft) padLeft = Math.ceil(leftOverhang);
      const downExtent = 10 + maxLen * sinA + (g.sublabel ? 12 * cosA : 0) + 14;
      if (downExtent > padBottom) padBottom = Math.ceil(downExtent);
    });

    const plotW = Math.max(560, nGroups * groupStep);
    const W = padLeft + plotW + padRight;
    const H = padTop + plotH + padBottom;
    const yBase = padTop + plotH;

    const logMin = scale === "log" ? Math.log10(yMin) : 0;
    const logMax = scale === "log" ? Math.log10(yMax) : 1;
    const logSpan = Math.max(logMax - logMin, 1e-6);

    const yForVal = (v) => {
      if (scale === "linear") {
        const frac = Math.max(0, Math.min(1, v / Math.max(yMax, 1e-6)));
        return yBase - frac * plotH;
      }
      const clamped = Math.max(v, yMin);
      const frac = (Math.log10(clamped) - logMin) / logSpan;
      return yBase - Math.max(0, Math.min(1, frac)) * plotH;
    };

    const uid = ++uidCounter;

    // Legend: one color swatch per workload + baseline note
    const legendHtml =
      seriesDefs
        .map(
          (s) =>
            `<span class="vbar-leg-item"><i class="vbar-swatch" style="background:${s.color}"></i>${esc(s.label)}</span>`
        )
        .join("") +
      `<span class="vbar-leg-item vbar-leg-ref"><i class="vbar-swatch-line"></i>${esc(baselineLabel)}</span>`;

    // Diagonal stripe pattern for exp_fast group bars
    const defsHtml =
      `<pattern id="vpat-gef-${uid}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
        `<line x1="0" y1="0" x2="0" y2="4" stroke="rgba(255,255,255,0.38)" stroke-width="1.3"/>` +
      `</pattern>`;

    // Gridlines and Y-axis ticks
    const gridHtml =
      ticks
        .map((v, idx) => {
          const y = yForVal(v);
          const isBase = idx === 0;
          const isRefOne = Math.abs(v - 1) < 1e-6;
          return (
            `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${W - padRight}" y2="${y.toFixed(1)}" ` +
            `stroke="${isRefOne ? "var(--accent)" : "var(--border)"}" ` +
            `stroke-width="${isRefOne ? "1.6" : isBase ? "1.4" : "0.9"}" ` +
            `${isRefOne ? 'stroke-dasharray="5,3" opacity="0.95"' : isBase ? "" : 'stroke-dasharray="3,4" opacity="0.65"'}/>` +
            `<text x="${padLeft - 7}" y="${(y + 3.2).toFixed(1)}" text-anchor="end" ` +
            `font-size="10" font-family="var(--mono)" font-weight="${isRefOne ? "700" : "400"}" ` +
            `fill="${isRefOne ? "var(--accent)" : "var(--muted)"}">${esc(fmtMultTick(v))}</text>`
          );
        })
        .join("") +
      (scale === "linear" && yMax > 1
        ? (() => {
            const y1 = yForVal(1);
            return `<line x1="${padLeft}" y1="${y1.toFixed(1)}" x2="${W - padRight}" y2="${y1.toFixed(1)}" stroke="var(--accent)" stroke-width="1.3" stroke-dasharray="5,3" opacity="0.85"/>`;
          })()
        : "") +
      `<text x="${padLeft - 7}" y="${(padTop - 10).toFixed(1)}" text-anchor="end" ` +
      `font-size="9" font-family="var(--mono)" fill="var(--muted)" opacity="0.9">${scale === "log" ? "log y (×)" : "lin y (×)"}</text>`;

    // Bar groups (each group = 1 run, sorted by Probe Suite Geomean)
    const groupsHtml = groups
      .map((g, gi) => {
        const gLeft = padLeft + gi * groupStep + groupGap / 2;
        const gCenter = gLeft + groupInnerW / 2;
        const bandX = padLeft + gi * groupStep + 1.5;
        const bandW = groupStep - 3;

        const bgFill = g.isExpFast
          ? "rgba(16, 185, 129, 0.08)"
          : gi % 2 === 1
          ? "rgba(148, 163, 184, 0.06)"
          : "transparent";

        const bars = seriesDefs
          .map((s, si) => {
            const pt = g.values && g.values[s.key];
            if (!pt || pt.rel == null || pt.rel <= 0) return "";
            const bx = gLeft + si * (barW + barGap);
            const yTop = Math.min(yBase - 2, yForVal(pt.rel));
            const pathD = barPath(bx, yTop, barW, yBase, 1.4);
            return (
              `<g class="vbar-gbar-item" data-gi="${gi}" data-si="${si}">` +
                `<path class="vbar-gbar-rect" d="${pathD}" fill="${s.color}"/>` +
                (g.isExpFast
                  ? `<path class="vbar-gbar-rect" d="${pathD}" fill="url(#vpat-gef-${uid})" pointer-events="none"/>`
                  : "") +
                `<rect class="vbar-gbar-hit" x="${(bx - 0.5).toFixed(1)}" y="${padTop}" width="${(barW + barGap).toFixed(1)}" height="${plotH}" fill="transparent"/>` +
              `</g>`
            );
          })
          .join("");

        const gmText =
          g.geomeanRel != null
            ? g.geomeanRel >= 10
              ? g.geomeanRel.toFixed(1) + "×"
              : g.geomeanRel >= 0.1
              ? g.geomeanRel.toFixed(2) + "×"
              : g.geomeanRel.toFixed(2) + "×"
            : "";
        const mainLbl = String(g.label || "");
        const subLbl = g.sublabel ? String(g.sublabel) : "";
        const labelX = gCenter + 2;
        const labelY = yBase + 10;

        return (
          `<g class="vbar-ggroup${g.isExpFast ? " is-expfast" : ""}" data-gi="${gi}">` +
            `<rect class="vbar-gband" x="${bandX.toFixed(1)}" y="${padTop - 2}" width="${bandW.toFixed(1)}" height="${plotH + 2}" rx="3" fill="${bgFill}"/>` +
            (g.isExpFast
              ? `<rect x="${bandX.toFixed(1)}" y="${padTop - 2}" width="${bandW.toFixed(1)}" height="2.5" rx="1" fill="#10b981"/>`
              : "") +
            (gmText
              ? `<text class="vbar-gm-lbl" x="${gCenter.toFixed(1)}" y="${(padTop - 8).toFixed(1)}" text-anchor="middle" ` +
                `font-size="8.5" font-weight="700" font-family="var(--mono)" fill="${g.isExpFast ? "#10b981" : "var(--text)"}">${esc(gmText)}</text>`
              : "") +
            bars +
            `<line x1="${gCenter.toFixed(1)}" y1="${yBase.toFixed(1)}" x2="${gCenter.toFixed(1)}" y2="${(yBase + 4).toFixed(1)}" stroke="var(--border)" stroke-width="1"/>` +
            `<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="end" ` +
            `transform="rotate(-50 ${labelX.toFixed(1)} ${labelY.toFixed(1)})" font-size="9.5" font-family="var(--sans)">` +
              `<tspan x="${labelX.toFixed(1)}" dy="0" font-weight="600" fill="var(--text)">${esc(mainLbl)}</tspan>` +
              (subLbl
                ? `<tspan x="${labelX.toFixed(1)}" dy="10.5" fill="${g.isExpFast ? "#10b981" : "var(--muted)"}" font-weight="${g.isExpFast ? "700" : "400"}" font-family="var(--mono)" font-size="8.5">${esc(subLbl)}</tspan>`
                : "") +
            `</text>` +
            `<rect class="vbar-glabel-hit" data-gi="${gi}" x="${bandX.toFixed(1)}" y="${yBase}" width="${bandW.toFixed(1)}" height="${padBottom}" fill="transparent"/>` +
          `</g>`
        );
      })
      .join("");

    container.innerHTML =
      `<div class="vbar-legend">${legendHtml}</div>` +
      `<div class="vbar-wrap">` +
        `<div class="vbar-svg-scroll">` +
          `<svg class="vbar-svg vbar-svg-grouped" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grouped relative speed bar chart across all workloads">` +
            `<defs>${defsHtml}</defs>` +
            `<g class="vbar-grid-lines">${gridHtml}</g>` +
            `<g class="vbar-bars">${groupsHtml}</g>` +
          `</svg>` +
        `</div>` +
        `<div class="chart-tooltip vbar-tooltip vbar-g-tooltip" aria-hidden="true"></div>` +
      `</div>`;

    const wrap = container.querySelector(".vbar-wrap");
    const tooltip = container.querySelector(".vbar-tooltip");

    function showGroupTooltip(gi, activeSi, evt) {
      const g = groups[gi];
      if (!g || !tooltip || !wrap) return;
      const rowsHtml = seriesDefs
        .map((s, si) => {
          const pt = g.values && g.values[s.key];
          const isAct = si === activeSi;
          const valStr = pt && pt.rel != null
            ? `${fmtSpeedup(pt.rel)} <span class="vbar-tip-wall">(${fmtSecFull(pt.wall)})</span>`
            : `<span class="vbar-tip-wall">—</span>`;
          return (
            `<div class="tooltip-row${isAct ? " is-active-row" : ""}">` +
              `<span class="label"><i class="vbar-swatch" style="background:${s.color};margin-right:5px;vertical-align:-1px"></i>${esc(s.label)}</span>` +
              `<strong>${valStr}</strong>` +
            `</div>`
          );
        })
        .join("");

      const gmRow = g.geomeanRel != null
        ? `<div class="tooltip-row vbar-tip-gm"><span class="label">Probe Geomean</span><strong>${esc(fmtSpeedup(g.geomeanRel))} <span class="vbar-tip-wall">(${esc(fmtSecFull(g.geomeanWall))})</span></strong></div>`
        : "";

      tooltip.innerHTML =
        `<div class="tooltip-title">${esc(g.tooltipTitle || g.label)}</div>` +
        (g.tooltipBuild ? `<div class="vbar-tip-sub">${esc(g.tooltipBuild)} · ${esc(g.category || "")}</div>` : "") +
        `<div class="vbar-tip-sub">Relative speed vs ${esc(baselineLabel)}</div>` +
        gmRow +
        rowsHtml;
      tooltip.style.display = "block";

      const wrapRect = wrap.getBoundingClientRect();
      let left = evt.clientX - wrapRect.left;
      const top = evt.clientY - wrapRect.top;
      const halfW = (tooltip.offsetWidth || 280) / 2;
      left = Math.max(halfW + 8, Math.min(wrapRect.width - halfW - 8, left));
      tooltip.style.left = left.toFixed(1) + "px";
      tooltip.style.top = Math.max(24, top - 10).toFixed(1) + "px";
    }

    function hideTooltip() {
      if (tooltip) tooltip.style.display = "none";
      container.querySelectorAll(".vbar-gbar-item.is-hovered, .vbar-ggroup.is-hovered").forEach((el) =>
        el.classList.remove("is-hovered")
      );
    }

    container.querySelectorAll(".vbar-gbar-item").forEach((el) => {
      const gi = Number(el.getAttribute("data-gi"));
      const si = Number(el.getAttribute("data-si"));
      el.addEventListener("mouseenter", (evt) => {
        hideTooltip();
        el.classList.add("is-hovered");
        const grp = el.closest(".vbar-ggroup");
        if (grp) grp.classList.add("is-hovered");
        showGroupTooltip(gi, si, evt);
      });
      el.addEventListener("mousemove", (evt) => showGroupTooltip(gi, si, evt));
      el.addEventListener("mouseleave", hideTooltip);
    });

    container.querySelectorAll(".vbar-glabel-hit").forEach((el) => {
      const gi = Number(el.getAttribute("data-gi"));
      el.addEventListener("mouseenter", (evt) => {
        hideTooltip();
        const grp = el.closest(".vbar-ggroup");
        if (grp) grp.classList.add("is-hovered");
        showGroupTooltip(gi, -1, evt);
      });
      el.addEventListener("mousemove", (evt) => showGroupTooltip(gi, -1, evt));
      el.addEventListener("mouseleave", hideTooltip);
    });
  }

  global.NgspiceBarChart = {
    render,
    renderGroupedSpeedupChart,
    classifyVendor,
    compactCpuName,
    VENDOR_PALETTE,
  };
})(window);
