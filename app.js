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
    e.classList.remove("act");
    e.classList.add("on");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => e.classList.remove("on"), 2400);
  }
  function toastAct(text, label, fn) {
    const e = $("#toast");
    e.innerHTML =
      esc(text) + ' <button class="tact">' + esc(label) + "</button>";
    e.classList.add("on", "act");
    clearTimeout(toast.t);
    e.querySelector("button").onclick = () => {
      e.classList.remove("on", "act");
      fn();
    };
    toast.t = setTimeout(() => e.classList.remove("on", "act"), 7000);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const APP_VERSION = "v24 · 05/12";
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
  const clock = (ms) => {
    const d = new Date(ms);
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  };
  const nowSec = () => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  };

  /* ---------- ajustes e aprendizado ---------- */
  const cfg = Object.assign(
    {
      nav: "waze",
      auto: false,
      big: false,
      loop: false,
      svc: 2,
      startAt: "",
      awake: true,
      map: "dark",
    },
    store.get("rota:cfg") || {},
  );
  const saveCfg = () => store.set("rota:cfg", cfg);
  let notes = store.get("rota:notes") || {}; // anotações por endereço (valem para todos os dias)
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
    meMk = null,
    markers = {},
    watchId = null,
    wl = null;

  const isFin = (id) => !!(S.done[id] || S.fail[id] || S.rem[id]);
  const pending = () => S.order.filter((i) => !isFin(i));
  const doneList = () => S.order.filter(isFin);
  function curOrigin() {
    return S.lastDone && isFin(S.lastDone) && S.stops[S.lastDone]
      ? S.lastDone
      : "S";
  }
  const todayKey = () => new Date().toLocaleDateString("en-CA");
  const dmy = (k) => {
    const m = /(\d+)-(\d+)-(\d+)/.exec(k || "");
    return m ? m[3] + "/" + m[2] : "";
  };
  function ledgerUpdate() {
    const L = getL(),
      t = todayKey(),
      cut = new Date(Date.now() - 21 * 864e5).toLocaleDateString("en-CA");
    Object.keys(L).forEach((k) => {
      if (L[k].d < cut) delete L[k];
    });
    S.ids.forEach((id) => {
      const st = S.stops[id],
        s = S.done[id]
          ? "ok"
          : S.fail[id]
            ? "fail"
            : S.rem[id]
              ? "rem"
              : "pend";
      st.tns.forEach((tn) => {
        const o = L[tn],
          e = { d: t, s, a: st.street, b: st.bairro };
        if (S.fail[id]) {
          e.r = S.fail[id];
          if (S.failNote[id]) e.n = S.failNote[id];
        }
        if (o) {
          if (o.d === t && o.p) e.p = o.p;
          else if (o.d !== t && o.s !== "ok" && o.s !== "rem")
            e.p = { d: o.d, s: o.s, r: o.r || "" };
        }
        L[tn] = e;
      });
    });
    S._L = L;
    store.set("rota:ledger", L);
    const d = dayStats(),
      h = store.get("rota:hist") || [],
      date = new Date().toLocaleDateString("pt-BR"),
      k = todayKey() + "|" + S.sig;
    if (d.okPk || d.badPk) {
      const tot = S.ids.reduce((a, i) => a + (S.rem[i] ? 0 : S.stops[i].n), 0),
        pc = typeof paceCalc === "function" ? paceCalc() : null;
      const rec = {
        k,
        date,
        name: S.name || "",
        stops: S.ids.filter((i) => !S.rem[i]).length,
        pk: tot,
        ok: d.okPk,
        fail: d.badPk,
        pend: Math.max(0, tot - d.okPk - d.badPk),
        min: d.mins != null ? Math.round(d.mins) : null,
        t0: d.first,
        t1: d.last,
        delay: pc && pc.pairs >= 3 ? Math.round(pc.delay / 60) : null,
        fails: d.badList
          .slice(0, 40)
          .map((f) => ({
            a: f.street,
            b: f.bairro,
            r: f.reason,
            n: f.n,
            o: f.note || "",
          })),
      };
      const i = h.findIndex((x) => x.k === k);
      if (i >= 0) h[i] = rec;
      else h.push(rec);
      store.set("rota:hist", h.slice(-60));
    }
  }
  function getL() {
    return S._L || (S._L = store.get("rota:ledger") || {});
  }
  function prevInfo(id) {
    const L = getL(),
      st = S.stops[id];
    let p = null;
    st.tns.forEach((tn) => {
      if (L[tn] && L[tn].p && !p) p = L[tn].p;
    });
    return p;
  }
  function missingPrev() {
    const L = getL(),
      t = todayKey(),
      have = new Set();
    S.ids.forEach((id) => S.stops[id].tns.forEach((x) => have.add(x)));
    return Object.entries(L)
      .filter(
        ([tn, e]) => e.d < t && e.s !== "ok" && e.s !== "rem" && !have.has(tn),
      )
      .map(([tn, e]) => ({ tn, ...e }));
  }
  function save() {
    if (!S) return;
    try {
      ledgerUpdate();
    } catch (e) {
      console.error(e);
    }
    store.set("rota:" + S.sig, {
      order: S.order,
      done: S.done,
      fail: S.fail,
      rem: S.rem,
      celebrated: !!S.celebrated,
      times: S.times,
      cons: S.cons,
      start: S.start,
      lastDone: S.lastDone,
      failNote: S.failNote,
      where: S.where,
      bagOf: S.bagOf,
      bagCfg: S.bagCfg,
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
  /* ---- separa "rua + número" dos detalhes (quadra, casa, bloco...) para agrupar o mesmo prédio/condomínio ---- */
  const DETAIL =
    /\b(?:quadra|qd|q|casa|cs|c|lote|lt|l|bloco|bl|apartamento|apto|ap)\.?\s*-?\s*[0-9]+[a-z]?\b/gi;
  const STREET_WORDS = new Set([
    "rua",
    "r",
    "av",
    "avenida",
    "travessa",
    "trav",
    "alameda",
    "estrada",
    "rodovia",
    "beco",
    "via",
  ]);
  const ABBR = [
    [/^r\s+/, "rua "],
    [/^av\s+/, "avenida "],
    [/^trav\s+/, "travessa "],
    [/^est\s+/, "estrada "],
    [/^rod\s+/, "rodovia "],
    [/^al\s+/, "alameda "],
  ];
  function splitAddress(addr) {
    const parts = addr
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    let ni = -1;
    for (let i = 1; i < parts.length; i++) {
      if (/^(\d+[a-z]?|s\/n|sn)$/i.test(parts[i])) {
        ni = i;
        break;
      }
    }
    if (ni < 0) {
      const st = parts.slice(0, 2).join(", ") || addr;
      return { street: st, key: norm(st), obs: parts.slice(2) };
    }
    const det = [];
    let st = parts
      .slice(0, ni)
      .join(", ")
      .replace(DETAIL, (m, off, str) => {
        const w = str
          .slice(0, off)
          .trim()
          .split(/\s+/)
          .pop()
          .toLowerCase()
          .replace(/\./g, "");
        if (m.replace(/[^a-z]/gi, "").length === 1 && STREET_WORDS.has(w))
          return m; // ex.: "Rua C 12" é nome de rua
        det.push(m.trim());
        return " ";
      })
      .replace(/\s+/g, " ")
      .replace(/[\s,\-]+$/, "")
      .trim();
    if (!st) st = parts[0];
    const num = parts[ni];
    let k = norm(st).replace(/\./g, "").replace(/\s+/g, " ");
    for (const [re, rp] of ABBR) k = k.replace(re, rp);
    const obs = [];
    if (det.length) obs.push(det.join(" "));
    parts.slice(ni + 1).forEach((x) => obs.push(x));
    return { street: st + ", " + num, key: k + "|" + norm(num), obs };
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
      const sp = splitAddress(addr);
      const street = sp.street;
      const key = sp.key + "|" + norm(city);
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
      sp.obs.forEach((o) => {
        if (o && !s.obs.includes(o)) s.obs.push(o);
      });
      if (tn) s.tns.push(tn);
      if (!s.phone) {
        const m = PHONE.exec(sp.obs.join(", "));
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
        const ac = new AbortController(),
          to = setTimeout(() => ac.abort(), 25000);
        let r;
        try {
          r = await fetch(url, { signal: ac.signal });
        } finally {
          clearTimeout(to);
        }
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
      const m = await fullTable(pts, pts, (k, t) => {
        if (LD.on) loadProg(k, t);
        else toast(`Calculando ruas reais… ${k}/${t}`);
      });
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

  /* ---------- GPS e tela ligada ---------- */
  function getPosOnce(ms) {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      let done = false;
      const t = setTimeout(() => {
        if (!done) {
          done = true;
          res(null);
        }
      }, ms);
      navigator.geolocation.getCurrentPosition(
        (p) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          res({ lat: p.coords.latitude, lon: p.coords.longitude });
        },
        () => {
          if (done) return;
          done = true;
          clearTimeout(t);
          res(null);
        },
        { enableHighAccuracy: true, timeout: ms, maximumAge: 30000 },
      );
    });
  }
  const DOT_ICON = () =>
    L.divIcon({
      className: "",
      html: '<div class="me"></div>',
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
  const CAR_ICON = () =>
    L.divIcon({
      className: "",
      html: '<div class="car"><svg viewBox="0 0 40 40" width="40" height="40"><path d="M20 3 L34 35 L20 28 L6 35 Z" fill="#6d5efc" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20],
    });
  function bearingDeg(a, b) {
    const r = Math.PI / 180,
      y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r),
      x =
        Math.cos(a.lat * r) * Math.sin(b.lat * r) -
        Math.sin(a.lat * r) *
          Math.cos(b.lat * r) *
          Math.cos((b.lon - a.lon) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function updateMe() {
    if (!map || !S || !S.me) return;
    const nav = !!NAV.on;
    if (!meMk)
      meMk = L.marker([S.me.lat, S.me.lon], {
        icon: nav ? CAR_ICON() : DOT_ICON(),
        interactive: false,
        zIndexOffset: 1500,
      }).addTo(map);
    else meMk.setLatLng([S.me.lat, S.me.lon]);
    if (meMk._nav !== nav) {
      meMk.setIcon(nav ? CAR_ICON() : DOT_ICON());
    }
    meMk._nav = nav;
    if (nav) {
      const el = meMk.getElement(),
        car = el && el.querySelector(".car");
      if (car)
        car.style.transform =
          "rotate(" + (NAV.hu ? 0 : Math.round(S.me.hd || 0)) + "deg)";
    }
  }
  function startWatch() {
    if (watchId !== null || !navigator.geolocation) return;
    try {
      watchId = navigator.geolocation.watchPosition(
        (p) => {
          if (!S) return;
          const c = p.coords,
            prev = S.me,
            pos = { lat: c.latitude, lon: c.longitude };
          let hd = prev ? prev.hd : undefined;
          if (
            c.heading != null &&
            !isNaN(c.heading) &&
            (c.speed == null || c.speed > 1.2)
          )
            hd = c.heading;
          else if (prev && hav(prev, pos) * 1000 > 7)
            hd = bearingDeg(prev, pos);
          S.me = { lat: pos.lat, lon: pos.lon, t: Date.now(), hd, sp: c.speed };
          updateMe();
          if (NAV.on) navTick();
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000 },
      );
    } catch (e) {}
  }
  async function wake() {
    try {
      if (cfg.awake && "wakeLock" in navigator && !wl) {
        wl = await navigator.wakeLock.request("screen");
        wl.addEventListener("release", () => {
          wl = null;
        });
      }
    } catch (e) {
      wl = null;
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && S) wake();
  });
  function applyMapTheme() {
    const dark = cfg.map !== "light";
    $("#map").classList.toggle("darkmap", dark);
  }
  if (window.matchMedia)
    matchMedia("(prefers-color-scheme: dark)").addEventListener(
      "change",
      applyMapTheme,
    );

  /* ---------- sessão (arquivo carregado) ---------- */
  function startSession(parsed, name, isBoot) {
    const FX = store.get("rota:fix") || {};
    Object.keys(parsed.stops).forEach((k) => {
      if (FX[k]) Object.assign(parsed.stops[k], FX[k]);
    });
    const ids = Object.keys(parsed.stops);
    const sig = name + "|" + parsed.total + "|" + ids.length;
    S = {
      sig,
      name,
      stops: parsed.stops,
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
      rem: {},
      failNote: {},
      where: {},
      bagOf: {},
      bagCfg: { mode: "rota", n: 4 },
      times: {},
      cons: {},
      start: null,
      lastDone: null,
      noteFor: null,
      skipped: parsed.skipped,
      total: parsed.total,
      failFor: null,
      fitInfo: null,
      me: null,
    };
    const cen = {
      lat: ids.reduce((a, i) => a + parsed.stops[i].lat, 0) / ids.length,
      lon: ids.reduce((a, i) => a + parsed.stops[i].lon, 0) / ids.length,
    };
    const sv = store.get("rota:" + sig);
    const restored = !!(
      sv &&
      Array.isArray(sv.order) &&
      sv.order.length === ids.length &&
      sv.order.every((i) => parsed.stops[i])
    );
    if (restored) {
      S.order = sv.order;
      S.done = sv.done || {};
      S.fail = sv.fail || {};
      S.rem = sv.rem || {};
      S.celebrated = !!sv.celebrated;
      S.failNote = sv.failNote || {};
      S.where = sv.where || {};
      S.bagOf = sv.bagOf || {};
      S.bagCfg = sv.bagCfg || { mode: "rota", n: 4 };
      S.times = sv.times || {};
      S.cons = sv.cons || {};
      S.start = sv.start || cen;
      S.lastDone = sv.lastDone || null;
    } else {
      S.start = cen;
      S.order = optimize("S", ids, 0);
    }
    store.set("rota:last", {
      name,
      sig,
      stops: parsed.stops,
      skipped: parsed.skipped,
      total: parsed.total,
    });
    $("#app").classList.remove("hidden");
    document.body.classList.add("app-mode");
    applyMapTheme();
    render(true);
    wake();
    startWatch();
    const npk = ids.reduce((a, i) => a + parsed.stops[i].n, 0);
    work(async () => {
      if (!restored) {
        loadOpen("Preparando sua rota", [
          `Planilha lida: ${ids.length} paradas, ${npk} pacotes`,
          "Buscando sua localização",
          "Calculando as ruas",
          "Escolhendo a melhor ordem",
        ]);
        loadStep(1, "", 10);
        const me = await getPosOnce(6000);
        if (me) {
          S.start = me;
          S.me = { lat: me.lat, lon: me.lon, t: Date.now() };
          updateMe();
        }
        loadStep(2, "", 20);
      }
      await prepare();
      if (!restored) {
        loadStep(3, "", 90);
        await sleep(60);
        S.order = optimize("S", S.ids);
        save();
      } else
        toast(
          isBoot ? "Continuando a rota anterior" : "Rota anterior restaurada",
        );
    }, true);
  }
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
        if (!Object.keys(res.stops).length) {
          toast("Não achei paradas com coordenadas nessa planilha.");
          return;
        }
        startSession(res, file.name, false);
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

  /* ---------- tela de carregamento ---------- */
  const LD = { on: false, steps: [], i: 0, t0: 0, timer: null, pct: 0 };
  function loadDraw() {
    $("#loadSteps").innerHTML = LD.steps
      .map(
        (x, i) =>
          `<li class="${x.s}"><i>${x.s === "done" ? "✓" : x.s === "doing" ? "●" : "○"}</i><span>${esc(x.t)}${x.x ? ` <em>${esc(x.x)}</em>` : ""}</span></li>`,
      )
      .join("");
    $("#loadBar").style.width = Math.round(LD.pct) + "%";
  }
  function loadOpen(title, steps) {
    LD.on = true;
    LD.steps = steps.map((t) => ({ t, s: "wait", x: "" }));
    LD.i = -1;
    LD.t0 = Date.now();
    LD.pct = 3;
    $("#loadTitle").textContent = title;
    $("#loadSlow").classList.add("hidden");
    $("#load").classList.remove("hidden");
    clearInterval(LD.timer);
    LD.timer = setInterval(() => {
      if (Date.now() - LD.t0 > 70000) $("#loadSlow").classList.remove("hidden");
    }, 2000);
    loadDraw();
  }
  function loadStep(i, extra, pct) {
    if (!LD.on) return;
    LD.steps.forEach((x, k) => {
      if (k < i) x.s = "done";
      else if (k === i) {
        x.s = "doing";
        x.x = extra || "";
      }
    });
    LD.i = i;
    if (pct != null) LD.pct = pct;
    loadDraw();
  }
  function loadProg(k, t) {
    if (!LD.on) return;
    const x = LD.steps[LD.i];
    if (x) x.x = `${k} de ${t}`;
    LD.pct = Math.max(LD.pct, 20 + (65 * k) / t);
    loadDraw();
  }
  function loadClose() {
    if (!LD.on) return;
    LD.steps.forEach((x) => (x.s = "done"));
    LD.pct = 100;
    loadDraw();
    clearInterval(LD.timer);
    setTimeout(() => {
      if (!LD.on) return;
      LD.on = false;
      $("#load").classList.add("hidden");
    }, 350);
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
    loadClose();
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
    map = L.map("map", {
      zoomControl: false,
      attributionControl: false,
      rotate: true,
      bearing: 0,
      rotateControl: false,
      touchRotate: false,
      shiftKeyRotate: false,
      pitchDrag: false,
      touchPitch: false,
    });
    window.__rotaMap = map;
    map.on("dragstart", () => {
      if (NAV.on && NAV.follow) {
        NAV.follow = false;
        renderNav();
      }
    });
    map.on("click", (e) => {
      if (!MOVE.id || !MOVE.mk) return;
      MOVE.mk.setLatLng(e.latlng);
      MOVE.ll = { lat: e.latlng.lat, lon: e.latlng.lng };
      renderMove();
    });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
    }).addTo(map);
    L.control
      .attribution({ prefix: false })
      .addAttribution("© OpenStreetMap")
      .addTo(map);
    layer = L.layerGroup().addTo(map);
    if (window.ResizeObserver)
      new ResizeObserver(() => map.invalidateSize()).observe($("#mapwrap"));
    map.on("popupopen", (e) => {
      const el = e.popup.getElement();
      if (!el) return;
      el.querySelectorAll("[data-popact]").forEach((b) =>
        b.addEventListener("click", () => {
          const id = b.dataset.id,
            a = b.dataset.popact;
          if (a === "failmenu") {
            const box = el.querySelector(".pfail");
            box.innerHTML =
              '<div class="chips">' +
              REASONS.map(
                (r) => `<button data-r="${esc(r)}">${esc(r)}</button>`,
              ).join("") +
              "</div>";
            box.querySelectorAll("button").forEach((x) =>
              x.addEventListener("click", () => {
                map.closePopup();
                act("fail", id, {
                  dataset: { reason: x.dataset.r },
                  closest: () => null,
                });
              }),
            );
            return;
          }
          map.closePopup();
          if (a === "first") {
            S.fitInfo = null;
            placeAt(id, 0);
            fitFocus();
          } else if (
            a === "fixaddr" ||
            a === "editstop" ||
            a === "rmstop" ||
            a === "restore"
          )
            act(a, id, b);
          else if (a === "done" || a === "undo" || a === "markok") {
            act(a, id, b);
            if (a === "done" && S.confirmFor === id && pending()[0] !== id) {
              openPanel("list");
              setTimeout(() => {
                const c = document.querySelector(
                  '#list .stop[data-id="' + id + '"]',
                );
                if (c) c.scrollIntoView({ block: "center" });
              }, 100);
            }
          }
        }),
      );
    });
  }
  const COMM =
    /\b(loja|lojas|mercado|mercadinho|supermercado|padaria|farm[aá]cia|ltda|eireli|comercial|com[eé]rcio|oficina|lanchonete|restaurante|sal[aã]o|cl[ií]nica|escrit[oó]rio|empresa|galp[aã]o|sala|box|distribuidora|auto ?pe[cç]as|a[cç]ougue|hotel|pousada|consult[oó]rio|ag[eê]ncia|posto|academia|barbearia|papelaria|boutique|confec[cç][aã]o|[oó]tica|dep[oó]sito|atacad[aã]o|atacado|pet ?shop|shopping|bar|ponto)\b/gi;
  const LANDMARK =
    /(perto|pr[oó]x|lado|frente|atr[aá]s|esquina|fundos|depois|antes|ao fundo|na rua|dentro d|sobrado|casa)/i;
  function commAuto(id) {
    const s = S.stops[id];
    return (s.obs || []).some((seg) =>
      String(seg)
        .split(/[,;]/)
        .some((part) => {
          COMM.lastIndex = 0;
          let m;
          while ((m = COMM.exec(part))) {
            if (
              m[0].toLowerCase() === "ponto" &&
              !/ponto comercial/i.test(part)
            )
              continue;
            if (!LANDMARK.test(part.slice(0, m.index))) return true;
          }
          return false;
        }),
    );
  }
  const commKind = (id) => {
    const c = S.stops[id].com;
    return c === "y" ? "y" : c === "n" ? "" : commAuto(id) ? "auto" : "";
  };
  const pinIcon = (txt, cls, sz, cnt, com) =>
    L.divIcon({
      className: "",
      html: `<div class="pin ${cls}">${txt}${cnt > 1 ? `<span class="cnt">${cnt}</span>` : ""}${com ? `<span class="cm${com === "auto" ? " maybe" : ""}">C</span>` : ""}</div>`,
      iconSize: [sz, sz],
      iconAnchor: [sz / 2, sz / 2],
    });
  function fitAll() {
    if (!map || !S) return;
    const pts = S.order
      .map((i) => [S.stops[i].lat, S.stops[i].lon])
      .concat([[S.start.lat, S.start.lon]]);
    map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] });
  }
  function fitFocus() {
    if (!map || !S) return;
    map.invalidateSize();
    const o = curOrigin(),
      op = o === "S" ? S.start : S.stops[o];
    const pts = [[op.lat, op.lon]].concat(
      pending()
        .slice(0, 6)
        .map((i) => [S.stops[i].lat, S.stops[i].lon]),
    );
    if (S.me && Date.now() - S.me.t < 120000) pts.push([S.me.lat, S.me.lon]);
    if (pts.length < 2) {
      map.setView(pts[0], 17);
      return;
    }
    map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 17 });
  }
  function popupHtml(id, idx) {
    const s = S.stops[id];
    return `<b>${idx + 1}. ${esc(s.street)}</b><br><span class="meta">${esc(s.bairro)}${s.n > 1 ? " · " + s.n + " pacotes" : ""}</span>
    ${S.fail[id] ? `<div class="meta"><b>Não entregue: ${esc(S.fail[id])}</b></div>` : S.done[id] ? '<div class="meta"><b>Entregue</b></div>' : ""}
    <div class="pb"><a class="btn primary" href="${navUrl(s)}" target="_blank" rel="noopener">Navegar</a>${isFin(id) ? "" : `<button data-popact="first" data-id="${esc(id)}">Ir por esta primeiro</button>`}</div>
    <div class="pb">${
      S.rem[id]
        ? ""
        : S.done[id]
          ? `<button data-popact="undo" data-id="${esc(id)}">Desfazer</button><button data-popact="failmenu" data-id="${esc(id)}">Não entregue</button>`
          : S.fail[id]
            ? `<button class="ok" data-popact="markok" data-id="${esc(id)}">Entreguei</button><button data-popact="undo" data-id="${esc(id)}">Voltar p/ pendente</button>`
            : `<button class="ok" data-popact="done" data-id="${esc(id)}">Entregue</button><button data-popact="failmenu" data-id="${esc(id)}">Não entreguei</button>`
    }</div>
    <div class="pb pm">${S.rem[id] ? `<button data-popact="restore" data-id="${esc(id)}">Restaurar na rota</button>` : `<button data-popact="fixaddr" data-id="${esc(id)}">📍 Consertar endereço</button><button data-popact="editstop" data-id="${esc(id)}">✏️ Editar</button>${isFin(id) ? "" : `<button data-popact="rmstop" data-id="${esc(id)}">🗑 Remover</button>`}`}</div>
    <div class="pfail"></div>`;
  }
  function renderMap(fit) {
    if (!map) initMap();
    map.invalidateSize();
    const openId = Object.keys(markers || {}).find(
      (k) => markers[k].isPopupOpen && markers[k].isPopupOpen(),
    );
    layer.clearLayers();
    markers = {};
    const path = [curOrigin()].concat(pending());
    for (let k = 0; k < path.length - 1; k++) {
      const g = S.legs && S.legs[legKey(path[k], path[k + 1])];
      if (g && g.length > 1)
        L.polyline(g, { color: "#1f6feb", weight: 5, opacity: 0.85 }).addTo(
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
          { color: "#667085", weight: 2, opacity: 0.7, dashArray: "4 6" },
        ).addTo(layer);
      }
    }
    const cur = pending()[0];
    S.order.forEach((id, idx) => {
      const s = S.stops[id];
      const cls = S.rem[id]
        ? "rem "
        : S.done[id]
          ? "done "
          : S.fail[id]
            ? "fail "
            : id === cur
              ? "now "
              : "";
      const sz = id === cur ? 32 : 26;
      const m = L.marker([s.lat, s.lon], {
        icon: pinIcon(idx + 1, cls, sz, s.n, commKind(id)),
        zIndexOffset: id === cur ? 1200 : 0,
      })
        .bindPopup(popupHtml(id, idx))
        .addTo(layer);
      markers[id] = m;
    });
    startMk = L.marker([S.start.lat, S.start.lon], {
      icon: pinIcon("▶", "start", 30, 0),
      draggable: true,
      zIndexOffset: 900,
    }).addTo(layer);
    startMk.on("dragend", () => {
      const ll = startMk.getLatLng();
      S.start = { lat: ll.lat, lon: ll.lng };
      dropStartLegs();
      S.lastDone = null;
      work(async () => {
        await prepare();
        toast("Otimizando…");
        await sleep(60);
        S.order = doneList().concat(optimize(curOrigin(), pending()));
        toast("Início movido e rota recalculada");
      });
    });
    updateMe();
    if (fit) fitFocus();
    if (openId && !fit && markers[openId]) markers[openId].openPopup();
  }

  /* ---------- navegação ---------- */
  const wazeUrl = (s) =>
    `https://waze.com/ul?ll=${s.lat},${s.lon}&navigate=yes`;
  const mapsUrl = (s) =>
    `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=driving`;
  const navUrl = (s) => (cfg.nav === "maps" ? mapsUrl(s) : wazeUrl(s));
  const navName = () =>
    cfg.nav === "maps" ? "Google Maps" : cfg.nav === "app" ? "no app" : "Waze";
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
    let h = "";
    {
      const ck = commKind(id);
      if (ck)
        h += `<span class="badge com">${ck === "y" ? "Comércio" : "Possível comércio"}</span>`;
    }
    if (!isFin(id)) {
      const pv = prevInfo(id);
      if (pv)
        h += `<span class="badge win">Voltou: ${esc(dmy(pv.d))} ${pv.s === "fail" ? esc(pv.r || "não entregue") : "não marcada"}</span>`;
    }
    if (S.bagOf && S.bagOf[id] !== undefined)
      h += `<span class="badge bag">Saca ${esc(S.bagOf[id])}</span>`;
    const c = S.cons[id];
    if (!c) return h;
    if (c.urgent) h += '<span class="badge urg">URGENTE</span>';
    if (c.after != null || c.before != null)
      h += `<span class="badge win">${c.after != null ? "a partir de " + hhmm(c.after) : ""}${c.after != null && c.before != null ? " · " : ""}${c.before != null ? "até " + hhmm(c.before) : ""}</span>`;
    return h;
  }

  /* ---------- desenho da tela ---------- */
  function paceCalc() {
    const ids = S.ids
      .filter((i) => S.times[i])
      .sort((a, b) => S.times[a] - S.times[b]);
    const svc = Math.max(0, cfg.svc) * 60;
    let sumA = 0,
      sumM = 0,
      pairs = 0,
      pause = 0,
      over = 0;
    const legs = [];
    for (let k = 1; k < ids.length; k++) {
      const a = ids[k - 1],
        b = ids[k],
        A = (S.times[b] - S.times[a]) / 1000;
      if (A < 45) continue;
      const M = edge(a, b, "dur") + svc;
      if (A - M > 1500) {
        pause += A - M;
        continue;
      }
      sumA += A;
      sumM += M;
      pairs++;
      legs.push({ id: b, d: A - M, A, M });
    }
    const r =
      pairs >= 3 ? Math.max(0.6, Math.min(3, (sumA + 300) / (sumM + 300))) : 1;
    return {
      pairs,
      r,
      delay: sumA - sumM,
      pause,
      sumA,
      sumM,
      worst: legs
        .filter((l) => l.d > 120)
        .sort((x, y) => y.d - x.d)
        .slice(0, 3),
    };
  }
  function updEta() {
    if (!S || !S._st) return;
    const pen = pending(),
      st = S._st;
    if (!pen.length) {
      $("#tbEta").textContent = "—";
      return;
    }
    const pc = paceCalc(),
      svc = Math.max(0, cfg.svc) * 60 * pen.length;
    const sec =
      (st.sec + svc + (cfg.loop ? edge(pen[pen.length - 1], "S", "dur") : 0)) *
      pc.r;
    $("#tbEta").textContent = hhmm(nowSec() + sec);
    const lb = $("#tbEta").nextElementSibling,
      dm = Math.round(pc.delay / 60);
    if (lb)
      lb.textContent =
        pc.pairs >= 3
          ? Math.abs(dm) < 3
            ? "fim previsto · no ritmo"
            : `fim previsto · ${dm > 0 ? dm + " min atrás" : -dm + " min adiantado"}`
          : "fim previsto";
    S._pace = pc;
  }
  setInterval(() => {
    try {
      if (S && !document.hidden) updEta();
    } catch (e) {}
  }, 30000);
  document.addEventListener("visibilitychange", () => {
    try {
      if (S && !document.hidden) updEta();
    } catch (e) {}
  });
  function renderStats() {
    const pen = pending(),
      fin = doneList();
    const st = pathStats(curOrigin(), pen);
    const okPk = S.ids.reduce((a, i) => a + (S.done[i] ? S.stops[i].n : 0), 0);
    const failPk = S.ids.reduce(
      (a, i) => a + (S.fail[i] ? S.stops[i].n : 0),
      0,
    );
    const pk = S.ids.reduce((a, i) => a + (S.rem[i] ? 0 : S.stops[i].n), 0);
    const svc = Math.max(0, cfg.svc) * 60 * pen.length;
    $("#fileName").textContent = S.name || "";
    $("#tbDone").textContent = okPk;
    $("#tbDoneLbl").textContent = failPk
      ? `entregues · ${failPk} falha${failPk > 1 ? "s" : ""}`
      : "entregues";
    $("#tbLeft").textContent = pk - okPk - failPk;
    $("#prog").style.width = (100 * fin.length) / S.order.length + "%";
    $("#netflag").classList.toggle("hidden", S.roads || S.busy);
    const nFlags = Object.keys(S.flags || {}).filter((id) => !isFin(id)).length;
    $("#warnbox").innerHTML =
      (S.skipped
        ? `<div class="warn">${S.skipped} pacote(s) sem coordenada válida foram ignorados.</div>`
        : "") +
      (() => {
        const n = S.ids.filter((id) => !isFin(id) && prevInfo(id)).length,
          m = missingPrev().length;
        return (
          (n
            ? `<div class="warn">${n} parada(s) de dias anteriores que não foram entregues voltaram nesta planilha (selo "Voltou").</div>`
            : "") +
          (m
            ? `<div class="warn">${m} pacote(s) não entregues em dias anteriores NÃO estão nesta planilha. Veja em Resumo.</div>`
            : "")
        );
      })() +
      (nFlags
        ? `<div class="warn">${nFlags} parada(s) com endereço suspeito (marcadas com ⚠ abaixo).</div>`
        : "") +
      `<p class="hint" style="margin:0 0 8px">~${st.km.toFixed(1)} km · ${fmtDur(st.sec / 60)} de deslocamento restantes ${S.roads ? "(pelas ruas)" : "(estimativa em linha reta)"}.</p>`;
    S._st = st;
    updEta();
  }
  function failBox(id) {
    return `<div class="failbox"><input class="note posin" style="width:100%;margin-top:8px" maxlength="140" placeholder="Observação (opcional)">
    <div class="chips">${REASONS.map((r) => `<button data-act="fail" data-id="${esc(id)}" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}</div></div>`;
  }
  function noteBox(id) {
    return `<div class="notewrap"><textarea class="notebox" rows="2" maxlength="200" placeholder="Ex.: portão azul, interfone não funciona, entregar na portaria">${esc(notes[id] || "")}</textarea>
    <div class="acts"><button data-act="savenote" data-id="${esc(id)}">Salvar anotação</button></div></div>`;
  }
  function houseBox(id) {
    const s = S.stops[id];
    return s.obs.length
      ? `<div class="obs house">🏠 ${s.obs.map(esc).join(" | ")}</div>`
      : "";
  }
  function mates(id) {
    const nm = (x) => norm(S.stops[x].street.replace(/,\s*[^,]*$/, ""));
    const me = nm(id);
    if (!me) return "";
    const l = S.ids
      .filter((x) => x !== id && nm(x) === me && houseNumber(x))
      .sort((a, b) => +houseNumber(a) - +houseNumber(b));
    if (!l.length) return "";
    return `<div class="meta">Mesma rua: ${l
      .slice(0, 6)
      .map(
        (x) =>
          `<b>${esc(houseNumber(x))}</b> (parada ${S.order.indexOf(x) + 1}${isFin(x) ? ", já marcada" : ""})`,
      )
      .join(" · ")}</div>`;
  }
  function confBox(id) {
    const s = S.stops[id];
    return `<div class="confbox"><b>Você entregou os ${s.n} pacotes?</b><div class="meta">Desmarque os que ficaram sem entregar.</div>
    <div class="tnlist">${s.tns.map((t) => `<label><input type="checkbox" checked value="${esc(t)}"> <span>${esc(t.slice(0, -4))}<b>${esc(t.slice(-4))}</b></span></label>`).join("")}</div>
    <div class="acts"><button class="ok" data-act="confirm" data-id="${esc(id)}">Confirmar</button><button data-act="cancelconf" data-id="${esc(id)}">Cancelar</button></div></div>`;
  }
  function lastBar() {
    const id = S.lastDone;
    if (!id || !S.stops[id] || !isFin(id)) return "";
    return `<div class="lastbar">Última: ${S.done[id] ? "entregue" : "<b>não entregue</b>"} · ${esc(S.stops[id].street)} <button data-act="undo" data-id="${esc(id)}">Desfazer</button></div>`;
  }
  function renderNow() {
    const pen = pending(),
      el = $("#now");
    if (!pen.length) {
      el.innerHTML =
        '<div class="addr">Rota concluída</div><p class="meta">Todas as paradas foram marcadas. Veja o resumo em "Todas as paradas" → Resumo.</p><div class="acts"><button data-act="newfile">Escolher outra planilha</button></div>';
      $("#btnRe").classList.add("hidden");
      el.insertAdjacentHTML("beforeend", lastBar());
      return;
    }
    $("#btnRe").classList.remove("hidden");
    const id = pen[0],
      s = S.stops[id],
      num = S.order.indexOf(id) + 1;
    const next = pen.slice(1, 3);
    const fl = (S.flags && S.flags[id]) || [];
    const st = S._st || { km: 0, sec: 0 };
    el.innerHTML = `
    <div class="nowhead"><span><b>Parada ${num}</b> de ${S.order.length}</span><span class="meta">${pen.length} restam · ~${st.km.toFixed(1)} km · ${fmtDur(st.sec / 60)}</span></div>
    <div class="addr">${esc(s.street)}${badges(id)}</div>
    <div class="meta">${esc(s.bairro)}${s.zip ? " · " + esc(s.zip) : ""}${s.n > 1 ? ` · <b>${s.n} pacotes</b>` : " · 1 pacote"}</div>
    ${houseBox(id)}
    ${notes[id] ? `<div class="obs" style="font-weight:600">📝 ${esc(notes[id])}</div>` : ""}
    ${mates(id)}
    ${fl.length ? `<div class="flag">⚠ ${esc(fl[0])}</div>` : ""}
    <div class="bigrow">
      ${cfg.nav === "app" ? `<button class="primary" data-act="navapp" data-id="${esc(id)}">${NAV.on && NAV.id === id ? "Navegando…" : "Navegar no app"}</button>` : `<a class="btn primary" href="${navUrl(s)}" target="_blank" rel="noopener">Navegar (${navName()})</a>`}
      <button class="ok" data-act="done" data-id="${esc(id)}">Entregue</button>
    </div>
    <div class="acts">
      <button data-act="failmenu" data-id="${esc(id)}">Não entreguei</button>
      ${cfg.nav === "app" ? `<a class="btn" href="${wazeUrl(s)}" target="_blank" rel="noopener">Waze</a>` : `<button data-act="navapp" data-id="${esc(id)}">🧭 No app</button>`}
      ${pen.length > 1 ? `<button data-act="skip" data-id="${esc(id)}">Pular</button>` : ""}
      <button data-act="notesheet" data-id="${esc(id)}">Anotar</button>
      ${contactBtns(s)}
      ${cfg.nav === "maps" && pen.length > 1 ? `<a class="btn" href="${multiMapsUrl(pen)}" target="_blank" rel="noopener">Próximas ${Math.min(9, pen.length)} no Maps</a>` : ""}
    </div>
    ${S.confirmFor === id ? confBox(id) : ""}
    ${S.failFor === id ? failBox(id) : ""}
    ${S.noteFor === id ? noteBox(id) : ""}
    ${next.length ? `<div class="next"><b>Depois:</b>${next.map((n) => `<div>${S.order.indexOf(n) + 1}. ${esc(S.stops[n].street)} <span class="meta">· ${esc(S.stops[n].bairro)}</span></div>`).join("")}</div>` : ""}${lastBar()}`;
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
      ${houseBox(id)}
      ${notes[id] ? `<div class="obs" style="font-weight:600">📝 ${esc(notes[id])}</div>` : ""}
      ${f && S.failNote[id] ? `<div class="obs">Obs.: ${esc(S.failNote[id])}</div>` : ""}
      ${fin ? "" : fl.map((m) => `<div class="flag">⚠ ${esc(m)}</div>`).join("")}
      <div class="acts">
        <a class="btn" href="${navUrl(s)}" target="_blank" rel="noopener">${navName()}</a>
        ${
          fin
            ? d
              ? `<button data-act="undo" data-id="${esc(id)}">Desfazer (voltar p/ pendente)</button><button data-act="failmenu" data-id="${esc(id)}">Marcar não entregue</button>`
              : `<button class="ok" data-act="markok" data-id="${esc(id)}">Entreguei</button><button data-act="undo" data-id="${esc(id)}">Voltar p/ pendente</button>`
            : `<button class="ok" data-act="done" data-id="${esc(id)}">Entregue</button>
                <button data-act="failmenu" data-id="${esc(id)}">Não entreguei</button>
                <button data-act="up" data-id="${esc(id)}" ${pi === 0 ? "disabled" : ""} aria-label="Subir">↑</button><button data-act="down" data-id="${esc(id)}" ${pi === pen.length - 1 ? "disabled" : ""} aria-label="Descer">↓</button>`
        }
      </div>
      ${S.confirmFor === id && !fin ? confBox(id) : ""}
      ${S.failFor === id && (!fin || d) ? failBox(id) : ""}
      ${s.phone ? `<div class="acts">${contactBtns(s)}</div>` : ""}
      ${fin ? `<div class="acts"><button data-act="fixaddr" data-id="${esc(id)}">📍 Consertar endereço</button><button data-act="editstop" data-id="${esc(id)}">✏️ Editar</button></div>` : ""}
      <details><summary>Códigos (${s.tns.length})</summary><div class="tn">${s.tns.map(esc).join("<br>")}</div></details>
      ${
        fin
          ? ""
          : `<details${fi || S.cons[id] ? " open" : ""}><summary>Mais ações e ajustes</summary>
        <div class="acts"><button data-act="fixaddr" data-id="${esc(id)}">📍 Consertar endereço</button><button data-act="editstop" data-id="${esc(id)}">✏️ Editar</button><button data-act="rmstop" data-id="${esc(id)}">🗑 Remover</button></div>
        <div class="acts"><button data-act="fit" data-id="${esc(id)}">Melhor encaixe</button>
          <input type="number" class="posin" min="1" max="${S.order.length}" inputmode="numeric" placeholder="nº"><button data-act="goto" data-id="${esc(id)}">Mover para o nº</button></div>
        ${fi ? `<div class="obs">${esc(S.fitInfo.text)}${S.fitInfo.pos !== null ? ` <button data-act="apply" data-id="${esc(id)}">Aplicar</button>` : ""}</div>` : ""}
        ${conBlock(id)}
        ${noteBox(id)}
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
      bad = fin.filter((i) => S.fail[i]),
      rm = fin.filter((i) => S.rem[i]);
    if (ok.length) {
      html += `<div class="sep">Entregues (${ok.length})</div>`;
      ok.forEach((id) => (html += stopCard(id, S.order.indexOf(id), pen)));
    }
    if (bad.length) {
      html += `<div class="sep">Não entregues (${bad.length})</div>`;
      bad.forEach((id) => (html += stopCard(id, S.order.indexOf(id), pen)));
    }
    if (rm.length) {
      html +=
        `<div class="sep">Removidas da rota (${rm.length})</div>` +
        rm
          .map(
            (id) =>
              `<div class="stop done" data-id="${esc(id)}"><div class="num">${S.order.indexOf(id) + 1}</div><div class="body"><div class="addr">${esc(S.stops[id].street)}</div><div class="meta">${esc(S.stops[id].bairro)} · ${S.stops[id].n} pac.</div><div class="acts"><button data-act="restore" data-id="${esc(id)}">Restaurar na rota</button></div></div></div>`,
          )
          .join("");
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
    const badList = badIds
      .map((i) => ({
        id: i,
        num: S.order.indexOf(i) + 1,
        street: S.stops[i].street,
        bairro: S.stops[i].bairro,
        n: S.stops[i].n,
        tns: S.stops[i].tns,
        reason: S.fail[i],
        note: S.failNote[i] || "",
        where: S.where[i] || null,
        t: S.times[i] || 0,
        phone: S.stops[i].phone,
      }))
      .sort((a, b) => a.t - b.t);
    return {
      okPk: pk(okIds),
      okStops: okIds.length,
      badPk: pk(badIds),
      reasons,
      mins,
      first,
      last,
      hist,
      badList,
    };
  }
  function failText(d) {
    if (!d.badList.length) return "Nenhuma entrega falhou.";
    return d.badList
      .map(
        (f) =>
          `• ${f.street} (${f.bairro}) — ${f.reason}${f.t ? ", " + clock(f.t) : ""}${f.n > 1 ? " — " + f.n + " pacotes" : ""}${f.note ? "\n  Obs.: " + f.note : ""}${f.where ? "\n  Onde marquei: https://maps.google.com/?q=" + f.where.lat + "," + f.where.lon : ""}${f.tns.length ? "\n  Códigos: " + f.tns.join(", ") : ""}`,
      )
      .join("\n");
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
    if (d.badList.length) t += "\n\nNão entregues:\n" + failText(d);
    return t;
  }
  /* ---------- sacas (separação dos pacotes) ---------- */
  function houseNumber(id) {
    const m = /,\s*(\d+)/.exec(S.stops[id].street);
    return m ? m[1] : "";
  }
  function genBags() {
    const c = S.bagCfg,
      bagOf = {};
    if (c.mode === "digito") {
      S.order
        .filter((i) => !S.rem[i])
        .forEach((id) => {
          const n = houseNumber(id);
          bagOf[id] = n ? n[0] : "?";
        });
    } else {
      const total = S.ids.reduce(
          (a, i) => a + (S.rem[i] ? 0 : S.stops[i].n),
          0,
        ),
        nb = Math.max(1, Math.min(20, Math.round(c.n) || 1)),
        target = total / nb;
      let cum = 0;
      S.order
        .filter((i) => !S.rem[i])
        .forEach((id) => {
          const n = S.stops[id].n;
          bagOf[id] = Math.min(nb, Math.floor((cum + n / 2) / target) + 1);
          cum += n;
        });
    }
    S.bagOf = bagOf;
    save();
    render();
  }
  function bagGroups() {
    const g = {};
    S.order.forEach((id, idx) => {
      const b = S.bagOf[id];
      if (b === undefined) return;
      (g[b] = g[b] || { b, items: [], pk: 0 }).items.push({ id, idx });
      g[b].pk += S.stops[id].n;
    });
    return Object.values(g).sort((x, y) =>
      String(x.b).localeCompare(String(y.b), "pt", { numeric: true }),
    );
  }
  function bagLabel(b) {
    return S.bagCfg.mode === "digito"
      ? b === "?"
        ? "sem número"
        : "números começando com " + b
      : "";
  }
  function bagText() {
    const gs = bagGroups();
    let t = `Separação em sacas — ${new Date().toLocaleDateString("pt-BR")}\n`;
    gs.forEach((g) => {
      t += `\nSACA ${g.b}${bagLabel(g.b) ? " (" + bagLabel(g.b) + ")" : ""} — ${g.pk} pacotes, ${g.items.length} paradas\n`;
      g.items.forEach(({ id, idx }) => {
        const s = S.stops[id];
        t += `${idx + 1}. ${s.street} (${s.bairro}) — ${s.n} pacote${s.n > 1 ? "s" : ""}${s.tns.length ? " — " + s.tns.join(", ") : ""}\n`;
      });
    });
    return t;
  }
  function routeRows(sortByBag) {
    const rows = [];
    S.order.forEach((id, idx) => {
      const s = S.stops[id];
      (s.tns.length ? s.tns : [""]).forEach((tn) =>
        rows.push({
          Ordem: idx + 1,
          Saca: S.bagOf[id] !== undefined ? S.bagOf[id] : "",
          Código: tn,
          Endereço: s.street,
          Bairro: s.bairro,
          "Pacotes na parada": s.n,
          Detalhes: s.obs.join(" | "),
          Anotação: notes[id] || "",
          Latitude: +s.lat.toFixed(6),
          Longitude: +s.lon.toFixed(6),
        }),
      );
    });
    if (sortByBag)
      rows.sort(
        (a, b) =>
          String(a.Saca).localeCompare(String(b.Saca), "pt", {
            numeric: true,
          }) || a.Ordem - b.Ordem,
      );
    return rows;
  }
  function routeText() {
    let t = `Rota otimizada — ${new Date().toLocaleDateString("pt-BR")} (${S.order.length} paradas, ${S.ids.reduce((a, i) => a + S.stops[i].n, 0)} pacotes)\nFormato: nº da parada | endereço | bairro | pacotes | saca | códigos\n`;
    S.order.forEach((id, idx) => {
      const s = S.stops[id];
      t += `${idx + 1} | ${s.street} | ${s.bairro} | ${s.n} | ${S.bagOf[id] !== undefined ? "Saca " + S.bagOf[id] : "-"} | ${s.tns.join(", ")}\n`;
    });
    return t;
  }
  function dlSheet(rows, prefix, sheet) {
    if (typeof XLSX === "undefined") {
      toast("A biblioteca de planilha não carregou.");
      return;
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), sheet);
    const d = new Date(),
      name = `${prefix}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.xlsx`;
    try {
      XLSX.writeFile(wb, name);
      toast("Planilha baixada: " + name);
    } catch (e) {
      console.error(e);
      toast("Não consegui baixar neste navegador.");
    }
  }
  function copyText(t, ok) {
    try {
      navigator.clipboard.writeText(t).then(
        () => toast(ok),
        () => toast("Não consegui copiar neste navegador."),
      );
    } catch (e) {
      toast("Não consegui copiar neste navegador.");
    }
  }
  function renderBags() {
    const c = S.bagCfg,
      gs = bagGroups(),
      el = $("#bags");
    el.innerHTML = `<div class="card"><h2>Separar em sacas</h2>
    <label class="bagl">Como separar
      <select id="bagMode"><option value="rota"${c.mode === "rota" ? " selected" : ""}>Pela ordem da rota (recomendado)</option><option value="digito"${c.mode === "digito" ? " selected" : ""}>Pelo 1º dígito do número da casa</option></select></label>
    <label class="bagl" id="bagNWrap"${c.mode === "digito" ? ' style="display:none"' : ""}>Quantas sacas
      <input type="number" id="bagN" class="posin" min="1" max="20" value="${esc(c.n)}"></label>
    <p class="hint">${c.mode === "rota" ? "Divide a rota em trechos seguidos com quantidade parecida de pacotes: cada saca cobre uma parte do caminho, então você abre uma saca de cada vez. Uma parada com vários pacotes nunca é dividida." : "Separa como você faz hoje: casas cujo número começa com 1 numa saca, com 2 em outra, e assim por diante."}</p>
    <div class="row"><button class="primary" data-act="genbags">${gs.length ? "Refazer sacas" : "Gerar sacas"}</button>${gs.length ? '<button data-act="clearbags">Limpar sacas</button>' : ""}</div>
    ${gs.length ? '<p class="hint">As sacas ficam fixas mesmo que você reotimize a rota depois, porque os pacotes já estão fisicamente separados. Use "Refazer sacas" para recalcular.</p>' : ""}</div>
    ${
      gs.length
        ? `<div class="card"><div class="row"><button data-act="copybags">Copiar lista das sacas</button><button data-act="dlbags">Baixar planilha das sacas</button></div></div>` +
          gs
            .map((g) => {
              const bairros = [
                ...new Set(
                  g.items.map((i) => S.stops[i.id].bairro).filter(Boolean),
                ),
              ]
                .slice(0, 3)
                .join(", ");
              const nums = g.items.map((i) => i.idx + 1);
              return `<details class="card bagc"><summary><b>Saca ${esc(g.b)}</b> · ${g.pk} pacotes · ${g.items.length} paradas${S.bagCfg.mode === "rota" ? ` · paradas ${Math.min(...nums)}–${Math.max(...nums)}` : ""}<br><span class="meta">${esc(bagLabel(g.b) || bairros)}</span></summary>
        ${g.items.map(({ id, idx }) => `<div class="bagline"><b>${idx + 1}.</b> ${esc(S.stops[id].street)} <span class="meta">· ${esc(S.stops[id].bairro)}${S.stops[id].n > 1 ? " · " + S.stops[id].n + " pacotes" : ""}</span></div>`).join("")}</details>`;
            })
            .join("")
        : ""
    }
    <div class="card"><h2>Levar para outra IA ou planilha</h2><p class="hint">Exporta a rota na ordem otimizada, com a saca de cada pacote.</p>
      <div class="row"><button data-act="copyroute">Copiar rota em texto</button><button data-act="dlroute">Baixar rota (.xlsx)</button></div></div>`;
  }
  function downloadDay() {
    if (typeof XLSX === "undefined") {
      toast("A biblioteca de planilha não carregou.");
      return;
    }
    const rows = [];
    S.order.forEach((id, idx) => {
      const s = S.stops[id],
        st = S.done[id] ? "Entregue" : S.fail[id] ? "Não entregue" : "Pendente",
        w = S.where[id];
      const tns = s.tns.length ? s.tns : [""];
      tns.forEach((tn) =>
        rows.push({
          Ordem: idx + 1,
          Código: tn,
          Endereço: s.street,
          Bairro: s.bairro,
          Status: st,
          Motivo: S.fail[id] || "",
          Observação: S.failNote[id] || "",
          "Anotação do endereço": notes[id] || "",
          Hora: S.times[id] ? clock(S.times[id]) : "",
          "Latitude (GPS ao marcar)": w ? w.lat : "",
          "Longitude (GPS ao marcar)": w ? w.lon : "",
          "Latitude do endereço": +s.lat.toFixed(6),
          "Longitude do endereço": +s.lon.toFixed(6),
        }),
      );
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Rota");
    const d = new Date(),
      name = `rota-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.xlsx`;
    try {
      XLSX.writeFile(wb, name);
      toast("Planilha baixada: " + name);
    } catch (e) {
      console.error(e);
      toast("Não consegui baixar neste navegador.");
    }
  }
  function renderReport() {
    const d = dayStats(),
      el = $("#report");
    const rs = Object.entries(d.reasons),
      pc = paceCalc(),
      dm = Math.round(pc.delay / 60);
    el.className = "rep";
    const pace =
      pc.pairs >= 2
        ? `<div class="sec"><div class="lbl">RITMO</div>
      <div class="pace ${dm >= 3 ? "bad" : dm <= -3 ? "good" : ""}">${Math.abs(dm) < 3 ? "No previsto" : dm > 0 ? dm + " min atrás" : -dm + " min adiantado"}</div>
      <div class="meta">Previsto para o trecho feito: ${fmtDur(pc.sumM / 60)} · real: ${fmtDur(pc.sumA / 60)} (deslocamento + ${cfg.svc} min por parada)${pc.pause > 0 ? ` · pausas: ${fmtDur(pc.pause / 60)}` : ""}</div>
      ${pc.worst.length ? `<div class="lbl" style="margin-top:12px">ONDE MAIS DEMOROU</div>` + pc.worst.map((l) => `<div class="line"><span>${esc(S.stops[l.id].street)} <em>${S.stops[l.id].n} pac.</em></span><b>${fmtDur(l.A / 60)}</b></div>`).join("") : ""}</div>`
        : "";
    const fails = d.badList.length
      ? `<div class="sec"><div class="lbl">NÃO ENTREGUES (${d.badList.length})</div>` +
        d.badList
          .map(
            (f) =>
              `<div class="stop failed"><div class="num">${f.num}</div><div class="body"><div class="addr">${esc(f.street)}</div><div class="meta">${esc(f.bairro)} · <b>${esc(f.reason)}</b>${f.t ? " · " + clock(f.t) : ""}${f.n > 1 ? " · " + f.n + " pacotes" : ""}</div>${f.note ? `<div class="obs">Obs.: ${esc(f.note)}</div>` : ""}${f.tns.length ? `<div class="tn">${f.tns.map(esc).join("<br>")}</div>` : ""}<div class="acts"><button class="ok" data-act="markok" data-id="${esc(f.id)}">Entreguei</button><button data-act="retry" data-id="${esc(f.id)}">Voltar p/ pendente</button>${f.where ? `<a class="btn" href="https://maps.google.com/?q=${f.where.lat},${f.where.lon}" target="_blank" rel="noopener">Onde marquei</a>` : ""}</div></div></div>`,
          )
          .join("") +
        `</div>`
      : "";
    const m = missingPrev();
    const miss = m.length
      ? `<div class="sec"><div class="lbl">DE DIAS ANTERIORES, FORA DESTA PLANILHA (${m.length})</div>` +
        m
          .sort((a, b) => (a.d < b.d ? 1 : -1))
          .map(
            (e) =>
              `<div class="stop failed"><div class="body"><div class="addr">${esc(e.a)}</div><div class="meta">${esc(e.b || "")} · ${esc(dmy(e.d))} · <b>${e.s === "fail" ? esc(e.r || "não entregue") : "não marcada"}</b></div><div class="tn">${esc(e.tn)}</div></div></div>`,
          )
          .join("") +
        `<div class="acts"><button data-act="copymiss">Copiar essa lista</button></div></div>`
      : "";
    const hist = d.hist.length
      ? `<div class="sec"><div class="lbl">ÚLTIMOS DIAS</div>` +
        d.hist
          .slice(-7)
          .reverse()
          .map(
            (h) =>
              `<div class="line"><span>${esc(h.date)}</span><b><i class="g">${h.ok}</i> · <i class="r">${h.fail}</i> · ${h.min != null ? fmtDur(h.min) : "—"}</b></div>`,
          )
          .join("") +
        `</div>`
      : "";
    el.innerHTML = `<div class="kpis">
      <div><b>${d.okPk}</b><span>ENTREGUES</span></div><div><b class="${d.badPk ? "r" : ""}">${d.badPk}</b><span>NÃO ENTREG.</span></div>
      <div><b>${d.okStops}</b><span>PARADAS</span></div><div><b>${d.mins != null ? fmtDur(d.mins) : "—"}</b><span>TEMPO</span></div></div>
    ${rs.length ? `<div class="chips2">${rs.map(([r, n]) => `<span>${esc(r)} <b>${n}</b></span>`).join("")}</div>` : ""}
    ${d.mins != null && d.mins >= 10 ? `<p class="meta" style="margin:4px 2px 12px">${(d.okStops / (d.mins / 60)).toFixed(1)} paradas por hora</p>` : d.mins == null ? '<p class="meta" style="margin:4px 2px 12px">Marque as entregas para ver tempo e ritmo.</p>' : ""}
    ${pace}${fails}${miss}
    <div class="sec"><div class="lbl">AÇÕES</div><div class="grid2"><button data-act="copyrep">Copiar resumo</button>${d.badList.length ? '<button data-act="copyfail">Copiar não entregues</button>' : ""}<button data-act="dlday">Baixar planilha (.xlsx)</button><button data-act="endday">Encerrar dia</button></div></div>
    ${hist}`;
  }
  function renderSettings() {
    $("#cfgNav").value = cfg.nav;
    $("#cfgAuto").checked = !!cfg.auto;
    $("#cfgBig").checked = !!cfg.big;
    $("#cfgLoop").checked = !!cfg.loop;
    $("#cfgAwake").checked = !!cfg.awake;
    $("#cfgMap").value = cfg.map;
    $("#cfgSvc").value = cfg.svc;
    $("#cfgStart").value = cfg.startAt || "";
    document.body.classList.toggle("big", !!cfg.big);
    const n = Object.keys(prefs).length;
    $("#prefInfo").textContent = n
      ? `${n} ajuste(s) de ordem guardados, usados para sugerir rotas melhores com os mesmos endereços.`
      : "Nenhum ajuste guardado ainda. Quando você mover uma parada na mão, o app aprende.";
    $("#prefInfo").textContent += "  ·  Versão do app: " + APP_VERSION;
  }
  function render(fit) {
    renderStats();
    renderNow();
    renderMap(fit);
    renderList();
    renderBags();
    renderReport();
    renderSettings();
    if (S.roads) scheduleLegs();
  }

  /* ---------- ações ---------- */
  function select(id) {
    // toque numa parada da lista: fecha o painel e mostra a parada no mapa
    closePanel();
    const st = S.stops[id];
    map.invalidateSize();
    map.setView([st.lat, st.lon], 17);
    if (markers[id]) setTimeout(() => markers[id].openPopup(), 200);
  }
  function whereNow() {
    return S.me && Date.now() - S.me.t < 300000
      ? { lat: +S.me.lat.toFixed(6), lon: +S.me.lon.toFixed(6) }
      : null;
  }
  function markDone(id) {
    S.done[id] = true;
    delete S.fail[id];
    delete S.failNote[id];
    S.times[id] = Date.now();
    S.where[id] = whereNow();
    S.lastDone = id;
    S.failFor = null;
    S.confirmFor = null;
  }
  function markFail(id, reason, note) {
    S.fail[id] = reason;
    if (note) S.failNote[id] = note;
    else delete S.failNote[id];
    delete S.done[id];
    S.times[id] = Date.now();
    S.where[id] = whereNow();
    S.lastDone = id;
    S.failFor = null;
    S.confirmFor = null;
  }
  function undo(id) {
    S.celebrated = false;
    delete S.done[id];
    delete S.fail[id];
    delete S.failNote[id];
    delete S.where[id];
    delete S.times[id];
    if (S.lastDone === id) S.lastDone = null;
  }
  function afterMark() {
    save();
    render();
    fitFocus();
    const nx = pending()[0];
    if (!nx && S.ids.some((i) => S.done[i] || S.fail[i])) {
      if (NAV.on) navStop();
      if (!S.celebrated) {
        S.celebrated = true;
        save();
        showCongrats();
      }
      return;
    }
    if (NAV.on && nx && nx !== NAV.id) {
      navStart(nx);
      return;
    }
    if (cfg.auto && cfg.nav !== "app" && nx) {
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
    if (S.me && Date.now() - S.me.t < 180000) {
      S.start = { lat: S.me.lat, lon: S.me.lon };
      S.lastDone = null;
      dropStartLegs();
    }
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
      if (S.done[id]) {
        undo(id);
        afterMark();
      } else if (S.stops[id].n > 1) {
        S.confirmFor = S.confirmFor === id ? null : id;
        S.failFor = null;
        render();
      } else {
        const prev = S.lastDone;
        markDone(id);
        afterMark();
        toastAct("Entregue.", "Desfazer", () => {
          undo(id);
          S.lastDone = prev;
          save();
          render();
          fitFocus();
        });
      }
    } else if (a === "confirm") {
      const box = el.closest(".confbox"),
        miss = [...box.querySelectorAll("input:not(:checked)")].map(
          (i) => i.value,
        ),
        prev = S.lastDone;
      if (!miss.length) {
        markDone(id);
        afterMark();
        toastAct(
          "Entregue (" + S.stops[id].n + " pacotes).",
          "Desfazer",
          () => {
            undo(id);
            S.lastDone = prev;
            save();
            render();
            fitFocus();
          },
        );
      } else {
        markFail(id, "Entrega parcial", "Faltou entregar: " + miss.join(", "));
        afterMark();
        toastAct(
          "Parcial registrada: faltaram " + miss.length + ".",
          "Desfazer",
          () => {
            undo(id);
            S.lastDone = prev;
            save();
            render();
            fitFocus();
          },
        );
      }
    } else if (a === "cancelconf") {
      S.confirmFor = null;
      render();
    } else if (a === "markok") {
      const prev = S.lastDone,
        r = S.fail[id],
        n = S.failNote[id];
      markDone(id);
      S.confirmFor = null;
      afterMark();
      toastAct("Marcada como entregue.", "Desfazer", () => {
        undo(id);
        if (r) {
          S.fail[id] = r;
          if (n) S.failNote[id] = n;
        }
        S.lastDone = prev;
        save();
        render();
      });
    } else if (a === "rmstop") {
      if (isFin(id)) return;
      S.rem[id] = true;
      S.confirmFor = null;
      S.failFor = null;
      if (S.lastDone === id) S.lastDone = null;
      save();
      render();
      fitFocus();
      toastAct("Parada removida da rota.", "Desfazer", () => {
        delete S.rem[id];
        save();
        render();
        fitFocus();
      });
    } else if (a === "restore") {
      delete S.rem[id];
      save();
      render();
      fitFocus();
      toast("Parada de volta na rota.");
    } else if (a === "editstop") openEdit(id);
    else if (a === "edsave") saveEdit(id);
    else if (a === "dlgclose") closeDlg();
    else if (a === "fixaddr") moveStart(id);
    else if (a === "movegps") {
      if (S.me && MOVE.mk) {
        MOVE.ll = { lat: S.me.lat, lon: S.me.lon };
        MOVE.mk.setLatLng([S.me.lat, S.me.lon]);
        map.setView([S.me.lat, S.me.lon], 18);
        renderMove();
      } else toast("Sem GPS agora. Toque no mapa no lugar certo.");
    } else if (a === "moveok") moveApply();
    else if (a === "movecancel") moveEnd();
    else if (a === "homeresume") {
      hideHome();
    } else if (a === "homesummary" || a === "congsummary") {
      closeDlg();
      hideHome();
      openPanel("rep");
      renderReport();
    } else if (a === "conghome") {
      closeDlg();
      showHome();
    } else if (a === "histopen") openHistDay(+id);
    else if (a === "navapp") {
      navStart(id);
    } else if (a === "navstop") navStop();
    else if (a === "navvoice") {
      NAV.voice = !NAV.voice;
      if (!NAV.voice && window.speechSynthesis) speechSynthesis.cancel();
      else say("Voz ligada");
      renderNav();
    } else if (a === "navhead") {
      NAV.hu = !NAV.hu;
      NAV.bear = null;
      if (!NAV.hu && map)
        try {
          map.setBearing(0, { animate: false });
        } catch (e) {}
      updateMe();
      renderNav();
      if (S.me && NAV.follow) navCamera(null);
    } else if (a === "navfollow") {
      NAV.follow = true;
      if (S.me && map) map.setView([S.me.lat, S.me.lon], 17);
      renderNav();
    } else if (a === "undo") {
      undo(id);
      S.confirmFor = null;
      save();
      render();
      fitFocus();
      toast("Voltou para pendente.");
    } else if (a === "retry") {
      undo(id);
      save();
      render();
      toast("Voltou para pendente.");
    } else if (a === "failmenu") {
      S.failFor = S.failFor === id ? null : id;
      render();
    } else if (a === "fail") {
      const box = el.closest(".failbox"),
        note = box ? box.querySelector(".note").value.trim() : "";
      const prev = S.lastDone;
      markFail(id, el.dataset.reason, note);
      afterMark();
      toastAct("Falha registrada.", "Desfazer", () => {
        undo(id);
        S.lastDone = prev;
        save();
        render();
        fitFocus();
      });
    } else if (a === "skip") {
      const rest = pending().filter((x) => x !== id);
      S.order = doneList().concat(rest, [id]);
      S.fitInfo = null;
      save();
      render();
      fitFocus();
      toast("Pulei para o fim da fila.");
    } else if (a === "notesheet") {
      S.noteFor = S.noteFor === id ? null : id;
      render();
    } else if (a === "savenote") {
      const box = el.closest(".notewrap"),
        v = box.querySelector("textarea").value.trim();
      if (v) notes[id] = v;
      else delete notes[id];
      store.set("rota:notes", notes);
      S.noteFor = null;
      render();
      toast(v ? "Anotação salva para este endereço." : "Anotação apagada.");
    } else if (a === "dlday") downloadDay();
    else if (a === "newfile") newFile();
    else if (a === "genbags") {
      const m = $("#bagMode"),
        n = $("#bagN");
      S.bagCfg = {
        mode: m ? m.value : S.bagCfg.mode,
        n: n && parseInt(n.value, 10) > 0 ? parseInt(n.value, 10) : S.bagCfg.n,
      };
      genBags();
      toast("Sacas geradas.");
    } else if (a === "clearbags") {
      S.bagOf = {};
      save();
      render();
      toast("Sacas removidas.");
    } else if (a === "copybags")
      copyText(bagText(), "Lista das sacas copiada.");
    else if (a === "dlbags") dlSheet(routeRows(true), "sacas", "Sacas");
    else if (a === "copyroute")
      copyText(routeText(), "Rota copiada. Cole na outra IA.");
    else if (a === "dlroute")
      dlSheet(routeRows(false), "rota-ordenada", "Rota");
    else if (a === "up") move(id, -1);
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
    } else if (a === "copyfail") {
      const t =
        "Não entregues — " +
        new Date().toLocaleDateString("pt-BR") +
        "\n" +
        failText(dayStats());
      try {
        navigator.clipboard.writeText(t).then(
          () => toast("Lista copiada."),
          () => toast("Não consegui copiar neste navegador."),
        );
      } catch (e) {
        toast("Não consegui copiar neste navegador.");
      }
    } else if (a === "copymiss") {
      const t =
        "Pendentes de dias anteriores:\n" +
        missingPrev()
          .map(
            (e) =>
              `• ${e.a} (${e.b || ""}) — ${dmy(e.d)} ${e.s === "fail" ? e.r || "não entregue" : "não marcada"}\n  ${e.tn}`,
          )
          .join("\n");
      copyText(t, "Lista copiada.");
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
      S.rem = {};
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
  function newFile() {
    if (S && S.busy) {
      toast("Aguarde o cálculo terminar.");
      return;
    }
    S = null;
    selId = null;
    store.del("rota:last");
    closePanel();
    document.body.classList.remove("app-mode");
    $("#app").classList.add("hidden");
    $("#intro").classList.remove("hidden");
    $("#file").value = "";
  }
  $("#btnNew").addEventListener("click", () => {
    closePanel();
    showHome();
  });
  $("#btnNew2").addEventListener("click", () => {
    closePanel();
    showHome();
  });
  $("#btnHome").addEventListener("click", () => showHome());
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
  $("#btnGps").addEventListener("click", async () => {
    if (!navigator.geolocation) {
      toast("Este aparelho não tem GPS no navegador.");
      return;
    }
    toast("Buscando sua localização…");
    const me = await getPosOnce(15000);
    if (!me) {
      toast(
        "Não consegui pegar a localização. Confira a permissão do navegador.",
      );
      return;
    }
    S.me = { lat: me.lat, lon: me.lon, t: Date.now() };
    updateMe();
    S.lastDone = null;
    setStart(me, "Início = sua localização. Rota recalculada.");
  });
  $("#btnFit").addEventListener("click", () => fitAll());
  $("#btnFocus").addEventListener("click", () => fitFocus());
  $("#btnList").addEventListener("click", () => openPanel("list"));
  $("#btnMenu").addEventListener("click", () => openPanel("list"));
  $("#btnClose").addEventListener("click", closePanel);
  document
    .querySelectorAll(".ptabs [data-tab]")
    .forEach((b) =>
      b.addEventListener("click", () => openPanel(b.dataset.tab)),
    );
  function openPanel(tab) {
    $("#panel").classList.remove("hidden");
    ["list", "bag", "rep", "set"].forEach((t) => {
      $("#tab-" + t).classList.toggle("hidden", t !== tab);
    });
    document
      .querySelectorAll(".ptabs [data-tab]")
      .forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    $("#panel").scrollTop = 0;
  }
  function closePanel() {
    $("#panel").classList.add("hidden");
  }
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
          select(st.dataset.id);
      }
    });
  }
  [
    "#now",
    "#list",
    "#report",
    "#bags",
    "#navbar",
    "#movebar",
    "#dlg",
    "#home",
  ].forEach((s) => delegate($(s)));
  $("#bags").addEventListener("change", (e) => {
    if (!S) return;
    if (e.target.id === "bagMode") {
      S.bagCfg.mode = e.target.value;
      $("#bagNWrap").style.display = e.target.value === "digito" ? "none" : "";
    }
    if (e.target.id === "bagN") {
      const v = parseInt(e.target.value, 10);
      if (v > 0) S.bagCfg.n = Math.min(20, v);
    }
  });
  $("#btnDlRoute").addEventListener("click", () => {
    if (S) dlSheet(routeRows(false), "rota-ordenada", "Rota");
  });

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
  $("#cfgAwake").addEventListener("change", (e) => {
    cfg.awake = e.target.checked;
    saveCfg();
    if (cfg.awake) wake();
    else if (wl) {
      try {
        wl.release();
      } catch (x) {}
      wl = null;
    }
  });
  $("#cfgMap").addEventListener("change", (e) => {
    cfg.map = e.target.value;
    saveCfg();
    applyMapTheme();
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
    const had = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (had && !reloaded) {
        reloaded = true;
        location.reload();
      }
    });
    window.addEventListener("load", () =>
      navigator.serviceWorker
        .register("sw.js")
        .then((r) => {
          r.update();
          setInterval(() => r.update(), 600000);
        })
        .catch(() => {}),
    );
  }

  /* ---------- navegação dentro do app ---------- */
  const NAV = {
    on: false,
    id: null,
    steps: [],
    geom: [],
    si: 0,
    off: 0,
    voice: true,
    follow: true,
    hu: true,
    bear: null,
    arrived: false,
    t: 0,
    spoken: {},
  };
  let navLine = null;
  function say(t) {
    if (!NAV.voice || !window.speechSynthesis) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(t);
      u.lang = "pt-BR";
      u.rate = 1.05;
      speechSynthesis.speak(u);
    } catch (e) {}
  }
  function onName(nm) {
    return nm
      ? (/^(rua|avenida|av|travessa|estrada|alameda|via|rodovia|praça|viela|linha)\b/i.test(
          nm,
        )
          ? " na "
          : " em ") + nm
      : "";
  }
  function stepInfo(st) {
    const m = st.maneuver || {},
      t = m.type,
      mod = m.modifier || "",
      nm = st.name || "",
      on = onName(nm);
    const SIDE = {
      left: "à esquerda",
      right: "à direita",
      "slight left": "levemente à esquerda",
      "slight right": "levemente à direita",
      "sharp left": "fechado à esquerda",
      "sharp right": "fechado à direita",
    };
    const ICON = {
      left: "←",
      right: "→",
      "slight left": "↖",
      "slight right": "↗",
      "sharp left": "↙",
      "sharp right": "↘",
      straight: "↑",
      uturn: "↩",
    };
    const ic = ICON[mod] || "↑";
    if (t === "arrive")
      return {
        ic: "⚑",
        tx: "Você chegou ao destino" + (SIDE[mod] ? ` (${SIDE[mod]})` : ""),
        vz: "Você chegou ao destino",
      };
    if (t === "depart") return { ic: "↑", tx: "Siga" + on, vz: "Siga" + on };
    if (mod === "uturn")
      return { ic: "↩", tx: "Faça o retorno" + on, vz: "Faça o retorno" };
    if (t === "roundabout" || t === "rotary" || t === "roundabout turn") {
      const x = m.exit
        ? `Na rotatória, pegue a ${m.exit}ª saída`
        : "Entre na rotatória";
      return { ic: "⟳", tx: x + on, vz: x };
    }
    if (t === "exit roundabout" || t === "exit rotary")
      return { ic: "⟳", tx: "Saia da rotatória" + on, vz: "Saia da rotatória" };
    if (t === "fork") {
      const x = "Mantenha-se " + (SIDE[mod] || "em frente");
      return { ic, tx: x + on, vz: x };
    }
    if (t === "merge") {
      const x = "Entre " + (SIDE[mod] || "na via");
      return { ic, tx: x + on, vz: x };
    }
    if ((t === "new name" || t === "continue") && (!mod || mod === "straight"))
      return { ic: "↑", tx: "Continue" + on, vz: "Continue" + on };
    if (!mod || mod === "straight")
      return { ic: "↑", tx: "Siga em frente" + on, vz: "Siga em frente" + on };
    const x = "Vire " + SIDE[mod];
    return { ic, tx: x + on, vz: x + on };
  }
  const fmtM = (m) =>
    m >= 1000
      ? (m / 1000).toFixed(1).replace(".", ",") + " km"
      : (m >= 100 ? Math.round(m / 10) * 10 : Math.round(m / 5) * 5) + " m";
  const hm = (a, b) => hav(a, b) * 1000;
  const mloc = (st) => ({
    lat: st.maneuver.location[1],
    lon: st.maneuver.location[0],
  });
  async function navRoute() {
    const a = S.me,
      b = S.stops[NAV.id];
    const r = await fetch(
      `${OSRM}/route/v1/driving/${a.lon.toFixed(6)},${a.lat.toFixed(6)};${b.lon.toFixed(6)},${b.lat.toFixed(6)}?overview=full&steps=true&geometries=geojson&continue_straight=false`,
    );
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    if (j.code !== "Ok" || !j.routes[0]) throw new Error(j.code);
    const rt = j.routes[0];
    NAV.steps = rt.legs[0].steps;
    NAV.geom = rt.geometry.coordinates.map((c) => ({ lat: c[1], lon: c[0] }));
    NAV.dist = rt.distance;
    NAV.dur = rt.duration;
    NAV.si = 0;
    NAV.off = 0;
    NAV.spoken = {};
    NAV.t = Date.now();
    NAV.arrived = false;
    if (map) {
      if (navLine) map.removeLayer(navLine);
      navLine = L.polyline(
        NAV.geom.map((g) => [g.lat, g.lon]),
        { color: "#1a73e8", weight: 7, opacity: 0.85 },
      ).addTo(map);
    }
  }
  async function navStart(id) {
    if (!S.me || Date.now() - S.me.t > 120000) {
      toast("Buscando GPS…");
      const me = await getPosOnce(9000);
      if (!me) {
        toast("Sem GPS. Ligue a localização do aparelho.");
        return;
      }
      S.me = { lat: me.lat, lon: me.lon, t: Date.now() };
      updateMe();
    }
    NAV.on = true;
    NAV.id = id;
    NAV.follow = true;
    wake();
    try {
      await navRoute();
    } catch (e) {
      NAV.on = false;
      renderNav();
      toast(
        "Não consegui traçar a rota agora (sem internet ou servidor ocupado). Use o " +
          (cfg.nav === "maps" ? "Google Maps" : "Waze") +
          ".",
      );
      return;
    }
    const f = stepInfo(NAV.steps[0]);
    say("Navegação iniciada. " + f.vz);
    renderNav();
    navTick();
  }
  function navStop() {
    NAV.on = false;
    NAV.bear = null;
    try {
      if (map) map.setBearing(0, { animate: false });
    } catch (e) {}
    if (meMk) (meMk.setIcon(DOT_ICON()), (meMk._nav = false));
    if (window.speechSynthesis)
      try {
        speechSynthesis.cancel();
      } catch (e) {}
    if (map && navLine) {
      map.removeLayer(navLine);
      navLine = null;
    }
    renderNav();
    render();
  }
  function offRoute() {
    const me = S.me,
      k = Math.cos((me.lat * Math.PI) / 180) * 111320,
      g = NAV.geom;
    let best = 1e9;
    for (let i = 0; i < g.length - 1; i++) {
      const ax = (g[i].lon - me.lon) * k,
        ay = (g[i].lat - me.lat) * 110540,
        bx = (g[i + 1].lon - me.lon) * k,
        by = (g[i + 1].lat - me.lat) * 110540;
      const dx = bx - ax,
        dy = by - ay,
        l2 = dx * dx + dy * dy,
        t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
    return best;
  }
  let navBusy = false;
  const angDiff = (a, b) => ((b - a + 540) % 360) - 180;
  function navCamera(dn) {
    const me = S.me;
    if (!map || !me) return;
    let z = 17.5;
    if (dn != null && dn < 130) z = 18.5;
    else if (me.sp != null && me.sp > 13) z = 16.5;
    let c = [me.lat, me.lon];
    if (NAV.hu && me.hd != null) {
      NAV.bear =
        NAV.bear == null
          ? me.hd
          : (NAV.bear + angDiff(NAV.bear, me.hd) * 0.5 + 360) % 360;
      try {
        map.setBearing((360 - NAV.bear) % 360, {
          animate: true,
          duration: 0.8,
        });
      } catch (e) {} // o plugin gira no sentido horário: para a frente ficar em cima, usa-se o inverso do rumo
      const mpp =
          (156543.03 * Math.cos((me.lat * Math.PI) / 180)) / Math.pow(2, z),
        d = map.getSize().y * 0.22 * mpp,
        r = Math.PI / 180,
        h = NAV.bear * r;
      c = [
        me.lat + (d * Math.cos(h)) / 111320,
        me.lon + (d * Math.sin(h)) / (111320 * Math.cos(me.lat * r)),
      ];
    } else if (!NAV.hu) {
      try {
        if (map.getBearing() !== 0) map.setBearing(0, { animate: false });
      } catch (e) {}
    }
    map.setView(c, z, { animate: true, duration: 0.9, easeLinearity: 1 });
  }
  async function navTick() {
    if (!NAV.on || !S || !S.me || !NAV.steps.length) return;
    if (isFin(NAV.id)) {
      const nx = pending()[0];
      if (nx && nx !== NAV.id) {
        NAV.id = nx;
        navBusy = true;
        try {
          await navRoute();
          say("Próxima parada");
        } catch (e) {}
        navBusy = false;
        renderNav();
      } else {
        navStop();
      }
      return;
    }
    const me = S.me,
      dest = S.stops[NAV.id],
      dd = hm(me, dest);
    if (!NAV.arrived && dd < 35) {
      NAV.arrived = true;
      say("Você chegou ao destino");
      renderNav();
      return;
    }
    if (NAV.arrived) {
      renderNav();
      return;
    }
    const st = NAV.steps;
    while (NAV.si + 1 < st.length - 1 && hm(me, mloc(st[NAV.si + 1])) < 28)
      NAV.si++;
    const nxt = st[Math.min(NAV.si + 1, st.length - 1)],
      dn = hm(me, mloc(nxt)),
      f = stepInfo(nxt),
      key = NAV.si + 1;
    if (dn <= 60 && !NAV.spoken[key + "n"]) {
      NAV.spoken[key + "n"] = 1;
      NAV.spoken[key + "f"] = 1;
      say(f.vz.replace(/^/, "Agora, ").replace("Agora, Você", "Você"));
    } else if (dn <= 230 && !NAV.spoken[key + "f"]) {
      NAV.spoken[key + "f"] = 1;
      say(
        "Em " + fmtM(dn) + ", " + f.vz.charAt(0).toLowerCase() + f.vz.slice(1),
      );
    }
    if (!navBusy && Date.now() - NAV.t > 12000) {
      if (offRoute() > 60) {
        NAV.off++;
      } else NAV.off = 0;
      if (NAV.off >= 3) {
        navBusy = true;
        NAV.off = 0;
        say("Recalculando");
        try {
          await navRoute();
        } catch (e) {}
        navBusy = false;
      }
    }
    if (NAV.follow && map) navCamera(dn);
    renderNav();
  }
  function renderNav() {
    const el = $("#navbar");
    if (!el) return;
    $("#mapwrap").classList.toggle("navon", !!NAV.on);
    if (!NAV.on) {
      el.classList.add("hidden");
      el.innerHTML = "";
      return;
    }
    el.classList.remove("hidden");
    const st = NAV.steps,
      me = S.me;
    if (!st.length || !me) {
      el.innerHTML = "<b>Traçando rota…</b>";
      return;
    }
    const dest = S.stops[NAV.id];
    if (NAV.arrived) {
      el.innerHTML = `<div class="navmain"><div class="navic">⚑</div><div><div class="navtx">Você chegou</div><div class="meta">${esc(dest.street)}</div></div></div>
      <div class="navrow"><button data-act="navstop">Encerrar</button></div>`;
      return;
    }
    const nxt = st[Math.min(NAV.si + 1, st.length - 1)],
      f = stepInfo(nxt),
      dn = hm(me, mloc(nxt));
    let rem = dn;
    for (let i = NAV.si + 1; i < st.length; i++) rem += st[i].distance || 0;
    rem = Math.max(rem - (nxt.distance || 0), dn);
    const left = Math.min(rem, NAV.dist) / (NAV.dist || 1),
      sec = NAV.dur * left;
    el.innerHTML = `<div class="navmain"><div class="navic">${f.ic}</div><div><div class="navd">${fmtM(dn)}</div><div class="navtx">${esc(f.tx)}</div></div></div>
    <div class="navrow"><span class="meta">Falta ${fmtM(rem)} · ${fmtDur(sec / 60)} · chega ${hhmm(nowSec() + sec)}</span>
    <button data-act="navvoice">${NAV.voice ? "🔊" : "🔇"}</button><button data-act="navhead">${NAV.hu ? "🧭 Frente" : "🧭 Norte"}</button>${NAV.follow ? "" : '<button data-act="navfollow">Seguir</button>'}<button data-act="navstop">Encerrar</button></div>`;
  }

  /* ---------- editar / consertar endereço ---------- */
  const MOVE = { id: null, mk: null, ll: null };
  function saveFix(id, patch) {
    const FX = store.get("rota:fix") || {};
    FX[id] = Object.assign(FX[id] || {}, patch);
    store.set("rota:fix", FX);
    store.set("rota:last", {
      name: S.name,
      sig: S.sig,
      stops: S.stops,
      skipped: S.skipped,
      total: S.total,
    });
  }
  function openDlg(html) {
    $("#dlgbox").innerHTML = html;
    $("#dlg").classList.remove("hidden");
  }
  function closeDlg() {
    $("#dlg").classList.add("hidden");
    $("#dlgbox").innerHTML = "";
  }
  function openEdit(id) {
    const s = S.stops[id];
    openDlg(`<h2>Editar parada ${S.order.indexOf(id) + 1}</h2>
    <label class="fld">Rua e número<input id="edStreet" value="${esc(s.street)}"></label>
    <label class="fld">Bairro<input id="edBairro" value="${esc(s.bairro || "")}"></label>
    <label class="fld">Referência / complemento (ex.: casa roxa, portão azul)<textarea id="edObs" rows="3">${esc(s.obs.join(" | "))}</textarea></label>
    <label class="fld">Tipo de local
      <select id="edCom"><option value="">Automático${commAuto(id) ? " (parece comércio)" : " (parece residência)"}</option><option value="y"${s.com === "y" ? " selected" : ""}>Ponto comercial</option><option value="n"${s.com === "n" ? " selected" : ""}>Residência</option></select></label>
    <p class="hint">Vale também para os próximos dias, para este mesmo endereço.</p>
    <div class="acts"><button class="ok" data-act="edsave" data-id="${esc(id)}">Salvar</button><button data-act="dlgclose">Cancelar</button></div>`);
  }
  function saveEdit(id) {
    const s = S.stops[id],
      st = $("#edStreet").value.trim(),
      bb = $("#edBairro").value.trim(),
      ob = $("#edObs")
        .value.split("|")
        .map((x) => x.trim())
        .filter(Boolean);
    if (!st) {
      toast("A rua não pode ficar vazia.");
      return;
    }
    const cm = $("#edCom").value;
    s.street = st;
    s.bairro = bb;
    s.obs = ob;
    s.com = cm || undefined;
    saveFix(id, { street: st, bairro: bb, obs: ob, com: cm || null });
    closeDlg();
    save();
    render();
    toast("Parada atualizada.");
  }
  function moveStart(id) {
    if (!map) return;
    map.closePopup();
    closePanel();
    moveEnd(true);
    const s = S.stops[id];
    MOVE.id = id;
    MOVE.ll = null;
    MOVE.mk = L.marker([s.lat, s.lon], {
      draggable: true,
      icon: pinIcon("✎", "now", 36, 0),
      zIndexOffset: 3000,
    }).addTo(map);
    MOVE.mk.on("dragend", () => {
      const p = MOVE.mk.getLatLng();
      MOVE.ll = { lat: p.lat, lon: p.lng };
      renderMove();
    });
    map.setView([s.lat, s.lon], Math.max(map.getZoom(), 17));
    renderMove();
  }
  function moveEnd(silent) {
    if (MOVE.mk && map) map.removeLayer(MOVE.mk);
    MOVE.id = null;
    MOVE.mk = null;
    MOVE.ll = null;
    const el = $("#movebar");
    if (el) {
      el.classList.add("hidden");
      el.innerHTML = "";
    }
    if (!silent && S) render();
  }
  function renderMove() {
    const el = $("#movebar");
    if (!el || !MOVE.id) return;
    const s = S.stops[MOVE.id];
    el.classList.remove("hidden");
    el.innerHTML = `<b>Consertar parada ${S.order.indexOf(MOVE.id) + 1}</b><div class="meta">${esc(s.street)}</div>
    <div class="meta">Arraste o pino ou toque no mapa onde a casa realmente fica.</div>
    <div class="navrow"><button data-act="movegps">📍 Estou aqui</button><button class="ok" data-act="moveok" ${MOVE.ll ? "" : "disabled"}>Confirmar</button><button data-act="movecancel">Cancelar</button></div>`;
  }
  function moveApply() {
    const id = MOVE.id,
      ll = MOVE.ll;
    if (!id || !ll) return;
    const s = S.stops[id];
    s.lat = ll.lat;
    s.lon = ll.lon;
    saveFix(id, { lat: +ll.lat.toFixed(6), lon: +ll.lon.toFixed(6) });
    moveEnd(true);
    S.M = null;
    S.SV = null;
    S.snap = null;
    S.legs = {};
    store.del("rotaM:" + S.sig);
    loadOpen("Recalculando a rota", [
      "Posição corrigida",
      "Calculando as ruas",
      "Escolhendo a melhor ordem",
    ]);
    loadStep(1, "", 10);
    work(async () => {
      await prepare();
      loadStep(2, "", 90);
      await sleep(60);
      S.order = doneList().concat(optimize(curOrigin(), pending()));
      toast("Endereço corrigido. Vale também para os próximos dias.");
    }, true);
  }

  /* ---------- tela inicial, histórico e parabéns ---------- */
  const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  function parseDay(r) {
    const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(r.k || "");
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    const n = /(\d+)\/(\d+)\/(\d+)/.exec(r.date || "");
    return n ? new Date(+n[3], +n[2] - 1, +n[1]) : null;
  }
  function dayLabel(r) {
    const d = parseDay(r);
    return d
      ? WD[d.getDay()].toUpperCase() +
          ", " +
          String(d.getDate()).padStart(2, "0") +
          "/" +
          String(d.getMonth() + 1).padStart(2, "0")
      : r.date || "";
  }
  function hideHome() {
    document.body.classList.add("app-mode");
    $("#app").classList.remove("hidden");
    if (map) {
      setTimeout(() => {
        map.invalidateSize();
        render(true);
      }, 50);
    }
  }
  function showHome() {
    closeDlg();
    closePanel();
    document.body.classList.remove("app-mode");
    $("#app").classList.add("hidden");
    renderHome();
    window.scrollTo(0, 0);
  }
  function renderHome() {
    const el = $("#homeNow");
    let h = "";
    if (S && S.order && S.order.length) {
      const total = S.order.filter((i) => !S.rem[i]).length,
        pend = pending().length,
        fin = total - pend,
        pct = total ? Math.round((fin * 100) / total) : 0;
      if (pend > 0) {
        h = `<div class="card hero"><div class="lbl">ROTA EM ANDAMENTO</div><div class="big">${fin} <small>de ${total} paradas</small></div>
        <div class="bar"><i style="width:${pct}%"></i></div><div class="meta">${esc(S.name || "")}</div>
        <div class="row" style="margin-top:12px"><button class="primary wide" data-act="homeresume">▶ Continuar rota</button></div></div>`;
      } else {
        const d = dayStats();
        h = `<div class="card hero done"><div class="lbl">ROTA CONCLUÍDA ✓</div><div class="big">${d.okPk} <small>pacotes entregues${d.badPk ? ` · ${d.badPk} não entregues` : ""}</small></div>
        <div class="meta">${esc(S.name || "")}</div>
        <div class="row" style="margin-top:12px"><button class="primary" data-act="homesummary">Ver resumo do dia</button><button data-act="homeresume">Abrir a rota</button></div></div>`;
      }
    }
    el.innerHTML = h;
    // pendências de dias anteriores
    const L = store.get("rota:ledger") || {},
      t = todayKey(),
      pend = Object.entries(L).filter(
        ([tn, e]) => e.d < t && e.s !== "ok" && e.s !== "rem",
      );
    $("#homePend").innerHTML = pend.length
      ? `<details class="card pendcard"><summary><b>${pend.length}</b> pacote(s) de dias anteriores sem entrega registrada</summary>` +
        pend
          .sort((a, b) => (a[1].d < b[1].d ? 1 : -1))
          .slice(0, 40)
          .map(
            ([tn, e]) =>
              `<div class="stop"><div class="body"><div class="addr">${esc(e.a || "")}</div><div class="meta">${esc(e.b || "")} · ${esc(dmy(e.d))} · <b>${e.s === "fail" ? esc(e.r || "não entregue") : "não marcado"}</b></div><div class="tn">${esc(tn)}</div></div></div>`,
          )
          .join("") +
        `</details>`
      : "";
    // histórico
    const hist = (store.get("rota:hist") || []).slice().reverse();
    $("#homeHist").innerHTML = hist.length
      ? hist
          .map((r, i) => {
            const tot = (r.ok || 0) + (r.fail || 0) + (r.pend || 0),
              pct = tot ? Math.round(((r.ok || 0) * 100) / tot) : 0;
            return `<button class="hday" data-act="histopen" data-id="${i}"><div class="hd"><b>${esc(dayLabel(r))}</b><span class="meta">${r.min != null ? fmtDur(r.min) : ""}</span></div>
      <div class="hn"><span class="g">${r.ok || 0}</span> entregues${r.fail ? ` · <span class="r">${r.fail}</span> não entregues` : ""}${r.pend ? ` · <span class="y">${r.pend}</span> sem marcar` : ""}</div>
      <div class="bar"><i style="width:${pct}%"></i></div></button>`;
          })
          .join("")
      : '<p class="hint">Ainda não há dias salvos. Eles aparecem aqui conforme você marca as entregas.</p>';
  }
  function openHistDay(i) {
    const hist = (store.get("rota:hist") || []).slice().reverse(),
      r = hist[i];
    if (!r) return;
    const tot = (r.ok || 0) + (r.fail || 0) + (r.pend || 0);
    const st = [
      ["Entregues", r.ok || 0],
      ["Não entregues", r.fail || 0],
      ["Sem marcar", r.pend || 0],
      ["Paradas", r.stops || "—"],
    ];
    openDlg(`<h2>${esc(dayLabel(r))}</h2><div class="meta">${esc(r.name || "")}</div>
    <div class="kpis">${st.map((x) => `<div><b>${x[1]}</b><span>${x[0]}</span></div>`).join("")}</div>
    ${r.min != null ? `<p>Tempo de rota: <b>${fmtDur(r.min)}</b>${r.t0 ? ` (das ${clock(r.t0)} às ${clock(r.t1)})` : ""}</p>` : ""}
    ${r.delay != null ? `<p>Ritmo: <b>${Math.abs(r.delay) < 3 ? "dentro do previsto" : r.delay > 0 ? r.delay + " min atrás do previsto" : -r.delay + " min adiantado"}</b></p>` : ""}
    ${r.fails && r.fails.length ? `<h2 style="margin-top:10px">Não entregues</h2>` + r.fails.map((f) => `<div class="stop"><div class="body"><div class="addr">${esc(f.a)}</div><div class="meta">${esc(f.b || "")} · <b>${esc(f.r || "")}</b>${f.n > 1 ? " · " + f.n + " pacotes" : ""}</div>${f.o ? `<div class="obs">${esc(f.o)}</div>` : ""}</div></div>`).join("") : tot ? '<p class="meta">Nenhuma entrega falhou.</p>' : ""}
    <div class="acts" style="margin-top:12px"><button data-act="dlgclose">Fechar</button></div>`);
  }
  function showCongrats() {
    const d = dayStats(),
      pc = paceCalc(),
      n = S.order.filter((i) => !S.rem[i]).length;
    const dm = Math.round(pc.delay / 60);
    openDlg(`<div class="cong"><div class="thumb">👍</div><h2>Rota concluída!</h2><p class="meta">Parabéns, mais um dia de entregas feito.</p>
    <div class="kpis"><div><b>${d.okPk}</b><span>entregues</span></div><div><b>${d.badPk}</b><span>não entregues</span></div><div><b>${n}</b><span>paradas</span></div><div><b>${d.mins != null ? fmtDur(d.mins) : "—"}</b><span>tempo de rota</span></div></div>
    ${pc.pairs >= 3 ? `<p class="meta">Ritmo: ${Math.abs(dm) < 3 ? "dentro do previsto" : dm > 0 ? dm + " min atrás do previsto" : -dm + " min adiantado"}.</p>` : ""}
    ${d.badPk ? `<p class="meta">Os ${d.badPk} pacotes não entregues ficam no histórico e ganham o selo "Voltou" se aparecerem na próxima planilha.</p>` : ""}
    <div class="acts" style="flex-direction:column"><button class="primary wide" data-act="congsummary">Ver resumo do dia</button><button class="wide" data-act="conghome">Ir para o início</button></div></div>`);
  }

  /* ---------- ao abrir: retoma a última rota, se houver ---------- */
  (function boot() {
    const last = store.get("rota:last");
    if (last && last.stops && last.sig && Object.keys(last.stops).length) {
      try {
        startSession(
          {
            stops: last.stops,
            skipped: last.skipped || 0,
            total: last.total || 0,
          },
          last.name,
          true,
        );
        if (S && !pending().length) showHome();
      } catch (e) {
        console.error(e);
        store.del("rota:last");
      }
    }
    renderHome();
  })();
})();
