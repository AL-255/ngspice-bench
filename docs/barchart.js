(function (global) {
  "use strict";

  const VENDOR_PALETTE = {
    amd: { label: "AMD (opt KLU)", top: "#ef4444", bottom: "#b91c1c" },
    "amd-muted": { label: "AMD (Sparse / Stock)", top: "#fb923c", bottom: "#ea580c" },
    apple: { label: "Apple Silicon (opt KLU)", top: "#4b5563", bottom: "#1f2937" },
    "apple-muted": { label: "Apple Silicon (Sparse / Stock)", top: "#94a3b8", bottom: "#64748b" },
    spectre: { label: "Spectre X", top: "#9333ea", bottom: "#6d28d9" },
    cuda: { label: "CUDA", top: "#84cc16", bottom: "#65a30d" },
    intel: { label: "Intel (opt KLU)", top: "#3b82f6", bottom: "#1d4ed8" },
    "intel-muted": { label: "Intel (Sparse / Stock)", top: "#93c5fd", bottom: "#60a5fa" },
  };

  const LEGEND_ORDER = [
    "amd",
    "amd-muted",
    "apple",
    "apple-muted",
    "spectre",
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
    if (bname.includes("cuda") || gref.includes("cuda")) return "cuda";
    const isMuted = bname.includes("stock") || solver === "sparse";
    const cpu = String((e && e.host && e.host.cpu_model) || "").toLowerCase();
    if (cpu.includes("apple") || /\bm[1-9]\b/.test(cpu)) {
      return isMuted ? "apple-muted" : "apple";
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

  function niceAxis(maxVal) {
    const safeMax = Math.max(maxVal || 0, 0.01);
    const rawStep = safeMax / 4.2;
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const mults = [1, 2, 2.5, 5, 10];
    let step = mag * 10;
    for (let i = 0; i < mults.length; i++) {
      if (mults[i] * mag >= rawStep) {
        step = mults[i] * mag;
        break;
      }
    }
    const yMax = Math.ceil((safeMax * 1.1) / step) * step;
    const ticks = [];
    for (let v = 0; v <= yMax + step * 0.001; v += step) {
      ticks.push(v);
    }
    return { yMax, step, ticks };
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
    const maxWall = Math.max(...visible.map((it) => it.wall || 0), 0.01);
    const axis = niceAxis(maxWall);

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
    const legendHtml = LEGEND_ORDER.filter((k) => present.has(k))
      .map((k) => {
        const p = VENDOR_PALETTE[k];
        return `<span class="vbar-leg-item"><i class="vbar-swatch" style="background:linear-gradient(180deg,${p.top},${p.bottom})"></i>${esc(p.label)}</span>`;
      })
      .join("");

    // SVG gradient defs
    const defsHtml = Object.entries(VENDOR_PALETTE)
      .map(
        ([k, p]) =>
          `<linearGradient id="vbg-${uid}-${k}" x1="0" y1="0" x2="0" y2="1">` +
          `<stop offset="0%" stop-color="${p.top}"/><stop offset="100%" stop-color="${p.bottom}"/>` +
          `</linearGradient>`
      )
      .join("");

    // Gridlines and Y-axis ticks
    const gridHtml = axis.ticks
      .map((v) => {
        const y = yBase - (v / axis.yMax) * plotH;
        const isZero = Math.abs(v) < 1e-9;
        const lbl = axis.step < 1 ? v.toFixed(1) + " s" : Math.round(v) + " s";
        return (
          `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${W - padRight}" y2="${y.toFixed(1)}" ` +
          `stroke="var(--border)" stroke-width="${isZero ? "1.5" : "1"}" ` +
          `${isZero ? "" : 'stroke-dasharray="3,4" opacity="0.75"'}/>` +
          `<text x="${padLeft - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" ` +
          `font-size="11" font-family="var(--mono)" fill="var(--muted)">${esc(lbl)}</text>`
        );
      })
      .join("");

    // Bars, top value labels, bottom ticks, angled X-axis labels, and hit zones
    const barsHtml = visible
      .map((it, i) => {
        const cx = padLeft + (i + 0.5) * slotW;
        const x = cx - barW / 2;
        const wall = Math.max(0, it.wall || 0);
        const hPx = wall > 0 ? Math.max(3, (wall / axis.yMax) * plotH) : 0;
        const yTop = yBase - hPx;
        const vendorKey = VENDOR_PALETTE[it.vendor] ? it.vendor : "intel";
        const pathD = barPath(x, yTop, barW, yBase, rx);
        const valText = fmtSecShort(it.wall);
        const mainLbl = truncate(it.label, 20);
        const subLbl = it.sublabel ? truncate(it.sublabel, 16) : "";
        const labelX = cx + 2;
        const labelY = yBase + 12;

        return (
          `<g class="vbar-group" data-idx="${i}">` +
            `<path class="vbar-rect" d="${pathD}" fill="url(#vbg-${uid}-${vendorKey})"/>` +
            `<text class="vbar-val-text" x="${cx.toFixed(1)}" y="${(yTop - 6).toFixed(1)}" ` +
            `text-anchor="middle" font-size="10.5" font-weight="700" font-family="var(--mono)" fill="var(--text)">${esc(valText)}</text>` +
            `<line x1="${cx.toFixed(1)}" y1="${yBase.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(yBase + 4).toFixed(1)}" stroke="var(--border)" stroke-width="1.2"/>` +
            `<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="end" ` +
            `transform="rotate(-40 ${labelX.toFixed(1)} ${labelY.toFixed(1)})" font-size="10.5" font-family="var(--sans)">` +
              `<tspan x="${labelX.toFixed(1)}" dy="0" font-weight="600" fill="var(--text)">${esc(mainLbl)}</tspan>` +
              (subLbl ? `<tspan x="${labelX.toFixed(1)}" dy="12" fill="var(--muted)" font-family="var(--mono)" font-size="9.5">${esc(subLbl)}</tspan>` : "") +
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

  global.NgspiceBarChart = {
    render,
    classifyVendor,
    compactCpuName,
    VENDOR_PALETTE,
  };
})(window);
