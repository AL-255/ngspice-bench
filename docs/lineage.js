/* Interactive Git Branch Tree & Optimization Lineage Viewer for AL-255/ngspice-sf-mirror */
(function () {
  'use strict';

  const DATA_URL = 'data/lineage.json?v=6';

  const state = {
    data: null,
    granularity: 'milestones', // 'milestones' | 'full'
    branchFilter: 'all',       // 'all' | branch id
    categoryFilter: 'all',     // 'all' | category id
    searchQuery: '',
    expanded: new Set(),
    bySha: new Map(),
    branchById: new Map(),
    resizeObserver: null,
    lastLayout: null,
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtInt(n) {
    return Number(n || 0).toLocaleString('en-US');
  }

  /* Format inline text: preserve $...$ / $$...$$ math and `code` spans while supporting **bold** and *italic* across them */
  function formatInlineRichText(str) {
    const raw = String(str == null ? '' : str);
    if (!raw) return '';
    const placeholders = [];
    const protectedStr = raw.replace(
      /(\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\\])+\$|`[^`\n]+`)/g,
      (match) => {
        const idx = placeholders.length;
        if (match.startsWith('`') && match.endsWith('`')) {
          placeholders.push(`<code>${esc(match.slice(1, -1))}</code>`);
        } else {
          placeholders.push(esc(match));
        }
        return `\uE000${idx}\uE001`;
      }
    );
    let html = formatProseFormatting(protectedStr);
    html = html.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)]);
    return html;
  }

  function formatProseFormatting(text) {
    let s = esc(text);
    // Convert **bold** -> <strong>bold</strong>
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    // Convert word-bounded *italic* -> <em>italic</em> (never matches spaced multiplication like 2 * 3 * 4)
    s = s.replace(/(^|[\s(\[{—–\-:,;])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?=$|[\s)\]}.,;:!?—–\-])/g, '$1<em>$2</em>');
    return s;
  }

  function formatParagraphsHtml(str) {
    const raw = String(str == null ? '' : str).trim();
    if (!raw) return '';
    const paras = raw.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
    return paras.map((p) => `<p>${formatInlineRichText(p.replace(/\s*\n\s*/g, ' '))}</p>`).join('');
  }

  function sanitizeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const u = url.trim();
    if (/^https?:\/\/\S+$/i.test(u)) return u;
    return '';
  }

  function cleanDisplayLatex(latex) {
    return String(latex == null ? '' : latex)
      .trim()
      .replace(/^\$\$\s*/, '')
      .replace(/\s*\$\$$/, '')
      .trim();
  }

  let graphResyncRaf = 0;
  function scheduleGraphResync() {
    if (graphResyncRaf) return;
    graphResyncRaf = requestAnimationFrame(() => {
      graphResyncRaf = 0;
      drawGraphSvg();
    });
  }

  /* Render all display equations (.eq-math[data-latex]) and inline $...$ math inside container */
  function renderMathInContainer(container) {
    if (!container) return;
    const hasKatex = typeof window.katex !== 'undefined' && typeof window.katex.render === 'function';
    const hasAutoRender = typeof window.renderMathInElement === 'function';
    let didRender = false;

    if (hasKatex) {
      container.querySelectorAll('.eq-math[data-latex]').forEach((el) => {
        if (el.dataset.mathRendered === '1') return;
        const latex = cleanDisplayLatex(el.dataset.latex);
        if (!latex) return;
        try {
          window.katex.render(latex, el, {
            displayMode: true,
            throwOnError: false,
            strict: 'ignore',
          });
          el.dataset.mathRendered = '1';
          el.classList.add('is-rendered');
          didRender = true;
        } catch (err) {
          console.warn('KaTeX display render error:', err);
        }
      });
    }

    if (hasAutoRender) {
      container.querySelectorAll('.commit-details').forEach((det) => {
        if (det.dataset.inlineMathRendered === '1') return;
        try {
          window.renderMathInElement(det, {
            delimiters: [
              { left: '$$', right: '$$', display: true },
              { left: '$', right: '$', display: false },
            ],
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
            ignoredClasses: ['eq-math'],
            throwOnError: false,
            strict: 'ignore',
          });
          det.dataset.inlineMathRendered = '1';
          didRender = true;
        } catch (err) {
          console.warn('KaTeX inline auto-render error:', err);
        }
      });
    }

    if (didRender) {
      // Force style/layout flush so newly inserted KaTeX glyphs trigger webfont loads
      void container.offsetHeight;
      scheduleGraphResync();
      setTimeout(scheduleGraphResync, 80);
      setTimeout(scheduleGraphResync, 250);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          scheduleGraphResync();
        }).catch(() => {});
      }
    }
  }

  function wireKatexReadyCallbacks() {
    const rerender = () => {
      const rowsEl = document.getElementById('lineage-rows');
      if (rowsEl) renderMathInContainer(rowsEl);
    };
    ['katex-js', 'katex-autorender-js'].forEach((id) => {
      const sc = document.getElementById(id);
      if (sc) sc.addEventListener('load', rerender);
    });
    window.addEventListener('load', rerender);
    if (document.fonts) {
      if (typeof document.fonts.addEventListener === 'function') {
        document.fonts.addEventListener('loadingdone', scheduleGraphResync);
      }
      if (document.fonts.ready) {
        document.fonts.ready.then(scheduleGraphResync).catch(() => {});
      }
    }
  }

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function initThemeToggle() {
    const b = document.getElementById('theme');
    if (!b) return;
    b.addEventListener('click', function () {
      const r = document.documentElement;
      const isDark = r.dataset.theme
        ? r.dataset.theme === 'dark'
        : window.matchMedia('(prefers-color-scheme: dark)').matches;
      r.dataset.theme = isDark ? 'light' : 'dark';
      try { localStorage.setItem('ngspice-bench-theme', r.dataset.theme); } catch (e) {}
    });
  }

  /* Compute full ancestor closure of a branch tip using full parent links */
  function getBranchAncestorSet(branchId) {
    const b = state.branchById.get(branchId);
    if (!b) return new Set();
    const seen = new Set();
    const stack = [b.tip_sha];
    while (stack.length) {
      const sha = stack.pop();
      if (seen.has(sha)) continue;
      seen.add(sha);
      const c = state.bySha.get(sha);
      if (c && c.parents) {
        for (const p of c.parents) {
          if (!seen.has(p) && state.bySha.has(p)) stack.push(p);
        }
      }
    }
    return seen;
  }

  /* Dynamically contract DAG parents onto a visible subset of commits, with transitive reduction */
  function buildVisibleParents(visCommits, useMilestoneBase) {
    const visSet = new Set(visCommits.map((c) => c.sha));
    const directMap = new Map();
    const skippedEdgeSet = new Set(); // "child->parent" if hidden nodes were skipped

    function baseParents(sha) {
      const c = state.bySha.get(sha);
      if (!c) return [];
      if (useMilestoneBase && c.milestone && c.milestone_parents) {
        return c.milestone_parents;
      }
      return c.parents || [];
    }

    for (const c of visCommits) {
      const rawPs = baseParents(c.sha);
      const found = [];
      const foundSet = new Set();
      const seenHidden = new Set();
      // Stack items: [sha, hoppedHidden]
      const stack = [];
      for (let i = rawPs.length - 1; i >= 0; i--) {
        stack.push([rawPs[i], false]);
      }
      while (stack.length) {
        const [p, hopped] = stack.pop();
        if (visSet.has(p)) {
          if (!foundSet.has(p)) {
            foundSet.add(p);
            found.push(p);
            if (hopped) skippedEdgeSet.add(c.sha + '->' + p);
          }
        } else if (!seenHidden.has(p)) {
          seenHidden.add(p);
          const gps = baseParents(p);
          for (let j = gps.length - 1; j >= 0; j--) {
            stack.push([gps[j], true]);
          }
        }
      }
      directMap.set(c.sha, found);
    }

    // Transitive reduction when a node has >= 2 visible parents
    const ancCache = new Map();
    function getAllAnc(sha) {
      if (ancCache.has(sha)) return ancCache.get(sha);
      const s = new Set();
      const ps = directMap.get(sha) || [];
      for (const p of ps) {
        s.add(p);
        for (const a of getAllAnc(p)) s.add(a);
      }
      ancCache.set(sha, s);
      return s;
    }

    const reduced = new Map();
    for (const c of visCommits) {
      const ps = directMap.get(c.sha) || [];
      if (ps.length <= 1) {
        reduced.set(c.sha, ps);
      } else {
        const kept = [];
        for (const p of ps) {
          let redundant = false;
          for (const other of ps) {
            if (other !== p && getAllAnc(other).has(p)) {
              redundant = true;
              break;
            }
          }
          if (!redundant) kept.push(p);
        }
        reduced.set(c.sha, kept);
      }
    }
    return { parentsMap: reduced, skippedEdgeSet };
  }

  /* High-level horizontal Branch Architecture Map */
  function renderBranchOverview() {
    const svg = document.getElementById('branch-overview-svg');
    if (!svg || !state.data) return;
    svg.innerHTML = '';

    const W = 1180;
    const H = 490;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    // Curated horizontal layout matching the real git topology (with non-overlapping note placements)
    const nodes = [
      // y coordinates for 12 horizontal tracks (master + zen4 share center spine y=334)
      { id: 'opt/latency-periodic',        y: 34,  x0: 965, x1: 1148, forkY: 70,  note: 'Periodic Cache + Envelope (1.30–1.55× 300ns SLS)', noteSide: 'left' },
      { id: 'opt/latency',                 y: 70,  x0: 910, x1: 1060, forkY: 106, note: 'CCC Multirate + MT-COMPFAST + DD Skip', noteSide: 'left' },
      { id: 'opt/universal',               y: 106, x0: 845, x1: 1015, forkY: 144, note: '3-Layer Unified: x86 / ARM64 / SME2 / CUDA', noteSide: 'left' },
      { id: 'opt/AHJ11488B',               y: 144, x0: 755, x1: 895,  forkY: 182, note: 'N1X 6×128b + SVE (103.9× 1c)', noteSide: 'right' },
      { id: 'opt/domain-decomposite',      y: 182, x0: 655, x1: 795,  forkY: 220, note: 'DD v9 Hub-CCC + Fused GMRES (31.9s @ 32c)', noteSide: 'right' },
      { id: 'opt/experiment-MT',           y: 220, x0: 565, x1: 700,  forkY: 258, note: 'Zero-TLS + Fork-PVT + Parareal (17.2s Hero)', noteSide: 'right' },
      { id: 'opt/experiment-1T',           y: 258, x0: 465, x1: 610,  forkY: 334, note: 'JIT LU, PVT-VM, XSPICE (104.3× 1c Zen 5)', noteSide: 'right' },
      { id: 'feat/spectre-compat',         y: 296, x0: 155, x1: 355,  forkY: 334, mergeX: 395, mergeY: 334, note: 'Spectre .scs + OSDI', noteSide: 'right' },
      { id: 'opt/zen4-transient',          y: 334, x0: 155, x1: 535,  forkY: 334, note: 'Stages 2–12 + MC Waves 1–3B + 96c+', noteSide: 'below' },
      { id: 'opt/cuda',                    y: 378, x0: 490, x1: 685,  forkY: 334, note: 'CUDA Schur KLU (2c) → folded in universal', noteSide: 'right' },
      { id: 'opt/apple-silicon-transient', y: 420, x0: 285, x1: 815,  forkY: 334, note: 'Stages A–I.2 NEON + SME2 FMOPA (13.5× M6)', noteSide: 'right' },
      { id: 'opt/apple-silicon-gpu',       y: 462, x0: 715, x1: 945,  forkY: 420, note: 'Metal 4 Ozaki-II FP64 GPU (50.1s 24-GPU)', noteSide: 'right' },
    ];

    const rootX = 110;
    const rootY = 334;

    // Subtle horizontal guide lines
    const guidesG = svgEl('g', { class: 'ov-guides' });
    for (const n of nodes) {
      guidesG.appendChild(svgEl('line', {
        x1: 24, y1: n.y, x2: W - 20, y2: n.y,
        class: 'ov-guide-line',
      }));
    }
    svg.appendChild(guidesG);

    // Cross-branch periodic merges from opt/zen4-transient -> opt/apple-silicon-transient
    const zenToAppleMerges = [
      { x: 345, label: 'Stg 9–10' },
      { x: 390, label: 'Stg 11–12' },
      { x: 435, label: 'MC W1–2' },
      { x: 480, label: 'MC W3/3B' },
    ];
    const mergesG = svgEl('g', { class: 'ov-merges' });
    for (const m of zenToAppleMerges) {
      const active = state.branchFilter === 'all' ||
        state.branchFilter === 'opt/apple-silicon-transient' ||
        state.branchFilter === 'opt/zen4-transient';
      const path = svgEl('path', {
        d: `M ${m.x} 334 C ${m.x} 376, ${m.x + 16} 378, ${m.x + 20} 420`,
        fill: 'none',
        stroke: '#0f766e',
        'stroke-width': 1.6,
        'stroke-dasharray': '4 3',
        opacity: active ? 0.65 : 0.16,
      });
      mergesG.appendChild(path);
      mergesG.appendChild(svgEl('circle', {
        cx: m.x + 20, cy: 420, r: 3.3,
        fill: 'var(--surface)', stroke: '#0f766e', 'stroke-width': 1.8,
        opacity: active ? 0.9 : 0.2,
      }));
    }

    // Feature-fold convergence arcs from opt/apple-silicon-transient (SME2/NEON) and opt/cuda -> opt/universal
    const universalFolds = [
      { fromBranch: 'opt/apple-silicon-transient', x0: 815, y0: 420, x1: 970,  y1: 106, bendX: 970,  color: '#0f766e' },
      { fromBranch: 'opt/cuda',                    x0: 685, y0: 378, x1: 1002, y1: 106, bendX: 1002, color: '#16a34a' },
    ];
    for (const f of universalFolds) {
      const active = state.branchFilter === 'all' ||
        state.branchFilter === 'opt/universal' ||
        state.branchFilter === f.fromBranch;
      mergesG.appendChild(svgEl('path', {
        d: `M ${f.x0} ${f.y0} C ${f.bendX} ${f.y0}, ${f.bendX} ${f.y1 + 52}, ${f.x1} ${f.y1}`,
        fill: 'none',
        stroke: f.color,
        'stroke-width': 1.8,
        'stroke-dasharray': '5 4',
        opacity: active ? 0.65 : 0.14,
      }));
      mergesG.appendChild(svgEl('circle', {
        cx: f.x1, cy: f.y1, r: 3.8,
        fill: 'var(--surface)', stroke: f.color, 'stroke-width': 2,
        opacity: active ? 0.95 : 0.2,
      }));
    }
    svg.appendChild(mergesG);

    // Draw each branch curve + spine + clickable group
    const branchesG = svgEl('g', { class: 'ov-branches' });
    const labelsG = svgEl('g', { class: 'ov-labels' });
    for (const n of nodes) {
      const b = state.branchById.get(n.id);
      if (!b) continue;
      const isSelected = state.branchFilter === n.id;
      const isDim = state.branchFilter !== 'all' && !isSelected;

      const g = svgEl('g', {
        class: 'ov-branch-group' + (isSelected ? ' is-selected' : '') + (isDim ? ' is-dim' : ''),
        'data-branch': n.id,
        tabindex: '0',
        role: 'button',
        'aria-label': `Filter lineage by ${b.label}`,
      });

      // Fork connector from parent branch
      const forkStartX = n.id === 'opt/zen4-transient' || n.id === 'feat/spectre-compat'
        ? rootX
        : n.x0 - 36;
      if (n.forkY === n.y) {
        g.appendChild(svgEl('line', {
          x1: forkStartX, y1: n.y, x2: n.x0, y2: n.y,
          stroke: b.color, 'stroke-width': isSelected ? 4.5 : 3.2,
        }));
      } else {
        const mx = (forkStartX + n.x0) / 2;
        g.appendChild(svgEl('path', {
          d: `M ${forkStartX} ${n.forkY} C ${mx} ${n.forkY}, ${mx} ${n.y}, ${n.x0} ${n.y}`,
          fill: 'none', stroke: b.color, 'stroke-width': isSelected ? 4.2 : 2.8,
        }));
      }

      // Main branch segment
      g.appendChild(svgEl('line', {
        x1: n.x0, y1: n.y, x2: n.x1, y2: n.y,
        stroke: b.color, 'stroke-width': isSelected ? 5 : 3.5, 'stroke-linecap': 'round',
      }));

      // Merge-back connector (feat/spectre-compat -> opt/zen4-transient)
      if (n.mergeX) {
        const mx = (n.x1 + n.mergeX) / 2;
        g.appendChild(svgEl('path', {
          d: `M ${n.x1} ${n.y} C ${mx} ${n.y}, ${mx} ${n.mergeY}, ${n.mergeX} ${n.mergeY}`,
          fill: 'none', stroke: b.color, 'stroke-width': 2.2, 'stroke-dasharray': '4 3',
        }));
        g.appendChild(svgEl('circle', {
          cx: n.mergeX, cy: n.mergeY, r: 4.5,
          fill: 'var(--surface)', stroke: b.color, 'stroke-width': 2.2,
        }));
      }

      // Tip dot
      g.appendChild(svgEl('circle', {
        cx: n.x1, cy: n.y, r: isSelected ? 6.5 : 5.2,
        fill: b.color, stroke: 'var(--surface)', 'stroke-width': 2,
      }));

      // Branch label pill + semi-transparent backdrop behind note text (drawn in labelsG above curves!)
      const lblGroup = svgEl('g', {
        class: 'ov-branch-group' + (isSelected ? ' is-selected' : '') + (isDim ? ' is-dim' : ''),
      });
      const labelText = `${b.short_label}`;
      const pillW = Math.max(96, labelText.length * 7.2 + 20);
      const pillH = 20;
      const pillX = Math.min(n.x0 + 4, W - pillW - 14);
      const pillY = n.y - 25;

      lblGroup.appendChild(svgEl('rect', {
        x: pillX, y: pillY, width: pillW, height: pillH, rx: 10,
        fill: b.color, opacity: isSelected ? 1 : 0.94,
      }));
      lblGroup.appendChild(svgEl('text', {
        x: pillX + pillW / 2, y: pillY + 13.5,
        'text-anchor': 'middle',
        fill: '#ffffff',
        'font-size': '10.8',
        'font-weight': '700',
        'font-family': 'var(--mono)',
      }, labelText));

      // Annotation note with subtle surface backdrop so crossing curves never obscure readability
      const noteW = Math.round(n.note.length * 5.95 + 12);
      let noteX = pillX + pillW + 6;
      let noteY = pillY + 2;
      if (n.noteSide === 'below') {
        noteX = pillX;
        noteY = n.y + 6;
      } else if (n.noteSide === 'left' || noteX + noteW > W - 8) {
        noteX = Math.max(16, pillX - noteW - 8);
      }

      lblGroup.appendChild(svgEl('rect', {
        x: noteX - 3, y: noteY, width: noteW, height: 17, rx: 5,
        fill: 'var(--surface)', opacity: 0.88,
      }));
      lblGroup.appendChild(svgEl('text', {
        x: noteX + 3, y: noteY + 12,
        class: 'ov-note-text',
        'font-size': '10.6',
      }, n.note));

      // Generous invisible hit area for effortless clicking
      const hitRect = svgEl('rect', {
        x: Math.min(forkStartX, pillX, noteX) - 4,
        y: Math.min(pillY, noteY) - 2,
        width: Math.max(n.x1, pillX + pillW, noteX + noteW) - Math.min(forkStartX, pillX, noteX) + 10,
        height: 36,
        fill: 'transparent',
      });
      lblGroup.appendChild(hitRect);

      const onActivate = () => {
        setBranchFilter(state.branchFilter === n.id ? 'all' : n.id);
      };
      g.addEventListener('click', onActivate);
      lblGroup.addEventListener('click', onActivate);
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          onActivate();
        }
      });

      branchesG.appendChild(g);
      labelsG.appendChild(lblGroup);
    }
    svg.appendChild(branchesG);
    svg.appendChild(labelsG);

    // Draw master / ngspice-47 root node last so it sits crisply on top
    const rootG = svgEl('g', {
      class: 'ov-branch-group' + (state.branchFilter === 'master' ? ' is-selected' : ''),
      tabindex: '0',
      role: 'button',
      'aria-label': 'Filter by master (ngspice-47) baseline',
    });
    rootG.appendChild(svgEl('circle', {
      cx: rootX, cy: rootY, r: 9.5,
      fill: '#64748b', opacity: 0.2,
    }));
    rootG.appendChild(svgEl('circle', {
      cx: rootX, cy: rootY, r: 6.2,
      fill: '#64748b', stroke: 'var(--surface)', 'stroke-width': 2.2,
    }));
    rootG.appendChild(svgEl('rect', {
      x: 16, y: rootY - 26, width: 108, height: 20, rx: 10,
      fill: '#64748b',
    }));
    rootG.appendChild(svgEl('text', {
      x: 70, y: rootY - 12.5,
      'text-anchor': 'middle', fill: '#ffffff',
      'font-size': '10.8', 'font-weight': '700', 'font-family': 'var(--mono)',
    }, 'ngspice-47'));
    rootG.appendChild(svgEl('text', {
      x: 70, y: rootY + 21,
      'text-anchor': 'middle', class: 'ov-note-text',
      'font-size': '10.2', 'font-family': 'var(--mono)',
    }, 'a80f6e3e9'));
    rootG.addEventListener('click', () => setBranchFilter('all'));
    svg.appendChild(rootG);
  }

  function renderBranchPills() {
    const wrap = document.getElementById('branch-pills');
    const allBtn = document.getElementById('btn-all-branches');
    if (!wrap || !state.data) return;

    if (allBtn) {
      allBtn.classList.toggle('active', state.branchFilter === 'all');
    }

    wrap.innerHTML = '';
    for (const b of state.data.branches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'branch-filter-pill' + (state.branchFilter === b.id ? ' active' : '');
      btn.style.setProperty('--branch-color', b.color);
      btn.title = `${b.label} — ${b.summary}`;
      const count = state.granularity === 'milestones' ? b.milestone_count : b.commit_count;
      btn.innerHTML =
        `<span class="bfp-dot" style="background:${esc(b.color)}"></span>` +
        `<span class="bfp-name">${esc(b.label)}</span>` +
        `<span class="bfp-meta">${esc(b.arch)} &middot; ${count}</span>`;
      btn.addEventListener('click', () => {
        setBranchFilter(state.branchFilter === b.id ? 'all' : b.id);
      });
      wrap.appendChild(btn);
    }
  }

  function setBranchFilter(branchId) {
    state.branchFilter = branchId;
    renderBranchOverview();
    renderBranchPills();
    renderTree();
  }

  /* Filter commits based on current granularity, branch, category, and search query */
  function getFilteredCommits() {
    const all = state.data.commits;
    const useMs = state.granularity === 'milestones';
    const branchAncestors = state.branchFilter !== 'all'
      ? getBranchAncestorSet(state.branchFilter)
      : null;
    const q = state.searchQuery.trim().toLowerCase();
    const cat = state.categoryFilter;

    const list = [];
    for (const c of all) {
      if (useMs && !c.milestone) continue;
      if (branchAncestors && !branchAncestors.has(c.sha)) continue;
      if (cat !== 'all' && !(c.categories && c.categories.includes(cat))) continue;
      if (q) {
        const hay = [
          c.sha, c.branch, c.stage, c.title, c.subject, c.annotation,
          c.algorithm_overview || '',
          c.invariants || '',
          (c.mechanism_steps || []).join(' '),
          (c.equations || []).map((eq) => `${eq.label || ''} ${eq.explanation || ''}`).join(' '),
          (c.citations || []).map((cit) => `${cit.authors || ''} ${cit.title || ''} ${cit.venue || ''} ${cit.year || ''}`).join(' '),
          (c.highlights || []).join(' '),
          (c.categories || []).join(' '),
          (c.stats && c.stats.top_files ? c.stats.top_files.join(' ') : ''),
          (c.benchmarks || []).map((b) => b.label).join(' '),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push(c);
    }
    return list;
  }

  /* Classic collision-free Git Graph lane allocator */
  function computeGitGraphLayout(visCommits, parentsMap) {
    const activeLanes = []; // activeLanes[col] = sha | null
    const rowCols = new Map(); // sha -> col
    const edges = []; // { childSha, parentSha, childCol, transitCol, parentCol, color, isMergeEdge }

    function allocFreeLane(preferredCol) {
      if (preferredCol !== undefined && preferredCol >= 0 && preferredCol < activeLanes.length && activeLanes[preferredCol] === null) {
        return preferredCol;
      }
      for (let i = 0; i < activeLanes.length; i++) {
        if (activeLanes[i] === null) return i;
      }
      activeLanes.push(null);
      return activeLanes.length - 1;
    }

    let maxCols = 1;
    const pendingEdgesByParent = new Map(); // parentSha -> array of edge records waiting to learn parentCol

    for (const c of visCommits) {
      // Find all lanes currently reserved for c.sha
      const matchingCols = [];
      for (let col = 0; col < activeLanes.length; col++) {
        if (activeLanes[col] === c.sha) matchingCols.push(col);
      }

      let myCol;
      if (matchingCols.length > 0) {
        myCol = matchingCols[0];
        // Clear duplicate lanes pointing to c.sha
        for (let k = 1; k < matchingCols.length; k++) {
          activeLanes[matchingCols[k]] = null;
        }
      } else {
        myCol = allocFreeLane();
      }
      rowCols.set(c.sha, myCol);

      // Finalize parentCol on all incoming edges targeting c.sha
      const incoming = pendingEdgesByParent.get(c.sha);
      if (incoming) {
        for (const e of incoming) {
          e.parentCol = myCol;
        }
        pendingEdgesByParent.delete(c.sha);
      }

      // Now route outgoing edges to c's visible parents
      const ps = parentsMap.get(c.sha) || [];
      if (ps.length === 0) {
        activeLanes[myCol] = null;
      } else {
        const cBranch = state.branchById.get(c.branch);
        const cColor = cBranch ? cBranch.color : '#64748b';

        // First parent tries to continue straight down myCol unless already reserved on another lane
        const p0 = ps[0];
        const p0Existing = activeLanes.indexOf(p0);
        let p0TransitCol;
        if (p0Existing !== -1 && p0Existing !== myCol) {
          // p0 already has an active vertical rail -> curve into p0Existing, free myCol
          activeLanes[myCol] = null;
          p0TransitCol = p0Existing;
        } else {
          activeLanes[myCol] = p0;
          p0TransitCol = myCol;
        }
        const e0 = {
          childSha: c.sha,
          parentSha: p0,
          childCol: myCol,
          transitCol: p0TransitCol,
          parentCol: p0TransitCol,
          color: cColor,
          isMergeEdge: false,
        };
        edges.push(e0);
        if (!pendingEdgesByParent.has(p0)) pendingEdgesByParent.set(p0, []);
        pendingEdgesByParent.get(p0).push(e0);

        // Secondary parents (merges): color by parent's branch!
        for (let k = 1; k < ps.length; k++) {
          const pk = ps[k];
          const pkObj = state.bySha.get(pk);
          const pkBranch = pkObj ? state.branchById.get(pkObj.branch) : null;
          const pkColor = pkBranch ? pkBranch.color : cColor;

          let pkExisting = activeLanes.indexOf(pk);
          let pkTransitCol;
          if (pkExisting !== -1) {
            pkTransitCol = pkExisting;
          } else {
            pkTransitCol = allocFreeLane();
            activeLanes[pkTransitCol] = pk;
          }
          const ek = {
            childSha: c.sha,
            parentSha: pk,
            childCol: myCol,
            transitCol: pkTransitCol,
            parentCol: pkTransitCol,
            color: pkColor,
            isMergeEdge: true,
          };
          edges.push(ek);
          if (!pendingEdgesByParent.has(pk)) pendingEdgesByParent.set(pk, []);
          pendingEdgesByParent.get(pk).push(ek);
        }
      }

      // Track peak active width
      for (let col = activeLanes.length - 1; col >= 0; col--) {
        if (activeLanes[col] !== null || col === myCol) {
          if (col + 1 > maxCols) maxCols = col + 1;
          break;
        }
      }
      // Trim trailing nulls so lane array stays compact
      while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
        activeLanes.pop();
      }
    }

    return { rowCols, edges, maxCols };
  }

  /* Draw the SVG rails synced to measured DOM row coordinates */
  function drawGraphSvg() {
    const svg = document.getElementById('lineage-graph-svg');
    const rowsEl = document.getElementById('lineage-rows');
    const canvasEl = document.getElementById('lineage-tree-canvas');
    if (!svg || !rowsEl || !canvasEl || !state.lastLayout) return;

    const { visCommits, rowCols, edges, maxCols, skippedEdgeSet } = state.lastLayout;
    const laneStep = 20;
    const padLeft = 18;
    const padRight = 16;
    const graphWidth = Math.max(56, padLeft + Math.max(0, maxCols - 1) * laneStep + padRight);

    canvasEl.style.setProperty('--graph-col-w', graphWidth + 'px');

    const totalH = Math.max(rowsEl.offsetHeight, rowsEl.scrollHeight, 60);
    svg.setAttribute('width', graphWidth);
    svg.setAttribute('height', totalH);
    svg.setAttribute('viewBox', `0 0 ${graphWidth} ${totalH}`);
    svg.innerHTML = '';

    // Measure exact y position of each commit node aligned to its .commit-meta center in SVG coordinates
    const svgRect = svg.getBoundingClientRect();
    const yBySha = new Map();
    const rowNodes = rowsEl.querySelectorAll('.commit-row[data-sha]');
    for (const el of rowNodes) {
      const sha = el.dataset.sha;
      const metaEl = el.querySelector('.commit-meta');
      const rect = (metaEl || el).getBoundingClientRect();
      const y = (rect.top - svgRect.top) + (metaEl ? rect.height / 2 : 20);
      yBySha.set(sha, Math.round(y * 2) / 2);
    }

    const colX = (col) => padLeft + col * laneStep;

    // 1. Draw edges first (behind nodes)
    const edgesG = svgEl('g', { class: 'graph-edges' });
    for (const e of edges) {
      const y1 = yBySha.get(e.childSha);
      const y2 = yBySha.get(e.parentSha);
      if (y1 === undefined || y2 === undefined) continue;

      const x1 = colX(e.childCol);
      const xt = colX(e.transitCol);
      const x2 = colX(e.parentCol);
      const span = Math.max(1, y2 - y1);
      const bend = Math.min(28, span * 0.45);

      let d;
      if (x1 === xt && xt === x2) {
        d = `M ${x1} ${y1} L ${x2} ${y2}`;
      } else if (x1 !== xt && xt === x2) {
        const ym = y1 + bend;
        d = `M ${x1} ${y1} C ${x1} ${y1 + bend * 0.62}, ${xt} ${y1 + bend * 0.38}, ${xt} ${ym} L ${x2} ${y2}`;
      } else if (x1 === xt && xt !== x2) {
        const ym = y2 - bend;
        d = `M ${x1} ${y1} L ${xt} ${ym} C ${xt} ${y2 - bend * 0.38}, ${x2} ${y2 - bend * 0.62}, ${x2} ${y2}`;
      } else {
        const ym1 = y1 + bend;
        const ym2 = Math.max(ym1, y2 - bend);
        d = `M ${x1} ${y1} C ${x1} ${y1 + bend * 0.62}, ${xt} ${y1 + bend * 0.38}, ${xt} ${ym1} ` +
            `L ${xt} ${ym2} C ${xt} ${y2 - bend * 0.38}, ${x2} ${y2 - bend * 0.62}, ${x2} ${y2}`;
      }

      const isDashed = skippedEdgeSet.has(e.childSha + '->' + e.parentSha);
      edgesG.appendChild(svgEl('path', {
        d,
        fill: 'none',
        stroke: e.color,
        'stroke-width': e.isMergeEdge ? 2.1 : 2.5,
        'stroke-linecap': 'round',
        'stroke-dasharray': isDashed ? '4 4' : null,
        opacity: isDashed ? 0.6 : 0.88,
      }));
    }
    svg.appendChild(edgesG);

    // 2. Draw commit nodes on top
    const nodesG = svgEl('g', { class: 'graph-nodes' });
    for (const c of visCommits) {
      const col = rowCols.get(c.sha);
      const y = yBySha.get(c.sha);
      if (col === undefined || y === undefined) continue;
      const x = colX(col);
      const b = state.branchById.get(c.branch);
      const color = b ? b.color : '#64748b';
      const isTip = c.refs && c.refs.length > 0;
      const isMerge = c.is_merge;

      if (isTip) {
        nodesG.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 9.5,
          fill: color, opacity: 0.22,
        }));
        nodesG.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 6.2,
          fill: color, stroke: 'var(--surface)', 'stroke-width': 2.2,
        }));
      } else if (isMerge) {
        nodesG.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 5.8,
          fill: 'var(--surface)', stroke: color, 'stroke-width': 2.6,
        }));
        nodesG.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 2.1,
          fill: color,
        }));
      } else {
        nodesG.appendChild(svgEl('circle', {
          cx: x, cy: y, r: 5.0,
          fill: color, stroke: 'var(--surface)', 'stroke-width': 2.0,
        }));
      }
    }
    svg.appendChild(nodesG);
  }

  function renderCommitRowHtml(c, isAncestorContext) {
    const b = state.branchById.get(c.branch);
    const color = b ? b.color : '#64748b';
    const isExpanded = state.expanded.has(c.sha);
    const isTip = c.refs && c.refs.length > 0;

    // Ref pills (branch heads / tags)
    const refPills = (c.refs || []).map((r) =>
      `<span class="ref-pill" style="--ref-color:${esc(r.color)}">${esc(r.name)}</span>`
    ).join('');

    const stagePill = c.stage
      ? `<span class="stage-pill" style="--stage-color:${esc(color)}">${esc(c.stage)}</span>`
      : '';

    const ancPill = isAncestorContext
      ? `<span class="anc-pill" title="Ancestor commit inherited from ${esc(c.branch)}">inherited</span>`
      : '';

    const statStr = c.stats && c.stats.files > 0
      ? `<span class="commit-stat" title="${c.stats.files} files changed, +${fmtInt(c.stats.insertions)} / -${fmtInt(c.stats.deletions)} lines">` +
        `<span class="stat-add">+${fmtInt(c.stats.insertions)}</span> ` +
        `<span class="stat-del">-${fmtInt(c.stats.deletions)}</span> &middot; ${c.stats.files}f</span>`
      : '';

    // Category tags
    const catChips = (c.categories || []).map((cid) => {
      const meta = state.data.categories[cid];
      if (!meta) return '';
      return `<button type="button" class="cat-chip" data-cat="${esc(cid)}" style="--cat-color:${esc(meta.color)}">${esc(meta.label)}</button>`;
    }).join('');

    // Verified benchmark badges
    const benchChips = (c.benchmarks || []).map((bm) =>
      `<a class="bench-chip bench-chip-${esc(bm.kind)}" href="${esc(bm.href)}" title="${esc(bm.title)}">${esc(bm.label)}</a>`
    ).join('');

    // Subtle richness pill indicating equations & citations available upon unfolding
    const eqCount = Array.isArray(c.equations) ? c.equations.length : 0;
    const refCount = Array.isArray(c.citations) ? c.citations.length : 0;
    const hasOverview = Boolean(c.algorithm_overview && c.algorithm_overview.trim());
    const richParts = [];
    if (eqCount > 0) richParts.push(`${eqCount} ${eqCount === 1 ? 'eqn' : 'eqns'}`);
    if (refCount > 0) richParts.push(`${refCount} ${refCount === 1 ? 'ref' : 'refs'}`);
    let richnessPill = '';
    if (richParts.length > 0) {
      richnessPill = `<span class="richness-pill${eqCount > 0 ? ' has-math' : ''}" title="Unfold for mathematical formulation, equations &amp; citations">${richParts.join(' &middot; ')}</span>`;
    } else if (hasOverview) {
      richnessPill = `<span class="richness-pill" title="Unfold for algorithmic formulation &amp; implementation notes">algo notes</span>`;
    }

    // Expandable detail body
    let detailHtml = '';
    if (isExpanded) {
      // 1. Algorithm & Mathematical Formulation
      const algoHtml = hasOverview
        ? `<div class="algo-section">` +
          `<div class="algo-section-title">Algorithm &amp; Mathematical Formulation</div>` +
          `<div class="algo-prose">${formatParagraphsHtml(c.algorithm_overview)}</div>` +
          `</div>`
        : '';

      // 2. Key Equations
      const eqsHtml = eqCount > 0
        ? `<div class="algo-section">` +
          `<div class="algo-section-title">Key Equations</div>` +
          `<div class="eq-list">` +
          c.equations.map((eq, idx) => {
            const latex = cleanDisplayLatex(eq.latex);
            const lbl = eq.label
              ? `<div class="eq-label"><span class="eq-num">(${idx + 1})</span><span>${formatInlineRichText(eq.label)}</span></div>`
              : `<div class="eq-label"><span class="eq-num">(${idx + 1})</span></div>`;
            const mathEl = latex
              ? `<div class="eq-math" data-latex="${esc(latex)}"><code class="eq-fallback">${esc(latex)}</code></div>`
              : '';
            const explEl = eq.explanation
              ? `<div class="eq-expl">${formatInlineRichText(eq.explanation)}</div>`
              : '';
            return `<div class="eq-card">${lbl}${mathEl}${explEl}</div>`;
          }).join('') +
          `</div></div>`
        : '';

      // 3. Implementation Mechanics
      const steps = Array.isArray(c.mechanism_steps) ? c.mechanism_steps.filter((s) => s && String(s).trim()) : [];
      const mechHtml = steps.length > 0
        ? `<div class="algo-section">` +
          `<div class="algo-section-title">Implementation Mechanics</div>` +
          `<ol class="mechanism-steps">` +
          steps.map((s) => `<li>${formatInlineRichText(s)}</li>`).join('') +
          `</ol></div>`
        : '';

      // 4. Numerical Stability, Complexity & Invariants
      const invHtml = (c.invariants && String(c.invariants).trim())
        ? `<div class="algo-section">` +
          `<div class="algo-section-title">Numerical Stability, Complexity &amp; Invariants</div>` +
          `<div class="invariants-box">${formatParagraphsHtml(c.invariants)}</div>` +
          `</div>`
        : '';

      // 5. References & Citations
      const citsHtml = refCount > 0
        ? `<div class="algo-section">` +
          `<div class="algo-section-title">References &amp; Citations</div>` +
          `<ol class="citations-list">` +
          c.citations.map((cit, idx) => {
            const authors = cit.authors ? `<span class="citation-authors">${esc(cit.authors)}</span>` : '';
            const year = cit.year ? ` (${esc(cit.year)}).` : (authors ? '.' : '');
            const title = cit.title ? ` <span class="citation-title">&ldquo;${esc(cit.title)}&rdquo;</span>.` : '';
            const venue = cit.venue ? ` <span class="citation-venue">${esc(cit.venue)}</span>.` : '';
            const safeUrl = sanitizeUrl(cit.url);
            const link = safeUrl
              ? ` <a class="citation-link" href="${esc(safeUrl)}" target="_blank" rel="noopener">[DOI / Link &nearr;]</a>`
              : '';
            const note = cit.note
              ? `<div class="citation-note">${formatInlineRichText(cit.note)}</div>`
              : '';
            return (
              `<li class="citation-item">` +
              `<span class="citation-num">[${idx + 1}]</span>` +
              `<div class="citation-body">` +
              `<div class="citation-ref">${authors}${year}${title}${venue}${link}</div>` +
              `${note}` +
              `</div></li>`
            );
          }).join('') +
          `</ol></div>`
        : '';

      // 6. Original Commit Breakdown, Key Modified Files, Parents & GitHub Diff Link
      const origSubj = c.subject && c.subject !== c.title
        ? `<div class="detail-orig-subj"><strong>Git commit subject:</strong> <code>${esc(c.subject)}</code></div>`
        : '';

      const hlList = (c.highlights && c.highlights.length)
        ? `<div class="detail-section"><div class="detail-label">Commit Breakdown</div><ul class="detail-bullets">` +
          c.highlights.map((h) => `<li>${formatInlineRichText(h)}</li>`).join('') +
          `</ul></div>`
        : '';

      const filesHtml = (c.stats && c.stats.top_files && c.stats.top_files.length)
        ? `<div class="detail-section"><div class="detail-label">Key Modified Files</div><div class="detail-files">` +
          c.stats.top_files.map((f) => `<code class="file-chip">${esc(f)}</code>`).join('') +
          `</div></div>`
        : '';

      const parentLinks = (c.parents && c.parents.length)
        ? c.parents.map((p) => {
            const pObj = state.bySha.get(p);
            const pLbl = pObj ? `${p} (${pObj.stage || pObj.branch})` : p;
            return `<button type="button" class="parent-jump-btn" data-jump="${esc(p)}">${esc(pLbl)}</button>`;
          }).join(' ')
        : '<span class="muted-txt">Root baseline (upstream ngspice-47)</span>';

      const hasRichBlock = Boolean(algoHtml || eqsHtml || mechHtml || invHtml || citsHtml);
      const gitMetaInner = `${origSubj}${hlList}${filesHtml}`;
      const gitMetaHtml = gitMetaInner
        ? (hasRichBlock ? `<div class="detail-meta-block">${gitMetaInner}</div>` : gitMetaInner)
        : '';

      detailHtml = `
        <div class="commit-details">
          ${algoHtml}
          ${eqsHtml}
          ${mechHtml}
          ${invHtml}
          ${citsHtml}
          ${gitMetaHtml}
          <div class="detail-footer">
            <div class="detail-parents"><span class="detail-label-inline">Parent(s):</span> ${parentLinks}</div>
            <a class="inline-link detail-gh-link" href="${esc(c.url)}" target="_blank" rel="noopener">View full diff on GitHub &nearr;</a>
          </div>
        </div>
      `;
    }

    const rowClasses = [
      'commit-row',
      isTip ? 'is-tip' : '',
      c.is_merge ? 'is-merge' : '',
      isExpanded ? 'is-expanded' : '',
      isAncestorContext ? 'is-ancestor' : '',
    ].filter(Boolean).join(' ');

    return `
      <article class="${rowClasses}" data-sha="${esc(c.sha)}" style="--row-color:${esc(color)}">
        <div class="commit-card">
          <div class="commit-meta">
            ${refPills}
            ${stagePill}
            <a class="sha-link" href="${esc(c.url)}" target="_blank" rel="noopener" title="Open commit ${esc(c.sha)} on GitHub">${esc(c.sha)}</a>
            <span class="branch-inline"><span class="branch-inline-dot" style="background:${esc(color)}"></span>${esc(c.branch)}</span>
            ${ancPill}
            <span class="commit-date">${esc(c.date)}</span>
            ${statStr}
            <span class="commit-meta-right">
              ${richnessPill}
              <button type="button" class="commit-toggle-btn" data-toggle="${esc(c.sha)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
                ${isExpanded ? 'Hide details &#9652;' : 'Details &#9662;'}
              </button>
            </span>
          </div>
          <h3 class="commit-title">${esc(c.title)}</h3>
          <p class="commit-annotation">${esc(c.annotation)}</p>
          <div class="commit-tags-row">
            ${catChips}
            ${benchChips}
          </div>
          ${detailHtml}
        </div>
      </article>
    `;
  }

  function renderTree() {
    const rowsEl = document.getElementById('lineage-rows');
    const statusEl = document.getElementById('tree-status');
    const headingEl = document.getElementById('tree-heading');
    if (!rowsEl || !state.data) return;

    const visCommits = getFilteredCommits();
    const useMs = state.granularity === 'milestones';
    const { parentsMap, skippedEdgeSet } = buildVisibleParents(visCommits, useMs);
    const { rowCols, edges, maxCols } = computeGitGraphLayout(visCommits, parentsMap);

    state.lastLayout = { visCommits, rowCols, edges, maxCols, skippedEdgeSet };

    // Update heading & status
    if (headingEl) {
      if (state.branchFilter === 'all') {
        headingEl.textContent = useMs ? 'Git Branch Tree — Key Optimization Milestones' : 'Git Branch Tree — Full Commit History';
      } else {
        const b = state.branchById.get(state.branchFilter);
        headingEl.textContent = `Branch Lineage: ${b ? b.label : state.branchFilter}`;
      }
    }
    if (statusEl) {
      const total = useMs ? state.data.milestone_commits : state.data.total_commits;
      const filterBits = [];
      if (state.branchFilter !== 'all') filterBits.push(`ancestry of ${state.branchFilter}`);
      if (state.categoryFilter !== 'all') filterBits.push(`area: ${state.data.categories[state.categoryFilter]?.label || state.categoryFilter}`);
      if (state.searchQuery.trim()) filterBits.push(`search: "${state.searchQuery.trim()}"`);
      statusEl.textContent =
        `Showing ${visCommits.length} of ${total} ${useMs ? 'milestone' : 'total'} commits` +
        (filterBits.length ? ` (${filterBits.join(' · ')})` : '') +
        ' · Click any commit row to unfold mathematical formulation, equations & citations.';
    }

    if (visCommits.length === 0) {
      rowsEl.innerHTML = `<div class="lineage-empty">No commits match the active filters. Try clearing the search box or switching to <strong>Full Git History</strong>.</div>`;
      const svg = document.getElementById('lineage-graph-svg');
      if (svg) svg.innerHTML = '';
      return;
    }

    const htmlParts = [];
    for (const c of visCommits) {
      const isAnc = state.branchFilter !== 'all' && c.branch !== state.branchFilter;
      htmlParts.push(renderCommitRowHtml(c, isAnc));
    }
    rowsEl.innerHTML = htmlParts.join('');

    // Render KaTeX display & inline math inside any expanded drawers
    renderMathInContainer(rowsEl);

    // Wire interactions
    rowsEl.querySelectorAll('.commit-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleCommit(btn.dataset.toggle);
      });
    });

    rowsEl.querySelectorAll('.commit-card').forEach((card) => {
      card.addEventListener('click', (ev) => {
        if (ev.target.closest('a, button, .commit-details')) return;
        const row = card.closest('.commit-row');
        if (row) toggleCommit(row.dataset.sha);
      });
    });

    rowsEl.querySelectorAll('.cat-chip').forEach((chip) => {
      chip.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cid = chip.dataset.cat;
        const sel = document.getElementById('category-select');
        const next = state.categoryFilter === cid ? 'all' : cid;
        state.categoryFilter = next;
        if (sel) sel.value = next;
        renderTree();
      });
    });

    rowsEl.querySelectorAll('.parent-jump-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        jumpToCommit(btn.dataset.jump);
      });
    });

    // Draw SVG after DOM lays out
    requestAnimationFrame(drawGraphSvg);
  }

  function toggleCommit(sha) {
    if (state.expanded.has(sha)) state.expanded.delete(sha);
    else state.expanded.add(sha);
    renderTree();
  }

  function jumpToCommit(sha) {
    let target = document.querySelector(`.commit-row[data-sha="${sha}"]`);
    if (!target) {
      // Switch to full history / clear restrictive filters if needed
      if (state.granularity === 'milestones') {
        state.granularity = 'full';
        syncGranularityButtons();
      }
      if (state.categoryFilter !== 'all') {
        state.categoryFilter = 'all';
        const sel = document.getElementById('category-select');
        if (sel) sel.value = 'all';
      }
      if (state.searchQuery) {
        state.searchQuery = '';
        const inp = document.getElementById('lineage-search');
        if (inp) inp.value = '';
      }
      renderBranchPills();
      renderTree();
      target = document.querySelector(`.commit-row[data-sha="${sha}"]`);
    }
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('is-flash');
      void target.offsetWidth;
      target.classList.add('is-flash');
    }
  }

  function syncGranularityButtons() {
    document.querySelectorAll('#granularity-toggles .toggle-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.granularity);
    });
  }

  function wireControls() {
    document.querySelectorAll('#granularity-toggles .toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === state.granularity) return;
        state.granularity = mode;
        syncGranularityButtons();
        renderBranchPills();
        renderTree();
      });
    });

    const allBtn = document.getElementById('btn-all-branches');
    if (allBtn) {
      allBtn.addEventListener('click', () => setBranchFilter('all'));
    }

    const catSel = document.getElementById('category-select');
    if (catSel && state.data) {
      for (const [cid, meta] of Object.entries(state.data.categories)) {
        const opt = document.createElement('option');
        opt.value = cid;
        opt.textContent = meta.label;
        catSel.appendChild(opt);
      }
      catSel.addEventListener('change', () => {
        state.categoryFilter = catSel.value;
        renderTree();
      });
    }

    const searchInp = document.getElementById('lineage-search');
    if (searchInp) {
      let timer = null;
      searchInp.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          state.searchQuery = searchInp.value;
          renderTree();
        }, 120);
      });
    }

    const expAll = document.getElementById('btn-expand-all');
    if (expAll) {
      expAll.addEventListener('click', () => {
        if (!state.lastLayout) return;
        for (const c of state.lastLayout.visCommits) state.expanded.add(c.sha);
        renderTree();
      });
    }

    const colAll = document.getElementById('btn-collapse-all');
    if (colAll) {
      colAll.addEventListener('click', () => {
        state.expanded.clear();
        renderTree();
      });
    }

    // Keep SVG synced on resize
    const rowsEl = document.getElementById('lineage-rows');
    if (rowsEl && typeof ResizeObserver !== 'undefined') {
      state.resizeObserver = new ResizeObserver(() => {
        requestAnimationFrame(drawGraphSvg);
      });
      state.resizeObserver.observe(rowsEl);
    }
    window.addEventListener('resize', () => requestAnimationFrame(drawGraphSvg));
  }

  async function boot() {
    initThemeToggle();
    try {
      const resp = await fetch(DATA_URL);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      state.data = data;

      for (const b of data.branches) state.branchById.set(b.id, b);
      for (const c of data.commits) state.bySha.set(c.sha, c);

      // Populate KPIs
      const kBr = document.getElementById('kpi-branches');
      const kCm = document.getElementById('kpi-commits');
      const kCmSub = document.getElementById('kpi-commits-sub');
      if (kBr) kBr.textContent = `${data.branches.length - 1} + root`;
      if (kCm) kCm.textContent = `${data.total_commits}`;
      if (kCmSub) kCmSub.textContent = `${data.milestone_commits} curated milestones · ${data.total_commits} total commits`;

      // Update granularity toggle button labels with exact counts
      const msBtn = document.querySelector('#granularity-toggles [data-mode="milestones"]');
      const fullBtn = document.querySelector('#granularity-toggles [data-mode="full"]');
      if (msBtn) msBtn.textContent = `Key Milestones (${data.milestone_commits})`;
      if (fullBtn) fullBtn.textContent = `Full Git History (${data.total_commits})`;

      wireControls();
      wireKatexReadyCallbacks();

      // Optional URL query deep-link support (?granularity=full&branch=...&expand=sha1,sha2)
      let scrollTargetSha = null;
      try {
        const params = new URLSearchParams(window.location.search);
        const qMode = params.get('granularity');
        if (qMode === 'full' || qMode === 'milestones') {
          state.granularity = qMode;
          syncGranularityButtons();
        }
        const qBranch = params.get('branch');
        if (qBranch && state.branchById.has(qBranch)) {
          state.branchFilter = qBranch;
        }
        const qExpand = params.get('expand');
        if (qExpand) {
          if (qExpand === 'all') {
            for (const c of data.commits) state.expanded.add(c.sha);
          } else {
            for (const rawSha of qExpand.split(',')) {
              const s = rawSha.trim();
              if (s && state.bySha.has(s)) {
                state.expanded.add(s);
                if (!scrollTargetSha) scrollTargetSha = s;
                if (!state.bySha.get(s).milestone) {
                  state.granularity = 'full';
                  syncGranularityButtons();
                }
              }
            }
          }
        }
      } catch (e) {}

      renderBranchOverview();
      renderBranchPills();
      renderTree();

      if (scrollTargetSha) {
        requestAnimationFrame(() => {
          const el = document.querySelector(`.commit-row[data-sha="${scrollTargetSha}"]`);
          if (el) el.scrollIntoView({ behavior: 'auto', block: 'start' });
        });
      }
    } catch (err) {
      const statusEl = document.getElementById('tree-status');
      if (statusEl) statusEl.textContent = 'Failed to load lineage data: ' + err.message;
      console.error(err);
    }
  }

  boot();
})();
