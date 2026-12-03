(function () {
  "use strict";
  /* ====================================================================
   Rota de Entregas — roda inteiro no navegador
   ==================================================================== */

  /* ---------- util ---------- */
  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s == null ? "" : s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const norm = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const KM = 6371;
  function hav(a, b) {
    const p = Math.PI / 180,
      dLa = (b.lat - a.lat) * p,
      dLo = (b.lon - a.lon) * p;
    const x =
      Math.sin(dLa / 2) ** 2 +
      Math.cos(a.lat * p) * Math.cos(b.lat * p) * Math.sin(dLo / 2) ** 2;
    return 2 * KM * Math.asin(Math.sqrt(x));
  }
  function toast(t) {
    const e = $("#toast");
    e.textContent = t;
    e.classList.add("on");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => e.classList.remove("on"), 2400);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem(k));
      } catch (e) {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch (e) {}
    },
    del(k) {
      try {
        localStorage.removeItem(k);
      } catch (e) {}
    },
  };
  const pad = (n) => String(n).padStart(2, "0");
  const hhmm = (sec) => {
    sec = ((Math.round(sec) % 86400) + 86400) % 86400;
    return (
      pad(Math.floor(sec / 3600)) + ":" + pad(Math.floor((sec % 3600) / 60))
    );
  };
  function parseHM(v) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || "").trim());
    return m ? +m[1] * 3600 + +m[2] * 60 : null;
  }
  const fmtDur = (min) => {
    min = Math.round(min);
    return min >= 60
      ? Math.floor(min / 60) + "h" + pad(min % 60)
      : min + " min";
  };
  const nowSec = () => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  };

  /* ---------- ajustes e aprendizado ---------- */
  const cfg = Object.assign(
    { nav: "waze", auto: false, big: false, loop: false, svc: 2, startAt: "" },
    store.get("rota:cfg") || {},
  );
  const saveCfg = () => store.set("rota:cfg", cfg);
  let prefs = store.get("rota:prefs") || {}; // "paradaA>paradaB": quantas vezes você ajustou assim
  const PREF_BONUS = 150; // segundos "descontados" de um trecho que você já escolheu antes
  const REASONS = [
    "Cliente ausente",
    "Endereço não encontrado",
    "Recusou",
    "Local fechado",
    "Outro",
  ];

  /* ---------- estado ---------- */
  let S = null;
  let selId = null,
    map = null,
    layer = null,
    startMk = null,
    meMk = null;

  const isFin = (id) => !!(S.done[id] || S.fail[id]);
  const pending = () => S.order.filter((i) => !isFin(i));
  const doneList = () => S.order.filter(isFin);
  function curOrigin() {
    return S.lastDone && isFin(S.lastDone) && S.stops[S.lastDone]
      ? S.lastDone
      : "S";
  }
  function save() {
    if (!S) return;
    store.set("rota:" + S.sig, {
      order: S.order,
      done: S.done,
      fail: S.fail,
      times: S.times,
      cons: S.cons,
      start: S.start,
      lastDone: S.lastDone,
    });
  }

  /* ---------- leitura da planilha ---------- */
  function pick(row, names) {
    const keys = Object.keys(row);
    for (const n of names) {
      const k = keys.find((k) => norm(k) === norm(n));
      if (k !== undefined) return row[k];
    }
    return "";
  }
  const PHONE = /(?:\+?55\s?)?\(?(\d{2})\)?[\s.-]?(9?\d{4})[\s.-]?(\d{4})/;
  function parseRows(rows) {
    const stops = {};
    let skipped = 0,
      total = 0;
    for (const r of rows) {
      const addr = String(
        pick(r, ["Destination Address", "Endereço", "Endereco", "Address"]) ||
          "",
      ).trim();
      const tn = String(
        pick(r, ["SPX TN", "TN", "Tracking", "Rastreio"]) || "",
      ).trim();
      const lat = parseFloat(
        String(pick(r, ["Latitude", "Lat"])).replace(",", "."),
      );
      const lon = parseFloat(
        String(pick(r, ["Longitude", "Lng", "Lon"])).replace(",", "."),
      );
      if (!addr && !tn) continue;
      total++;
      if (
        !isFinite(lat) ||
        !isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      ) {
        skipped++;
        continue;
      }
      const bairro = String(pick(r, ["Bairro", "Neighborhood"]) || "")
        .replace(/\(.*?\)/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const city = String(pick(r, ["City", "Cidade"]) || "").trim();
      const zip = String(
        pick(r, ["Zipcode/Postal code", "CEP", "Zipcode"]) || "",
      ).trim();
      const parts = addr
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const street = parts.slice(0, 2).join(", ") || addr;
      const obs = parts.slice(2).join(", ");
      const key = norm(street) + "|" + norm(city);
      let s = stops[key];
      if (!s)
        s = stops[key] = {
          id: key,
          street,
          bairro,
          city,
          zip,
          lat: 0,
          lon: 0,
          n: 0,
          obs: [],
          tns: [],
          phone: "",
        };
      s.lat += lat;
      s.lon += lon;
      s.n++;
      if (obs && !s.obs.includes(obs)) s.obs.push(obs);
      if (tn) s.tns.push(tn);
      if (!s.phone) {
        const m = PHONE.exec(obs);
        if (m) s.phone = "55" + m[1] + m[2] + m[3];
      }
    }
    for (const k in stops) {
      const s = stops[k];
      s.lat /= s.n;
      s.lon /= s.n;
    }
    return { stops, skipped, total };
  }
  function fmtPhone(d) {
    const x = d.replace(/^55/, "");
    return `(${x.slice(0, 2)}) ${x.slice(2, x.length - 4)}-${x.slice(-4)}`;
  }

  /* ---------- ruas reais (OSRM) ---------- */
  // Servidor público de demonstração (uso leve). Para crescer, troque por um próprio ou por OpenRouteService.
  const OSRM = "https://router.project-osrm.org";
  async function osrmTable(src, dst) {
    const coords = src
      .concat(dst)
      .map((p) => p.lon.toFixed(6) + "," + p.lat.toFixed(6))
      .join(";");
    const so = src.map((_, i) => i).join(";"),
      de = dst.map((_, i) => src.length + i).join(";");
    const url = `${OSRM}/table/v1/driving/${coords}?sources=${so}&destinations=${de}&annotations=duration,distance`;
    let last = null;
    for (let t = 0; t < 3; t++) {
      try {
        const r = await fetch(url);
        if (r.status === 429 || r.status >= 500) {
          last = new Error("HTTP " + r.status);
          await sleep(2500);
          continue;
        }
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        if (j.code !== "Ok") throw new Error(j.code || "erro");
        return j;
      } catch (e) {
        last = e;
        await sleep(1500);
      }
    }
    throw last || new Error("falhou");
  }
  // Matriz src x dst em blocos (o servidor limita ~100 pontos por pedido). Guarda também a distância até a rua mais próxima.
  async function fullTable(src, dst, onProg) {
    const cs = src.length <= 10 ? src.length : 49,
      cd = src.length <= 10 ? 98 - src.length : 49;
    const dur = src.map(() => new Array(dst.length)),
      dist = src.map(() => new Array(dst.length)),
      snap = new Array(src.length);
    const jobs = [];
    for (let i = 0; i < src.length; i += cs)
      for (let j = 0; j < dst.length; j += cd) jobs.push([i, j]);
    let k = 0;
    for (const [i, j] of jobs) {
      const sc = src.slice(i, i + cs),
        dc = dst.slice(j, j + cd);
      const res = await osrmTable(sc, dc);
      for (let a = 0; a < sc.length; a++) {
        if (j === 0 && res.sources && res.sources[a])
          snap[i + a] = { d: res.sources[a].distance, n: res.sources[a].name };
        for (let c = 0; c < dc.length; c++) {
          const du = res.durations[a][c],
            di = res.distances ? res.distances[a][c] : null;
          const km = hav(sc[a], dc[c]);
          dur[i + a][j + c] = du == null ? km * 144 + 600 : du;
          dist[i + a][j + c] = di == null ? km * 1000 * 1.3 : di;
        }
      }
      k++;
      if (onProg) onProg(k, jobs.length);
      if (k < jobs.length) await sleep(1100);
    }
    return { dur, dist, snap };
  }
  // custo entre dois nós: 'S' = ponto de início; senão id da parada
  function fb(a, b, kind) {
    const km = hav(a, b);
    return kind === "dist" ? km * 1000 : km * 144;
  } // plano B: linha reta a 25 km/h
  function edge(a, b, kind) {
    if (a === b) return 0;
    const pa = a === "S" ? S.start : S.stops[a],
      pb = b === "S" ? S.start : S.stops[b];
    if (!S.M) return fb(pa, pb, kind);
    if (a === "S" || b === "S") {
      if (!S.SV) return fb(pa, pb, kind);
      return a === "S" ? S.SV.out[kind][S.idx[b]] : S.SV.inn[kind][S.idx[a]];
    }
    return S.M[kind][S.idx[a]][S.idx[b]];
  }
  function buildD(origin, ids) {
    const nodes = [origin].concat(ids),
      n = ids.length;
    const D = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        if (i === j) continue;
        let v = edge(nodes[i], nodes[j], "dur");
        if (nodes[i] !== "S" && nodes[j] !== "S") {
          const pc = prefs[nodes[i] + ">" + nodes[j]];
          if (pc) v = Math.max(20, v - PREF_BONUS * Math.min(pc, 2));
        }
        D[i][j] = v;
      }
    return D;
  }

  /* ---------- otimização ---------- */
  // Busca local rápida (2-opt + or-opt) com custo assimétrico (respeita mão única)
  function improveFast(D, n, p) {
    let improved = true,
      guard = 0;
    while (improved && guard++ < 80) {
      improved = false;
      for (let i = 1; i <= n - 1 && !improved; i++) {
        let fwd = 0,
          rev = 0;
        for (let j = i + 1; j <= n; j++) {
          fwd += D[p[j - 1]][p[j]];
          rev += D[p[j]][p[j - 1]];
          const a = p[i - 1],
            b = p[i],
            c = p[j],
            d = j < n ? p[j + 1] : -1;
          const delta =
            D[a][c] +
            (d >= 0 ? D[b][d] : 0) +
            rev -
            D[a][b] -
            (d >= 0 ? D[c][d] : 0) -
            fwd;
          if (delta < -1e-6) {
            let l = i,
              r = j;
            while (l < r) {
              const t = p[l];
              p[l] = p[r];
              p[r] = t;
              l++;
              r--;
            }
            improved = true;
            break;
          }
        }
      }
      for (let len = 1; len <= 3 && !improved; len++) {
        for (let i = 1; i + len - 1 <= n && !improved; i++) {
          const a = p[i - 1],
            s0 = p[i],
            se = p[i + len - 1],
            b = i + len <= n ? p[i + len] : -1;
          const gain = D[a][s0] + (b >= 0 ? D[se][b] - D[a][b] : 0);
          const rest = p.slice(0, i).concat(p.slice(i + len));
          for (let pos = 1; pos <= rest.length; pos++) {
            if (pos === i) continue;
            const c = rest[pos - 1],
              d = pos < rest.length ? rest[pos] : -1;
            const add = D[c][s0] + (d >= 0 ? D[se][d] - D[c][d] : 0);
            if (add < gain - 1e-6) {
              p = rest
                .slice(0, pos)
                .concat(p.slice(i, i + len), rest.slice(pos));
              improved = true;
              break;
            }
          }
        }
      }
    }
    return p;
  }
  function pcost(D, p) {
    let t = 0;
    for (let i = 0; i < p.length - 1; i++) t += D[p[i]][p[i + 1]];
    return t;
  }
  // Custo com restrições: urgência, janelas de horário, tempo parado em cada entrega e volta ao início
  function genCost(D, p, g) {
    let t = g.t0,
      pen = 0,
      prev = 0;
    for (let k = 1; k < p.length; k++) {
      const v = p[k];
      t += D[prev][v];
      const c = g.cons[v];
      if (c) {
        if (c.after != null && t < c.after) t = c.after;
        if (c.before != null && t > c.before) pen += (t - c.before) * 20;
        if (c.urgent) pen += (t - g.t0) * 0.7;
      }
      t += g.svc;
      prev = v;
    }
    if (g.loop) t += g.ret[prev];
    return t - g.t0 + pen;
  }
  function improveGen(D, n, p, g) {
    let cur = genCost(D, p, g),
      improved = true,
      guard = 0;
    while (improved && guard++ < 30) {
      improved = false;
      for (let i = 1; i <= n - 1 && !improved; i++)
        for (let j = i + 1; j <= n; j++) {
          const q = p.slice();
          let l = i,
            r = j;
          while (l < r) {
            const t = q[l];
            q[l] = q[r];
            q[r] = t;
            l++;
            r--;
          }
          const c = genCost(D, q, g);
          if (c < cur - 1e-6) {
            p = q;
            cur = c;
            improved = true;
            break;
          }
        }
      for (let len = 1; len <= 3 && !improved; len++)
        for (let i = 1; i + len - 1 <= n && !improved; i++) {
          const seg = p.slice(i, i + len),
            rest = p.slice(0, i).concat(p.slice(i + len));
          for (let pos = 1; pos <= rest.length; pos++) {
            if (pos === i) continue;
            const q = rest.slice(0, pos).concat(seg, rest.slice(pos));
            const c = genCost(D, q, g);
            if (c < cur - 1e-6) {
              p = q;
              cur = c;
              improved = true;
              break;
            }
          }
        }
    }
    return p;
  }
  // Vizinho mais próximo + busca local + "busca local iterada" (sacode a melhor rota e tenta de novo por alguns segundos)
  function solve(D, n, ms, g) {
    let p = [0];
    const used = new Set([0]);
    for (let k = 0; k < n; k++) {
      let c = p[p.length - 1],
        b = -1,
        bd = 1e18;
      for (let j = 1; j <= n; j++)
        if (!used.has(j) && D[c][j] < bd) {
          bd = D[c][j];
          b = j;
        }
      p.push(b);
      used.add(b);
    }
    p = improveFast(D, n, p);
    const imp = g ? (q) => improveGen(D, n, q, g) : (q) => improveFast(D, n, q);
    const cost = g ? (q) => genCost(D, q, g) : (q) => pcost(D, q);
    let best = imp(p),
      bc = cost(best);
    if (n >= 8) {
      const t0 = Date.now(),
        lim = ms == null ? 2500 : ms;
      while (Date.now() - t0 < lim) {
        let i = 1 + Math.floor(Math.random() * (n - 2)),
          j = i + 1 + Math.floor(Math.random() * (n - i - 1)),
          k = j + 1 + Math.floor(Math.random() * (n - j));
        if (k > n + 1) k = n + 1;
        const q = best
          .slice(0, i)
          .concat(best.slice(j, k), best.slice(i, j), best.slice(k));
        const r = imp(q),
          rc = cost(r);
        if (rc < bc - 1e-6) {
          best = r;
          bc = rc;
        }
      }
    }
    return best.slice(1);
  }
  function startSec() {
    const anyFin = S && S.order.some(isFin);
    if (cfg.startAt && !anyFin) {
      const v = parseHM(cfg.startAt);
      if (v != null) return v;
    }
    return nowSec();
  }
  function optimize(origin, ids, ms) {
    const n = ids.length;
    if (n === 0) return [];
    const D = buildD(origin, ids);
    const cons = [null].concat(ids.map((id) => S.cons[id] || null));
    const has = cons.some(
      (c) => c && (c.urgent || c.after != null || c.before != null),
    );
    let g = null;
    if (has || cfg.loop) {
      g = {
        cons,
        t0: startSec(),
        svc: Math.max(0, cfg.svc) * 60,
        loop: !!cfg.loop,
        ret: [0].concat(ids.map((id) => edge(id, "S", "dur"))),
      };
    }
    return solve(D, n, ms, g).map((i) => ids[i - 1]);
  }
  function pathStats(origin, ids) {
    let sec = 0,
      m = 0,
      c = origin;
    for (const i of ids) {
      sec += edge(c, i, "dur");
      m += edge(c, i, "dist");
      c = i;
    }
    return { sec, km: m / 1000 };
  }
  const pathSec = (o, ids) => pathStats(o, ids).sec;

  async function ensureMatrix(force) {
    if (S.M && !force) return true;
    const mk = "rotaM:" + S.sig,
      c = store.get(mk);
    if (c && c.dur && c.dur.length === S.ids.length) {
      S.M = c;
      S.snap = c.snap || null;
      return true;
    }
    const pts = S.ids.map((i) => S.stops[i]);
    try {
      const m = await fullTable(pts, pts, (k, t) =>
        toast(`Calculando ruas reais… ${k}/${t}`),
      );
      for (let i = 0; i < pts.length; i++) {
        m.dur[i][i] = 0;
        m.dist[i][i] = 0;
      }
      const r = (x) => x.map((row) => row.map((v) => Math.round(v)));
      S.M = { dur: r(m.dur), dist: r(m.dist), snap: m.snap };
      S.snap = m.snap;
      store.set(mk, S.M);
      return true;
    } catch (e) {
      console.error(e);
      S.M = null;
      return false;
    }
  }
  async function ensureSV() {
    if (!S.M) return false;
    const key = S.start.lat.toFixed(5) + "," + S.start.lon.toFixed(5);
    if (S.SV && S.SV.key === key) return true;
    const pts = S.ids.map((i) => S.stops[i]);
    try {
      const o = await fullTable([S.start], pts);
      const n = await fullTable(pts, [S.start]);
      S.SV = {
        key,
        out: { dur: o.dur[0], dist: o.dist[0] },
        inn: { dur: n.dur.map((r) => r[0]), dist: n.dist.map((r) => r[0]) },
      };
      return true;
    } catch (e) {
      console.error(e);
      S.SV = null;
      return false;
    }
  }
  async function prepare() {
    const ok = await ensureMatrix();
    const ok2 = ok ? await ensureSV() : false;
    S.roads = ok && ok2;
    if (S.roads) computeFlags();
    return S.roads;
  }

  /* ---------- alertas de endereço ---------- */
  function median(a) {
    const b = a.slice().sort((x, y) => x - y);
    return b.length ? b[Math.floor(b.length / 2)] : 0;
  }
  function computeFlags() {
    const f = {};
    const ids = S.ids;
    const mid = {
      lat: median(ids.map((i) => S.stops[i].lat)),
      lon: median(ids.map((i) => S.stops[i].lon)),
    };
    const byB = {};
    ids.forEach((i) => {
      const b = norm(S.stops[i].bairro);
      if (b) (byB[b] = byB[b] || []).push(i);
    });
    const bMid = {};
    for (const b in byB)
      if (byB[b].length >= 4)
        bMid[b] = {
          lat: median(byB[b].map((i) => S.stops[i].lat)),
          lon: median(byB[b].map((i) => S.stops[i].lon)),
        };
    ids.forEach((id, k) => {
      const s = S.stops[id],
        msgs = [];
      const sn = S.snap && S.snap[k];
      if (sn && typeof sn.d === "number" && sn.d > 120)
        msgs.push(
          `O ponto fica a ${Math.round(sn.d)} m da rua mais próxima no mapa. Confira o endereço.`,
        );
      const b = norm(s.bairro);
      if (bMid[b] && hav(s, bMid[b]) > 2.5)
        msgs.push(
          `Longe do restante do bairro ${s.bairro} (${hav(s, bMid[b]).toFixed(1)} km). Confira o endereço.`,
        );
      else if (hav(s, mid) > 6)
        msgs.push(
          `Muito longe do centro da rota (${hav(s, mid).toFixed(1)} km). Confira o endereço.`,
        );
      if (msgs.length) f[id] = msgs;
    });
    S.flags = f;
  }

  /* ---------- trajeto pelas ruas (desenho) ---------- */
  const legKey = (a, b) => a + ">" + b;
  async function osrmRoute(nodes) {
    const pts = nodes.map((n) => (n === "S" ? S.start : S.stops[n]));
    const coords = pts
      .map((p) => p.lon.toFixed(6) + "," + p.lat.toFixed(6))
      .join(";");
    const r = await fetch(
      `${OSRM}/route/v1/driving/${coords}?overview=false&steps=true&geometries=geojson&continue_straight=false`,
    );
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    if (j.code !== "Ok") throw new Error(j.code);
    return j.routes[0].legs.map((l) => {
      const g = [];
      l.steps.forEach((st) =>
        st.geometry.coordinates.forEach((c) => g.push([c[1], c[0]])),
      );
      return g;
    });
  }
  let legTimer = null,
    legBusy = false;
  function scheduleLegs() {
    clearTimeout(legTimer);
    legTimer = setTimeout(fetchLegs, 700);
  }
  async function fetchLegs() {
    if (!S || !S.roads || legBusy || S.busy) return;
    const path = [curOrigin()].concat(pending());
    if (path.length < 2) return;
    const sig = S.sig;
    legBusy = true;
    try {
      for (let i = 0; i < path.length - 1; i += 39) {
        const win = path.slice(i, i + 40);
        let need = false;
        for (let k = 0; k < win.length - 1; k++)
          if (!S.legs[legKey(win[k], win[k + 1])]) need = true;
        if (!need) continue;
        const legs = await osrmRoute(win);
        if (!S || S.sig !== sig) break;
        legs.forEach((g, k) => {
          S.legs[legKey(win[k], win[k + 1])] = g;
        });
        renderMap(false);
        await sleep(1100);
      }
    } catch (e) {
      console.error(e);
    }
    legBusy = false;
  }

  /* ---------- arquivo ---------- */
  function loadFile(file) {
    if (!file) return;
    if (typeof XLSX === "undefined") {
      toast("A biblioteca de planilha não carregou.");
      return;
    }
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const wb = XLSX.read(fr.result, { type: "array" });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
          defval: "",
        });
        const res = parseRows(rows);
        const ids = Object.keys(res.stops);
        if (!ids.length) {
          toast("Não achei paradas com coordenadas nessa planilha.");
          return;
        }
        const sig = file.name + "|" + res.total + "|" + ids.length;
        S = {
          sig,
          stops: res.stops,
          ids,
          idx: Object.fromEntries(ids.map((id, i) => [id, i])),
          M: null,
          SV: null,
          snap: null,
          flags: {},
          legs: {},
          roads: false,
          busy: false,
          order: [],
          done: {},
          fail: {},
          times: {},
          cons: {},
          start: null,
          lastDone: null,
          skipped: res.skipped,
          total: res.total,
          failFor: null,
          fitInfo: null,
        };
        const cen = {
          lat: ids.reduce((a, i) => a + res.stops[i].lat, 0) / ids.length,
          lon: ids.reduce((a, i) => a + res.stops[i].lon, 0) / ids.length,
        };
        const sv = store.get("rota:" + sig);
        const restored =
          sv &&
          Array.isArray(sv.order) &&
          sv.order.length === ids.length &&
          sv.order.every((i) => res.stops[i]);
        if (restored) {
          S.order = sv.order;
          S.done = sv.done || {};
          S.fail = sv.fail || {};
          S.times = sv.times || {};
          S.cons = sv.cons || {};
          S.start = sv.start || cen;
          S.lastDone = sv.lastDone || null;
        } else {
          S.start = cen;
          S.order = optimize("S", ids, 0);
        }
        $("#intro").classList.add("hidden");
        $("#app").classList.remove("hidden");
        $("#sub").classList.add("hidden");
        render(true);
        work(async () => {
          await prepare();
          if (!restored) {
            toast("Otimizando…");
            await sleep(60);
            S.order = optimize("S", S.ids);
            save();
          } else toast("Rota anterior restaurada");
        }, true);
      } catch (e) {
        console.error(e);
        toast("Não consegui ler esse arquivo.");
      }
    };
    fr.readAsArrayBuffer(file);
  }
  function dropStartLegs() {
    for (const k of Object.keys(S.legs))
      if (k.startsWith("S>")) delete S.legs[k];
  }
  async function work(fn, fit) {
    if (S.busy) {
      toast("Aguarde, ainda calculando…");
      return;
    }
    S.busy = true;
    document.body.classList.add("busy");
    try {
      await fn();
    } catch (e) {
      console.error(e);
    }
    S.busy = false;
    document.body.classList.remove("busy");
    S.fitInfo = null;
    save();
    render(fit);
    if (!S.roads)
      toast("Sem acesso às ruas reais agora: usei estimativa em linha reta.");
  }

  /* ---------- mapa ---------- */
  function initMap() {
    map = L.map("map", { zoomControl: true, attributionControl: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }
  const pinIcon = (txt, cls, sz) =>
    L.divIcon({
      className: "",
      html: `<div class="pin ${cls}">${txt}</div>`,
      iconSize: [sz, sz],
      iconAnchor: [sz / 2, sz / 2],
    });
  function fitAll() {
    const pts = S.order
      .map((i) => [S.stops[i].lat, S.stops[i].lon])
      .concat([[S.start.lat, S.start.lon]]);
    map.fitBounds(L.latLngBounds(pts), { padding: [24, 24] });
  }
  function renderMap(fit) {
    if (!map) initMap();
    map.invalidateSize();
    layer.clearLayers();
    const path = [curOrigin()].concat(pending());
    for (let k = 0; k < path.length - 1; k++) {
      const g = S.legs && S.legs[legKey(path[k], path[k + 1])];
      if (g && g.length > 1)
        L.polyline(g, { color: "#1f6feb", weight: 4, opacity: 0.8 }).addTo(
          layer,
        );
      else {
        const pa = path[k] === "S" ? S.start : S.stops[path[k]],
          pb = S.stops[path[k + 1]];
        L.polyline(
          [
            [pa.lat, pa.lon],
            [pb.lat, pb.lon],
          ],
          { color: "#667085", weight: 2, opacity: 0.6, dashArray: "4 6" },
        ).addTo(layer);
      }
    }
    const cur = pending()[0];
    S.order.forEach((id, idx) => {
      const s = S.stops[id];
      const cls =
        (S.done[id]
          ? "done "
          : S.fail[id]
            ? "fail "
            : id === cur
              ? "now "
              : "") + (id === selId ? "sel" : "");
      const sz = id === cur ? 32 : 26;
      L.marker([s.lat, s.lon], {
        icon: pinIcon(idx + 1, cls, sz),
        zIndexOffset: id === cur ? 1200 : id === selId ? 1000 : 0,
      })
        .on("click", () => select(id, true))
        .addTo(layer);
    });
    startMk = L.marker([S.start.lat, S.start.lon], {
      icon: pinIcon("▶", "start", 30),
      draggable: true,
      zIndexOffset: 900,
    }).addTo(layer);
    startMk.on("dragend", () => {
      const ll = startMk.getLatLng();
      S.start = { lat: ll.lat, lon: ll.lng };
      dropStartLegs();
      work(async () => {
        await prepare();
        toast("Otimizando…");
        await sleep(60);
        S.order = doneList().concat(optimize(curOrigin(), pending()));
        toast("Início movido e rota recalculada");
      });
    });
    if (fit) fitAll();
  }

  /* ---------- navegação ---------- */
  const wazeUrl = (s) =>
    `https://waze.com/ul?ll=${s.lat},${s.lon}&navigate=yes`;
  const mapsUrl = (s) =>
    `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=driving`;
  const navUrl = (s) => (cfg.nav === "maps" ? mapsUrl(s) : wazeUrl(s));
  const navName = () => (cfg.nav === "maps" ? "Google Maps" : "Waze");
  function multiMapsUrl(ids) {
    const pts = ids.slice(0, 9).map((i) => S.stops[i]);
    const last = pts[pts.length - 1],
      mid = pts
        .slice(0, -1)
        .map((p) => p.lat + "," + p.lon)
        .join("|");
    return (
      `https://www.google.com/maps/dir/?api=1&destination=${last.lat},${last.lon}&travelmode=driving` +
      (mid ? `&waypoints=${encodeURIComponent(mid)}` : "")
    );
  }
  function contactBtns(s) {
    if (!s.phone) return "";
    return `<a class="btn" href="tel:+${s.phone}">Ligar ${esc(fmtPhone(s.phone))}</a><a class="btn" href="https://wa.me/${s.phone}" target="_blank" rel="noopener">WhatsApp</a>`;
  }
  function badges(id) {
    const c = S.cons[id];
    if (!c) return "";
    let h = "";
    if (c.urgent) h += '<span class="badge urg">URGENTE</span>';
    if (c.after != null || c.before != null)
      h += `<span class="badge win">${c.after != null ? "a partir de " + hhmm(c.after) : ""}${c.after != null && c.before != null ? " · " : ""}${c.before != null ? "até " + hhmm(c.before) : ""}</span>`;
    return h;
  }

  /* ---------- desenho da tela ---------- */
  function renderStats() {
    const pen = pending(),
      fin = doneList();
    const st = pathStats(curOrigin(), pen);
    const okPk = S.ids.reduce((a, i) => a + (S.done[i] ? S.stops[i].n : 0), 0);
    const failPk = S.ids.reduce(
      (a, i) => a + (S.fail[i] ? S.stops[i].n : 0),
      0,
    );
    const pk = S.ids.reduce((a, i) => a + S.stops[i].n, 0);
    const svc = Math.max(0, cfg.svc) * 60 * pen.length;
    const eta = pen.length
      ? hhmm(
          nowSec() +
            st.sec +
            svc +
            (cfg.loop ? edge(pen[pen.length - 1], "S", "dur") : 0),
        )
      : null;
    $("#stats").innerHTML =
      `<span><b>${okPk}</b>/${pk} pacotes entregues</span>` +
      (failPk ? `<span><b>${failPk}</b> não entregues</span>` : "") +
      `<span><b>${pen.length}</b> paradas restantes</span>` +
      `<span>~<b>${st.km.toFixed(1)} km</b> · <b>${fmtDur(st.sec / 60)}</b> de deslocamento ${S.roads ? "(pelas ruas)" : "(estimativa em linha reta)"}</span>` +
      (eta ? `<span>fim previsto <b>~${eta}</b></span>` : "");
    $("#prog").style.width = (100 * fin.length) / S.order.length + "%";
    const nFlags = Object.keys(S.flags || {}).filter((id) => !isFin(id)).length;
    $("#warnbox").innerHTML =
      (S.skipped
        ? `<div class="warn">${S.skipped} pacote(s) sem coordenada válida foram ignorados.</div>`
        : "") +
      (nFlags
        ? `<div class="warn">${nFlags} parada(s) com endereço suspeito (marcadas com ⚠ na lista).</div>`
        : "");
  }
  function renderNow() {
    const pen = pending(),
      el = $("#now");
    if (!pen.length) {
      el.innerHTML =
        '<h2>Rota concluída</h2><p class="meta">Todas as paradas foram marcadas. Veja o resumo do dia mais abaixo.</p>';
      return;
    }
    const id = pen[0],
      s = S.stops[id],
      num = S.order.indexOf(id) + 1;
    const next = pen.slice(1, 3);
    const fl = (S.flags && S.flags[id]) || [];
    el.innerHTML = `
    <h2><span>Agora · parada ${num} de ${S.order.length}</span><span class="pk">${pen.length} restantes</span></h2>
    <div class="addr">${esc(s.street)}${s.n > 1 ? `<span class="pk">${s.n} pacotes</span>` : ""}${badges(id)}</div>
    <div class="meta">${esc(s.bairro)}${s.zip ? " · " + esc(s.zip) : ""}</div>
    ${s.obs.length ? `<div class="obs">${s.obs.map(esc).join(" | ")}</div>` : ""}
    ${fl.map((m) => `<div class="flag">⚠ ${esc(m)}</div>`).join("")}
    <div class="bigrow">
      <a class="btn primary" href="${navUrl(s)}" target="_blank" rel="noopener">Navegar (${navName()})</a>
      <button class="ok" data-act="done" data-id="${esc(id)}">Entregue</button>
      <button data-act="failmenu" data-id="${esc(id)}">Não entreguei</button>
    </div>
    ${S.failFor === id ? `<div class="chips">${REASONS.map((r) => `<button data-act="fail" data-id="${esc(id)}" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}</div>` : ""}
    ${s.phone ? `<div class="acts">${contactBtns(s)}</div>` : ""}
    ${cfg.nav === "maps" && pen.length > 1 ? `<div class="acts"><a class="btn" href="${multiMapsUrl(pen)}" target="_blank" rel="noopener">Abrir as próximas ${Math.min(9, pen.length)} no Google Maps</a></div>` : ""}
    ${next.length ? `<div class="next"><b>Depois:</b>${next.map((n) => `<div>${S.order.indexOf(n) + 1}. ${esc(S.stops[n].street)} <span class="meta">· ${esc(S.stops[n].bairro)}</span></div>`).join("")}</div>` : ""}`;
  }
  function conBlock(id) {
    const c = S.cons[id] || {};
    return `<div class="cons">
    <label><input type="checkbox" data-con="urgent" ${c.urgent ? "checked" : ""}> Urgente</label>
    <label>Depois das <input type="time" data-con="after" value="${c.after != null ? hhmm(c.after) : ""}"></label>
    <label>Até <input type="time" data-con="before" value="${c.before != null ? hhmm(c.before) : ""}"></label>
    <button data-act="savecon" data-id="${esc(id)}">Salvar e reotimizar</button></div>`;
  }
  function stopCard(id, idx, pen) {
    const s = S.stops[id],
      d = !!S.done[id],
      f = S.fail[id],
      fin = d || !!f,
      pi = pen.indexOf(id);
    const fl = (S.flags && S.flags[id]) || [];
    const fi = S.fitInfo && S.fitInfo.id === id;
    return `<div class="stop${d ? " done" : ""}${f ? " done failed" : ""}${id === selId ? " sel" : ""}" data-id="${esc(id)}">
    <div class="num">${idx + 1}</div>
    <div class="body">
      <div class="addr">${esc(s.street)}${s.n > 1 ? `<span class="pk">${s.n} pacotes</span>` : ""}${badges(id)}</div>
      <div class="meta">${esc(s.bairro)}${s.zip ? " · " + esc(s.zip) : ""}${f ? " · <b>" + esc(f) + "</b>" : ""}</div>
      ${s.obs.length ? `<div class="obs">${s.obs.map(esc).join(" | ")}</div>` : ""}
      ${fin ? "" : fl.map((m) => `<div class="flag">⚠ ${esc(m)}</div>`).join("")}
      <div class="acts">
        <a class="btn" href="${navUrl(s)}" target="_blank" rel="noopener">${navName()}</a>
        ${
          fin
            ? `<button data-act="${d ? "done" : "retry"}" data-id="${esc(id)}">${d ? "Desfazer" : "Tentar de novo"}</button>`
            : `<button class="ok" data-act="done" data-id="${esc(id)}">Entregue</button>
                <button data-act="failmenu" data-id="${esc(id)}">Não entreguei</button>
                <button data-act="up" data-id="${esc(id)}" ${pi === 0 ? "disabled" : ""} aria-label="Subir">↑</button><button data-act="down" data-id="${esc(id)}" ${pi === pen.length - 1 ? "disabled" : ""} aria-label="Descer">↓</button>`
        }
      </div>
      ${S.failFor === id && !fin ? `<div class="chips">${REASONS.map((r) => `<button data-act="fail" data-id="${esc(id)}" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}</div>` : ""}
      ${s.phone ? `<div class="acts">${contactBtns(s)}</div>` : ""}
      <details><summary>Códigos (${s.tns.length})</summary><div class="tn">${s.tns.map(esc).join("<br>")}</div></details>
      ${
        fin
          ? ""
          : `<details${fi || S.cons[id] ? " open" : ""}><summary>Ajustar posição e horário</summary>
        <div class="acts"><button data-act="fit" data-id="${esc(id)}">Melhor encaixe</button>
          <input type="number" class="posin" min="1" max="${S.order.length}" inputmode="numeric" placeholder="nº"><button data-act="goto" data-id="${esc(id)}">Mover para o nº</button></div>
        ${fi ? `<div class="obs">${esc(S.fitInfo.text)}${S.fitInfo.pos !== null ? ` <button data-act="apply" data-id="${esc(id)}">Aplicar</button>` : ""}</div>` : ""}
        ${conBlock(id)}
      </details>`
      }
    </div></div>`;
  }
  function renderList() {
    const pen = pending(),
      fin = doneList();
    let html = "",
      lastB = null;
    pen.forEach((id) => {
      const s = S.stops[id],
        b = norm(s.bairro);
      if (b !== lastB) {
        let k = 0;
        for (
          let i = pen.indexOf(id);
          i < pen.length && norm(S.stops[pen[i]].bairro) === b;
          i++
        )
          k++;
        html += `<div class="zone">${esc(s.bairro || "Sem bairro")} · ${k} ${k > 1 ? "paradas" : "parada"}</div>`;
        lastB = b;
      }
      html += stopCard(id, S.order.indexOf(id), pen);
    });
    const ok = fin.filter((i) => S.done[i]),
      bad = fin.filter((i) => S.fail[i]);
    if (ok.length) {
      html += `<div class="sep">Entregues (${ok.length})</div>`;
      ok.forEach((id) => (html += stopCard(id, S.order.indexOf(id), pen)));
    }
    if (bad.length) {
      html += `<div class="sep">Não entregues (${bad.length})</div>`;
      bad.forEach((id) => (html += stopCard(id, S.order.indexOf(id), pen)));
    }
    $("#list").innerHTML = html;
  }
  function dayStats() {
    const okIds = S.ids.filter((i) => S.done[i]),
      badIds = S.ids.filter((i) => S.fail[i]);
    const pk = (a) => a.reduce((t, i) => t + S.stops[i].n, 0);
    const reasons = {};
    badIds.forEach((i) => {
      reasons[S.fail[i]] = (reasons[S.fail[i]] || 0) + S.stops[i].n;
    });
    const ts = Object.values(S.times)
      .filter(Boolean)
      .sort((a, b) => a - b);
    let mins = null,
      first = null,
      last = null;
    if (ts.length >= 2) {
      first = ts[0];
      last = ts[ts.length - 1];
      mins = (last - first) / 60000;
    }
    const hist = store.get("rota:hist") || [];
    return {
      okPk: pk(okIds),
      okStops: okIds.length,
      badPk: pk(badIds),
      reasons,
      mins,
      first,
      last,
      hist,
    };
  }
  function reportText() {
    const d = dayStats(),
      dt = new Date().toLocaleDateString("pt-BR");
    let t = `Resumo da rota — ${dt}\nEntregues: ${d.okPk} pacotes (${d.okStops} paradas)\n`;
    t += `Não entregues: ${d.badPk} pacotes`;
    const rs = Object.entries(d.reasons);
    if (rs.length) t += " — " + rs.map(([r, n]) => `${r}: ${n}`).join("; ");
    if (d.mins != null) {
      t += `\nTempo entre a 1ª e a última marcação: ${fmtDur(d.mins)} (${hhmm(d.first / 1000 - new Date(d.first).getTimezoneOffset() * 60)} às ${hhmm(d.last / 1000 - new Date(d.last).getTimezoneOffset() * 60)})`;
      if (d.mins >= 10)
        t += ` · ${(d.okStops / (d.mins / 60)).toFixed(1)} paradas/hora`;
    }
    return t;
  }
  function renderReport() {
    const d = dayStats(),
      el = $("#report");
    const rs = Object.entries(d.reasons);
    el.className = "card rep";
    el.innerHTML = `<h2>Resumo do dia</h2>
    <p><b>${d.okPk}</b> pacotes entregues em <b>${d.okStops}</b> paradas${d.badPk ? ` · <b>${d.badPk}</b> não entregues` : ""}</p>
    ${rs.length ? `<p class="meta">${rs.map(([r, n]) => esc(r) + ": " + n).join(" · ")}</p>` : ""}
    ${d.mins != null ? `<p class="meta">Tempo entre a primeira e a última marcação: ${fmtDur(d.mins)}${d.mins >= 10 ? ` · ${(d.okStops / (d.mins / 60)).toFixed(1)} paradas/hora` : ""}</p>` : '<p class="meta">Marque as entregas para ver tempo e ritmo.</p>'}
    <div class="row" style="margin-top:8px"><button data-act="copyrep">Copiar resumo</button><button data-act="endday">Encerrar dia (guardar no histórico)</button></div>
    ${
      d.hist.length
        ? `<table><tr><th>Dia</th><th>Entregues</th><th>Não entreg.</th><th>Tempo</th></tr>${d.hist
            .slice(-7)
            .reverse()
            .map(
              (h) =>
                `<tr><td>${esc(h.date)}</td><td>${h.ok}</td><td>${h.fail}</td><td>${h.min != null ? fmtDur(h.min) : "—"}</td></tr>`,
            )
            .join("")}</table>`
        : ""
    }`;
  }
  function renderSettings() {
    $("#cfgNav").value = cfg.nav;
    $("#cfgAuto").checked = !!cfg.auto;
    $("#cfgBig").checked = !!cfg.big;
    $("#cfgLoop").checked = !!cfg.loop;
    $("#cfgSvc").value = cfg.svc;
    $("#cfgStart").value = cfg.startAt || "";
    document.body.classList.toggle("big", !!cfg.big);
    const n = Object.keys(prefs).length;
    $("#prefInfo").textContent = n
      ? `${n} ajuste(s) de ordem guardados, usados para sugerir rotas melhores com os mesmos endereços.`
      : "Nenhum ajuste guardado ainda. Quando você mover uma parada na mão, o app aprende.";
  }
  function render(fit) {
    renderStats();
    renderNow();
    renderMap(fit);
    renderList();
    renderReport();
    renderSettings();
    if (S.roads) scheduleLegs();
  }

  /* ---------- ações ---------- */
  function select(id, fromMap) {
    selId = id;
    render();
    if (fromMap) {
      const el = document.querySelector(
        '.stop[data-id="' + CSS.escape(id) + '"]',
      );
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const s = S.stops[id];
      map.panTo([s.lat, s.lon]);
      $("#map").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
  function markDone(id) {
    S.done[id] = true;
    delete S.fail[id];
    S.times[id] = Date.now();
    S.lastDone = id;
    S.failFor = null;
  }
  function markFail(id, reason) {
    S.fail[id] = reason;
    delete S.done[id];
    S.times[id] = Date.now();
    S.lastDone = id;
    S.failFor = null;
  }
  function undo(id) {
    delete S.done[id];
    delete S.fail[id];
    delete S.times[id];
    if (S.lastDone === id) S.lastDone = null;
  }
  function afterMark() {
    save();
    render();
    const nx = pending()[0];
    if (cfg.auto && nx) {
      try {
        window.open(navUrl(S.stops[nx]), "_blank");
      } catch (e) {}
    }
  }
  function bump(k) {
    prefs[k] = Math.min(3, (prefs[k] || 0) + 1);
    store.set("rota:prefs", prefs);
  }
  function learn(id) {
    const pen = pending(),
      i = pen.indexOf(id);
    if (i < 0) return;
    if (i > 0) bump(pen[i - 1] + ">" + id);
    if (i < pen.length - 1) bump(id + ">" + pen[i + 1]);
    toast("Parada movida. Guardei esse ajuste para as próximas rotas.");
  }
  function bestInsertion(id) {
    const pen = pending(),
      o = curOrigin(),
      rest = pen.filter((x) => x !== id);
    const cur = pathSec(o, pen);
    let best = 1e18,
      bp = 0;
    for (let pos = 0; pos <= rest.length; pos++) {
      const c = pathSec(o, rest.slice(0, pos).concat([id], rest.slice(pos)));
      if (c < best - 1e-9) {
        best = c;
        bp = pos;
      }
    }
    return { pos: bp, delta: cur - best, rest, curPos: pen.indexOf(id) };
  }
  function placeAt(id, pos) {
    const rest = pending().filter((x) => x !== id);
    pos = Math.max(0, Math.min(pos, rest.length));
    S.order = doneList().concat(rest.slice(0, pos), [id], rest.slice(pos));
    save();
    render();
    learn(id);
  }
  function showFit(id) {
    const r = bestInsertion(id),
      num = (x) => S.order.indexOf(x) + 1;
    const a = r.pos > 0 ? r.rest[r.pos - 1] : null,
      b = r.pos < r.rest.length ? r.rest[r.pos] : null;
    if (r.delta < 20 || r.pos === r.curPos)
      S.fitInfo = {
        id,
        text: "Já está na melhor posição segundo os dados de ruas do mapa.",
        pos: null,
      };
    else {
      const where =
        (a ? "depois do nº " + num(a) : "no começo") +
        (b ? ", antes do nº " + num(b) : ", no fim");
      S.fitInfo = {
        id,
        text: `Melhor encaixe: ${where}. Economiza ~${(r.delta / 60).toFixed(1)} min.`,
        pos: r.pos,
      };
    }
    render();
  }
  function move(id, dir) {
    const pen = pending(),
      i = pen.indexOf(id),
      j = i + dir;
    if (j < 0 || j >= pen.length) return;
    const t = pen[i];
    pen[i] = pen[j];
    pen[j] = t;
    S.order = doneList().concat(pen);
    save();
    render();
    learn(id);
  }
  function setStart(pt, msg) {
    S.start = pt;
    dropStartLegs();
    map.panTo([pt.lat, pt.lon]);
    work(async () => {
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      S.order = doneList().concat(optimize(curOrigin(), pending()));
      if (msg) toast(msg);
    });
  }
  function reoptRest(msg) {
    work(async () => {
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      S.order = doneList().concat(optimize(curOrigin(), pending()));
      if (msg) toast(msg);
    });
  }
  function act(a, id, el) {
    if (a === "done") {
      if (S.done[id]) undo(id);
      else markDone(id);
      afterMark();
    } else if (a === "retry") {
      undo(id);
      save();
      render();
    } else if (a === "failmenu") {
      S.failFor = S.failFor === id ? null : id;
      render();
    } else if (a === "fail") {
      markFail(id, el.dataset.reason);
      afterMark();
    } else if (a === "up") move(id, -1);
    else if (a === "down") move(id, 1);
    else if (a === "fit") showFit(id);
    else if (
      a === "apply" &&
      S.fitInfo &&
      S.fitInfo.id === id &&
      S.fitInfo.pos !== null
    ) {
      const p = S.fitInfo.pos;
      S.fitInfo = null;
      placeAt(id, p);
    } else if (a === "goto") {
      const st = el.closest(".stop"),
        v = parseInt(st.querySelector(".posin").value, 10);
      if (!(v >= 1)) {
        toast("Digite o número da posição.");
        return;
      }
      S.fitInfo = null;
      placeAt(id, v - 1 - doneList().length);
    } else if (a === "savecon") {
      const st = el.closest(".stop"),
        g = (k) => st.querySelector('[data-con="' + k + '"]');
      const c = {
        urgent: g("urgent").checked,
        after: parseHM(g("after").value),
        before: parseHM(g("before").value),
      };
      if (!c.urgent && c.after == null && c.before == null) delete S.cons[id];
      else S.cons[id] = c;
      reoptRest("Restrição salva e rota recalculada");
    } else if (a === "copyrep") {
      const t = reportText();
      try {
        navigator.clipboard.writeText(t).then(
          () => toast("Resumo copiado."),
          () => toast("Não consegui copiar neste navegador."),
        );
      } catch (e) {
        toast("Não consegui copiar neste navegador.");
      }
    } else if (a === "endday") {
      const d = dayStats(),
        h = store.get("rota:hist") || [];
      const date = new Date().toLocaleDateString("pt-BR");
      const rec = {
        date,
        ok: d.okPk,
        fail: d.badPk,
        min: d.mins != null ? Math.round(d.mins) : null,
      };
      const i = h.findIndex((x) => x.date === date);
      if (i >= 0) h[i] = rec;
      else h.push(rec);
      store.set("rota:hist", h.slice(-30));
      toast("Dia guardado no histórico.");
      renderReport();
    }
  }

  /* ---------- eventos ---------- */
  $("#file").addEventListener("change", (e) => loadFile(e.target.files[0]));
  const drop = $("#drop");
  ["dragenter", "dragover"].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add("over");
    }),
  );
  ["dragleave", "drop"].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove("over");
    }),
  );
  drop.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));

  let confirmReset = null;
  $("#btnOpt").addEventListener("click", () => {
    const b = $("#btnOpt");
    if (S.order.some(isFin) && !confirmReset) {
      b.textContent = "Confirmar: apaga as marcações";
      confirmReset = setTimeout(() => {
        b.textContent = "Refazer do zero";
        confirmReset = null;
      }, 4000);
      return;
    }
    clearTimeout(confirmReset);
    confirmReset = null;
    b.textContent = "Refazer do zero";
    work(async () => {
      S.done = {};
      S.fail = {};
      S.times = {};
      S.lastDone = null;
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      S.order = optimize("S", S.ids);
      toast("Rota refeita do zero");
    });
  });
  $("#btnRe").addEventListener("click", () =>
    reoptRest("Restantes reotimizadas a partir da última entrega"),
  );
  $("#btnFit").addEventListener("click", () => fitAll());
  $("#btnNew").addEventListener("click", () => {
    if (S && S.busy) return;
    S = null;
    selId = null;
    $("#app").classList.add("hidden");
    $("#intro").classList.remove("hidden");
    $("#sub").classList.remove("hidden");
    $("#file").value = "";
  });
  $("#btnCopy").addEventListener("click", () => {
    const t =
      "Ordem\tCódigo\tEndereço\n" +
      S.order
        .map((id, i) =>
          S.stops[id].tns
            .map((tn) => i + 1 + "\t" + tn + "\t" + S.stops[id].street)
            .join("\n"),
        )
        .join("\n");
    try {
      navigator.clipboard.writeText(t).then(
        () => toast("Ordem copiada. Cole numa planilha ou no WhatsApp."),
        () => toast("Não consegui copiar neste navegador."),
      );
    } catch (e) {
      toast("Não consegui copiar neste navegador.");
    }
  });
  $("#btnGps").addEventListener("click", () => {
    if (!navigator.geolocation) {
      toast("Este aparelho não tem GPS no navegador.");
      return;
    }
    toast("Buscando sua localização…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const pt = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        if (meMk) meMk.remove();
        meMk = L.marker([pt.lat, pt.lon], {
          icon: L.divIcon({
            className: "",
            html: '<div class="me"></div>',
            iconSize: [16, 16],
            iconAnchor: [8, 8],
          }),
          interactive: false,
        }).addTo(map);
        setStart(pt, "Início = sua localização. Rota recalculada.");
      },
      (err) =>
        toast(
          err.code === 1
            ? "Permissão de localização negada."
            : "Não consegui pegar a localização.",
        ),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
  });
  function delegate(root) {
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-act]");
      if (b) {
        act(b.dataset.act, b.dataset.id, b);
        return;
      }
      if (root.id === "list") {
        const st = e.target.closest(".stop");
        if (st && !e.target.closest("a,details,input,button"))
          select(st.dataset.id, false);
      }
    });
  }
  ["#now", "#list", "#report"].forEach((s) => delegate($(s)));

  // ajustes
  $("#cfgNav").addEventListener("change", (e) => {
    cfg.nav = e.target.value;
    saveCfg();
    if (S) render();
  });
  $("#cfgAuto").addEventListener("change", (e) => {
    cfg.auto = e.target.checked;
    saveCfg();
  });
  $("#cfgBig").addEventListener("change", (e) => {
    cfg.big = e.target.checked;
    saveCfg();
    renderSettings();
    if (map) setTimeout(() => map.invalidateSize(), 50);
  });
  $("#cfgLoop").addEventListener("change", (e) => {
    cfg.loop = e.target.checked;
    saveCfg();
  });
  $("#cfgSvc").addEventListener("change", (e) => {
    const v = parseFloat(e.target.value);
    cfg.svc = isFinite(v) ? Math.max(0, Math.min(30, v)) : 2;
    saveCfg();
    if (S) render();
  });
  $("#cfgStart").addEventListener("change", (e) => {
    cfg.startAt = e.target.value || "";
    saveCfg();
  });
  $("#btnForget").addEventListener("click", () => {
    prefs = {};
    store.del("rota:prefs");
    renderSettings();
    toast("Ajustes aprendidos apagados.");
  });
  renderSettings();

  /* ---------- PWA ---------- */
  let deferred = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    $("#btnInstall").classList.remove("hidden");
  });
  $("#btnInstall").addEventListener("click", async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    $("#btnInstall").classList.add("hidden");
  });
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () =>
      navigator.serviceWorker.register("sw.js").catch(() => {}),
    );
  }
})();
