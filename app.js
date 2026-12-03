(function () {
  "use strict";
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
    toast.t = setTimeout(() => e.classList.remove("on"), 2200);
  }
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
  };

  /* ---------- estado ---------- */
  let S = null; // {sig,stops,ids,idx,M,SV,roads,busy,order,done,start,lastDone,skipped,total}
  let selId = null;
  let map = null,
    layer = null,
    startMk = null,
    meMk = null;

  function save() {
    if (S)
      store.set("rota:" + S.sig, {
        order: S.order,
        done: S.done,
        start: S.start,
        lastDone: S.lastDone,
      });
  }
  const pending = () => S.order.filter((i) => !S.done[i]);
  const doneList = () => S.order.filter((i) => S.done[i]);

  /* ---------- leitura da planilha ---------- */
  function pick(row, names) {
    const keys = Object.keys(row);
    for (const n of names) {
      const k = keys.find((k) => norm(k) === norm(n));
      if (k !== undefined) return row[k];
    }
    return "";
  }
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
        };
      s.lat += lat;
      s.lon += lon;
      s.n++;
      if (obs && !s.obs.includes(obs)) s.obs.push(obs);
      if (tn) s.tns.push(tn);
    }
    for (const k in stops) {
      const s = stops[k];
      s.lat /= s.n;
      s.lon /= s.n;
    }
    return { stops, skipped, total };
  }

  /* ---------- ruas reais (OSRM) ---------- */
  // Servidor público de demonstração do OSRM (uso leve). Para crescer, troque por um próprio ou por OpenRouteService.
  const OSRM = "https://router.project-osrm.org";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  // Matriz completa src x dst, em blocos (o servidor limita ~100 pontos por pedido).
  async function fullTable(src, dst, onProg) {
    const cs = src.length <= 10 ? src.length : 49,
      cd = src.length <= 10 ? 98 - src.length : 49;
    const dur = src.map(() => new Array(dst.length)),
      dist = src.map(() => new Array(dst.length));
    const jobs = [];
    for (let i = 0; i < src.length; i += cs)
      for (let j = 0; j < dst.length; j += cd) jobs.push([i, j]);
    let k = 0;
    for (const [i, j] of jobs) {
      const sc = src.slice(i, i + cs),
        dc = dst.slice(j, j + cd);
      const res = await osrmTable(sc, dc);
      for (let a = 0; a < sc.length; a++)
        for (let c = 0; c < dc.length; c++) {
          const du = res.durations[a][c],
            di = res.distances ? res.distances[a][c] : null;
          const km = hav(sc[a], dc[c]);
          dur[i + a][j + c] = du == null ? km * 144 + 600 : du;
          dist[i + a][j + c] = di == null ? km * 1000 * 1.3 : di;
        }
      k++;
      if (onProg) onProg(k, jobs.length);
      if (k < jobs.length) await sleep(1100);
    }
    return { dur, dist };
  }
  // custo entre dois nós: 'S' = ponto de início; senão id de parada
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
      for (let j = 0; j <= n; j++)
        if (i !== j) D[i][j] = edge(nodes[i], nodes[j], "dur");
    return D;
  }
  // Busca local a partir de um caminho p (p[0]=início): 2-opt e or-opt, com custo assimétrico (respeita mão única)
  function improve(D, n, p) {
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
  // Vizinho mais próximo + busca local + "busca local iterada": sacode a melhor rota e tenta de novo por alguns segundos
  function solve(D, n, ms) {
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
    let best = improve(D, n, p),
      bc = pcost(D, best);
    if (n >= 8) {
      const t0 = Date.now(),
        lim = ms == null ? 2500 : ms;
      while (Date.now() - t0 < lim) {
        // troca de dois trechos (double-bridge) em posições aleatórias
        let i = 1 + Math.floor(Math.random() * (n - 2)),
          j = i + 1 + Math.floor(Math.random() * (n - i - 1)),
          k = j + 1 + Math.floor(Math.random() * (n - j));
        if (k > n + 1) k = n + 1;
        const q = best
          .slice(0, i)
          .concat(best.slice(j, k), best.slice(i, j), best.slice(k));
        const r = improve(D, n, q),
          rc = pcost(D, r);
        if (rc < bc - 1e-6) {
          best = r;
          bc = rc;
        }
      }
    }
    return best.slice(1);
  }
  function optimize(origin, ids, ms) {
    const n = ids.length;
    if (n === 0) return [];
    return solve(buildD(origin, ids), n, ms).map((i) => ids[i - 1]);
  }
  // de onde a rota restante parte: da última entrega marcada, ou do início
  function curOrigin() {
    return S.lastDone && S.done[S.lastDone] && S.stops[S.lastDone]
      ? S.lastDone
      : "S";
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
  async function ensureMatrix(force) {
    if (S.M && !force) return true;
    const mk = "rotaM:" + S.sig,
      c = store.get(mk);
    if (c && c.dur && c.dur.length === S.ids.length) {
      S.M = c;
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
      S.M = { dur: r(m.dur), dist: r(m.dist) };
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
    // garante dados de ruas; devolve se está usando ruas reais
    const ok = await ensureMatrix();
    const ok2 = ok ? await ensureSV() : false;
    S.roads = ok && ok2;
    return S.roads;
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
          legs: {},
          roads: false,
          busy: false,
          order: [],
          done: {},
          start: null,
          lastDone: null,
          skipped: res.skipped,
          total: res.total,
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
          S.start = sv.start || cen;
          S.lastDone = sv.lastDone || null;
        } else {
          S.start = cen;
          S.order = optimize("S", ids, 0);
        }
        $("#intro").classList.add("hidden");
        $("#app").classList.remove("hidden");
        render(true);
        // calcula com ruas reais em seguida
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
    S.order.forEach((id, idx) => {
      const s = S.stops[id];
      const cls = (S.done[id] ? "done " : "") + (id === selId ? "sel" : "");
      L.marker([s.lat, s.lon], {
        icon: pinIcon(idx + 1, cls, 26),
        zIndexOffset: id === selId ? 1000 : 0,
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
        S.order = doneList().concat(optimize("S", pending()));
        toast("Início movido e rota recalculada");
      });
    });
    if (fit) fitAll();
  }

  /* ---------- lista ---------- */
  function render(fit) {
    const pen = pending(),
      dn = doneList();
    const st = pathStats(curOrigin(), pen);
    const km = st.km;
    const mins = Math.round(st.sec / 60);
    const pk = S.order.reduce((a, i) => a + S.stops[i].n, 0);
    $("#stats").innerHTML =
      `<span><b>${pk}</b> pacotes</span><span><b>${S.order.length}</b> paradas</span><span><b>${dn.length}</b> entregues</span><span>~<b>${km.toFixed(1)} km</b> · <b>${mins >= 60 ? Math.floor(mins / 60) + "h" + String(mins % 60).padStart(2, "0") : mins + " min"}</b> só de deslocamento ${S.roads ? "(pelas ruas)" : "(estimativa em linha reta)"}</span>`;
    $("#prog").style.width = (100 * dn.length) / S.order.length + "%";
    $("#warnbox").innerHTML = S.skipped
      ? `<div class="warn">${S.skipped} pacote(s) sem coordenada válida foram ignorados.</div>`
      : "";
    renderMap(fit);
    const card = (id, idx) => {
      const s = S.stops[id],
        d = !!S.done[id],
        pi = pen.indexOf(id);
      const gm = `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=driving`;
      const wz = `https://waze.com/ul?ll=${s.lat},${s.lon}&navigate=yes`;
      return `<div class="stop${d ? " done" : ""}${id === selId ? " sel" : ""}" data-id="${esc(id)}">
      <div class="num">${idx + 1}</div>
      <div class="body">
        <div class="addr">${esc(s.street)}${s.n > 1 ? `<span class="pk">${s.n} pacotes</span>` : ""}</div>
        <div class="meta">${esc(s.bairro)}${s.zip ? " · " + esc(s.zip) : ""}</div>
        ${s.obs.length ? `<div class="obs">${s.obs.map(esc).join(" | ")}</div>` : ""}
        <details><summary>Códigos (${s.tns.length})</summary><div class="tn">${s.tns.map(esc).join("<br>")}</div></details>
        <div class="acts">
          <a class="btn" href="${wz}" target="_blank" rel="noopener">Waze</a>
          <a class="btn" href="${gm}" target="_blank" rel="noopener">Google Maps</a>
          <button class="${d ? "" : "ok"}" data-act="done">${d ? "Desfazer" : "Entregue"}</button>
          ${d ? "" : `<button data-act="up" ${pi === 0 ? "disabled" : ""} aria-label="Subir">↑</button><button data-act="down" ${pi === pen.length - 1 ? "disabled" : ""} aria-label="Descer">↓</button>`}
        </div>
        ${
          d
            ? ""
            : `<details${S.fitInfo && S.fitInfo.id === id ? " open" : ""}><summary>Ajustar posição</summary>
          <div class="acts"><button data-act="fit">Melhor encaixe</button>
            <input type="number" class="posin" min="1" max="${S.order.length}" inputmode="numeric" placeholder="nº"><button data-act="goto">Mover para o nº</button></div>
          ${S.fitInfo && S.fitInfo.id === id ? `<div class="obs">${esc(S.fitInfo.text)}${S.fitInfo.pos !== null ? ' <button data-act="apply">Aplicar</button>' : ""}</div>` : ""}
        </details>`
        }
      </div></div>`;
    };
    let html = "";
    pen.forEach((id) => (html += card(id, S.order.indexOf(id))));
    if (dn.length) {
      html += `<div class="sep">Entregues (${dn.length})</div>`;
      dn.forEach((id) => (html += card(id, S.order.indexOf(id))));
    }
    $("#list").innerHTML = html;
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
  function toggleDone(id) {
    if (S.done[id]) delete S.done[id];
    else {
      S.done[id] = true;
      S.lastDone = id;
    }
    save();
    render();
  }
  function pathSec(o, ids) {
    let t = 0,
      c = o;
    for (const i of ids) {
      t += edge(c, i, "dur");
      c = i;
    }
    return t;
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
    // pos = índice entre as pendentes
    const rest = pending().filter((x) => x !== id);
    pos = Math.max(0, Math.min(pos, rest.length));
    S.order = doneList().concat(rest.slice(0, pos), [id], rest.slice(pos));
    save();
    render();
  }
  function showFit(id) {
    const r = bestInsertion(id),
      num = (x) => S.order.indexOf(x) + 1;
    const a = r.pos > 0 ? r.rest[r.pos - 1] : null,
      b = r.pos < r.rest.length ? r.rest[r.pos] : null;
    if (r.delta < 20 || r.pos === r.curPos) {
      S.fitInfo = {
        id,
        text: "Já está na melhor posição segundo os dados de ruas do mapa.",
        pos: null,
      };
    } else {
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
  }
  function setStart(pt, msg) {
    S.start = pt;
    dropStartLegs();
    map.panTo([pt.lat, pt.lon]);
    work(async () => {
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      S.order = doneList().concat(optimize("S", pending()));
      if (msg) toast(msg);
    });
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

  $("#btnOpt").addEventListener("click", () => {
    work(async () => {
      S.done = {};
      S.lastDone = null;
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      S.order = optimize("S", S.ids);
      toast("Rota otimizada do zero");
    });
  });
  $("#btnRe").addEventListener("click", () => {
    work(async () => {
      await prepare();
      toast("Otimizando…");
      await sleep(60);
      const origin = curOrigin();
      S.order = doneList().concat(optimize(origin, pending()));
      toast("Restantes reotimizadas a partir da última entrega");
    });
  });
  $("#btnFit").addEventListener("click", () => fitAll());
  $("#btnNew").addEventListener("click", () => {
    if (S && S.busy) return;
    S = null;
    selId = null;
    $("#app").classList.add("hidden");
    $("#intro").classList.remove("hidden");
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
  $("#list").addEventListener("click", (e) => {
    const st = e.target.closest(".stop");
    if (!st) return;
    const id = st.dataset.id,
      b = e.target.closest("button[data-act]");
    if (!b) {
      if (
        e.target.closest("a") ||
        e.target.closest("details") ||
        e.target.closest("input")
      )
        return;
      select(id, false);
      return;
    }
    const a = b.dataset.act;
    if (a === "done") toggleDone(id);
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
      toast("Parada movida");
    } else if (a === "goto") {
      const v = parseInt(st.querySelector(".posin").value, 10);
      if (!(v >= 1)) {
        toast("Digite o número da posição.");
        return;
      }
      S.fitInfo = null;
      placeAt(id, v - 1 - doneList().length);
      toast("Parada movida para o nº " + v);
    }
  });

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
