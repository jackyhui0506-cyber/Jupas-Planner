// JUPAS Planner 自動檢查。用法見同一資料夾嘅 SKILL.md。
//   node .claude/skills/verify/verify.js [--base <git ref 或檔案>] [--same] [--shots <資料夾>] [頁面檔案]
// 只用虛構成績；所有對外請求都會被攔截，唔會連去任何網站。
const { chromium } = require("playwright");
const { execFileSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib");

const args = process.argv.slice(2), flag = n => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, 2)[1]; };
const base = flag("--base"), shots = flag("--shots") || fs.mkdtempSync(path.join(os.tmpdir(), "verify-"));
const sameAt = args.indexOf("--same"), same = sameAt >= 0 && !!args.splice(sameAt, 1);
const root = path.resolve(__dirname, "../../.."), file = path.resolve(args[0] || path.join(root, "index.html"));
const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", maxBuffer: 1 << 26 });
if (same && !base) { console.error("--same 要同 --base 一齊用"); process.exit(2); }

const URL0 = "http://localhost/", FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"], GZIP_LIMIT_KB = 80;
const touch = (width, height) => ({ viewport: { width, height }, isMobile: true, hasTouch: true });
const VIEWPORTS = { desktop: { viewport: { width: 1280, height: 900 } }, "ipad-portrait": touch(810, 1080), "ipad-landscape": touch(1080, 810), phone: touch(360, 780) };
const G = (o, els = []) => ({ ENG: "", CHI: "", MATH: "", CSD: "A", ...o, electives: [0, 1, 2, 3].map(i => ({ s: (els[i] || [""])[0], g: (els[i] || ["", ""])[1] })) });
const FULL = G({ ENG: "5", CHI: "4", MATH: "5" }, [["PHY", "5"], ["CHEM", "4"], ["ECON", "4"]]);

let failed = 0, passed = 0;
const eq = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}：應為 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
async function check(name, fn) {
  try { const info = await fn(); passed++; console.log(`✓ ${name}${info ? `（${info}）` : ""}`); }
  catch (e) { failed++; console.log(`✗ ${name}\n    ${e.message.split("\n").slice(0, 3).join("\n    ")}`); }
}

(async () => {
  const browser = await chromium.launch();
  const errors = [], outside = new Set();
  async function open(src, device = "desktop") {
    const ctx = await browser.newContext({ ...VIEWPORTS[device], acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
    const html = fs.readFileSync(src);
    await ctx.route("**/*", r => {
      const u = new URL(r.request().url());
      if (u.href.split("#")[0] === URL0) return r.fulfill({ contentType: "text/html; charset=utf-8", body: html });
      if (u.pathname !== "/favicon.ico" && !FONT_HOSTS.includes(u.host)) outside.add(u.host);
      return r.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(URL0);
    return page;
  }
  const setGrades = (page, st) => page.evaluate(g => { Object.assign(S.st, g); S.sample = false; S.sim = null; syncActiveScen(); renderFields(); update(); }, st);
  const saved = page => page.waitForTimeout(350); // 網頁會延遲 250ms 先寫入 localStorage

  const page = await open(file);

  console.log("\n數據");
  await check("課程資料完整、編號無重複", () => page.evaluate(() => {
    const bad = [], codes = PROGS.map(p => p.c);
    codes.forEach((c, i) => { if (codes.indexOf(c) !== i) bad.push(c + " 重複"); });
    for (const p of PROGS) {
      if (!p.c || !p.t || !INSTS.includes(p.i) || !SECS.includes(p.sec) || !p.cat.length) bad.push(p.c + " 欠基本資料或院校／級別唔啱");
      if ((p.m == null) !== (p.l == null)) bad.push(p.c + " 只有中位數或 LQ 其中一個");
      if (p.m != null && (p.l > p.m || (p.uq != null && p.uq < p.m))) bad.push(p.c + " LQ／中位數／UQ 次序唔啱");
    }
    if (bad.length) throw new Error(bad.slice(0, 10).join("；"));
    return `${PROGS.length} 個課程，JUPAS ${PROGS.filter(p => !p.nj).length} 個`;
  }));
  await check("計分說明寫嘅課程數目同資料一致", () => page.evaluate(() => {
    renderAbout();
    const t = document.getElementById("view-about").textContent, n = PROGS.filter(p => !p.nj).length;
    if (!t.includes(`收錄 ${PROGS.length} 個課程`) || !t.includes(`JUPAS 全部 ${n} 個`)) throw new Error(`說明未寫 ${PROGS.length} 個課程／JUPAS ${n} 個`);
  }));

  console.log("\n計分");
  await check("人手計好答案嘅計分例子", async () => {
    // 新制：5**=8.5 5*=7 5=5.5 4=4 3=3；舊制：5**=7 5*=6 5=5。期望值係人手計，唔好由程式抄返嚟。
    const six = { ENG: "5*", CHI: "4", MATH: "5", PHY: "5**", CHEM: "3", M2: "5" }, four = { ENG: "5*", CHI: "4", MATH: "5", PHY: "5**" };
    const cases = [
      ["Best 5 新制", {}, six, 30.5], ["Best 5 舊制", { sc: "old" }, six, 27], ["英文 ×1.5", { w: { ENG: 1.5 } }, six, 34],
      ["M1/M2 不計", { noM: 1 }, six, 28], ["Math 與 M1/M2 只計一科", { xm: 1 }, six, 28], ["必計化學", { inc: ["CHEM"] }, six, 29.5],
      ["最佳 1 科 ×2", { caps: [{ max: 1, w: { PHY: 2, ENG: 2 } }] }, six, 39], ["第 6 科加 10%", { bon: { f: 0.1 } }, six, 30.8],
      ["4 科不可以當 Best 5", {}, four, null], ["欠必修生物", { inc: ["BIO"] }, six, null],
      ["公民科當 Lv2", { sc: "old", csd2: 1 }, { ...four, CSD: "A" }, 24], ["ApL 當一科", {}, { ...four, APL: "3" }, 28], ["不計 ApL", { noApl: 1 }, { ...four, APL: "3" }, null]
    ];
    const got = await page.evaluate(cs => cs.map(([, p, g]) => evalFormula(p, Object.entries(g).map(([s, g]) => ({ s, g }))).score), cases);
    cases.forEach(([n, , , want], i) => eq(got[i], want, n));
    const four5 = G({ ENG: "5", CHI: "4", MATH: "5" }, [["PHY", "5"]]);
    eq(await page.evaluate(st => { const a = assess({ i: "HKU", c: "TEST", m: 20, l: 18, req: "a2" }, st); return [a.safety, a.short]; }, four5), ["short", { need: 5, have: 4 }], "4 科計 Best 5 要顯示欠科數");
    // 城大 2027 年起全部計 5 科。人手計：心理學 7×1.5+8.5+5.5+5.5+4=34；計算數學 5.5×1.5+5.5×1.5+7×1.25+8.5×1.25+4=39.875。
    const city = await page.evaluate(st => [PROGS.filter(p => p.i === "CityU" && p.n !== 5).map(p => p.c), ...["JS1112", "JS1206"].map(c => assess(PROGS.find(p => p.c === c), st).score)], G({ ENG: "5*", CHI: "4", MATH: "5" }, [["PHY", "5**"], ["CHEM", "3"], ["M2", "5"]]));
    eq(city[0], [], "城大課程全部計 5 科"); eq(city[1], 34, "城大 JS1112"); eq(Math.abs(city[2] - 39.875) < 0.01, true, `城大 JS1206（得 ${city[2]}）`);
    return `${cases.length} 個例子`;
  });
  await check("一般入學要求組別", async () => {
    const c = { ENG: "3", CHI: "3", MATH: "2" };
    const cases = [["ug", G(c, [["PHY", "3"], ["CHEM", "3"]])], ["sf", G(c, [["PHY", "3"], ["CHEM", "2"]])], ["a2", G(c, [["PHY", "2"]])],
      ["sub", G({ ENG: "2", CHI: "2", MATH: "2" }, [["PHY", "2"]])], ["none", G({ ENG: "1", CHI: "3", MATH: "5" }, [["PHY", "5"]])], ["a2", G(c, [["PHY", "3"], ["APL", "3"]])]];
    for (const [want, st] of cases) eq(await page.evaluate(s => reqCheck(s).tier, st), want, JSON.stringify(st));
  });
  await check("全部課程：安全度同分數、入學要求一致；升級唔會減分", () => page.evaluate(() => {
    let seed = 7; const R = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n, bad = new Set();
    const total = a => a.score == null ? -1 : a.score;
    for (let t = 0; t < 20; t++) {
      const st = { CSD: R(9) ? "A" : "N", electives: [...ELECTIVES].filter(s => s !== "M2").map(s => [R(1000), s]).sort((a, b) => a[0] - b[0]).slice(0, 1 + R(4)).map(([, s]) => ({ s, g: s === "APL" ? "3" : LEVELS[R(7)] })) };
      for (const k of CORE) st[k] = LEVELS[R(7)];
      const up = JSON.parse(JSON.stringify(st)), k = CORE[R(3)]; up[k] = stepGrade(up[k], 1);
      for (const p of PROGS) {
        const a = assess(p, st), s = a.safety, top = Math.max(a.med, a.lq), low = Math.min(a.med, a.lq);
        const want = a.unmet.length ? "inel" : a.score == null ? (a.short && !(a.missing || []).length ? "short" : "inel") : a.med == null ? "nodata" : a.score >= top ? "safe" : a.score >= low ? "marginal" : "risky";
        if (s !== want) bad.add(`${p.c} 係 ${s}，應為 ${want}`);
        if (total(assess(p, up)) < total(a)) bad.add(`${p.c} 升 ${k} 後分數反而低咗`);
      }
    }
    if (bad.size) throw new Error([...bad].slice(0, 8).join("；"));
    return "20 組隨機成績";
  }));

  await check("保守估計：最高兩科各減一級；Safe、預計達標同 3 級提醒", async () => {
    // 期望值係人手計。同級次序：英、中、數、選修；公民科不變；ApL Attained 冇得再減。
    const low = st => page.evaluate(g => { const r = lowerTopTwo(g); return [r.ENG, r.CHI, r.MATH, r.CSD, ...r.electives.filter(e => e.s).map(e => e.g)].join(" "); }, st);
    eq(await low(G({ ENG: "4", CHI: "3", MATH: "5" }, [["PHY", "5**"], ["CHEM", "4"]])), "4 3 4 A 5* 4", "最高兩科");
    eq(await low(FULL), "4 4 4 A 5 4 4", "同級次序");
    eq(await low(G({ ENG: "3" }, [["APL", "4"]])), "2   A 3", "ApL 同未填科目");
    eq(await low(G({ ENG: "1", CHI: "U" }, [["APL", "2"]])), "U U  A 2", "最低等級");
    // FULL 新制 Best 5：5.5+4+5.5+5.5+4 = 24.5；保守 4+4+4+5.5+4 = 21.5。平均分課程用同一把尺。
    const got = await page.evaluate(st => {
      const keep = PROGS.slice(), T = (c, o) => ({ i: "HKU", c, t: c, cat: [], ...o });
      PROGS.splice(0, PROGS.length, T("A", { m: 21.5, l: 20 }), T("B", { m: 21.6, l: 20 }), T("C", { m: 24.6, l: 24 }), T("D", { avg: 21.5 }), T("E", { avg: 24 }), T("F", { m: 20, l: 19, min: { ENG: 5 } }));
      try {
        S.st = { name: "", cls: "", no: "", ...st }; S.sample = false; S.sim = null; S.scens = {}; S.activeScen = "base"; syncActiveScen(); recompute();
        return [Object.values(A).map(a => a.safety), advice(6, PROGS[0], A.A)[0], advice(6, PROGS[1], A.B)[0], advice(2, PROGS[1], A.B)[0]];
      } finally { PROGS.splice(0, PROGS.length, ...keep); update(); }
    }, FULL);
    eq(got, [["safe", "likely", "marginal", "safe", "likely", "likely"], "ok", "warn", "warn"], "安全度同保底建議");
    const risk = async st => { await setGrades(page, st); return page.evaluate(() => (document.querySelector(".lv3") || { textContent: "" }).textContent); };
    eq(await risk(FULL), "", "中英 4 級唔使提醒");
    ok(/中文預計剛好 3 級/.test(await risk({ ...FULL, CHI: "3" })), "中文 3 級冇提醒");
    ok(/中文同英文預計剛好 3 級/.test(await risk({ ...FULL, CHI: "3", ENG: "3" })), "中英 3 級冇提醒");
    ok(!/確保有書讀/.test(await page.content()), "仲有「確保有書讀」");
  });

  await check("面談表：三個風險嘅次序、冇風險同未能判斷", async () => {
    // FULL 預計 24.5、保守 21.5（同上一項人手計）。
    const got = await page.evaluate(st => {
      const add = { TA: { m: 21, l: 20 }, TB: { m: 24, l: 20 }, TC: { m: 30, l: 26 }, TD: {}, TE: { m: 20, l: 19, min: { ENG: 6 } } };
      for (const c in add) BYCODE[c] = { i: "HKU", c, t: c, cat: [], ...add[c] };
      const run = (choices, g, scen) => { S.st = { name: "", cls: "", no: "", ...st, ...g }; S.sample = false; S.sim = null; S.scens = {}; S.activeScen = "base"; S.eapp = []; syncActiveScen(); S.choices = choices;
        if (scen) { S.activeScen = "target"; for (const k of CORE) S.st[k] = "5**"; syncActiveScen(); }
        const r = meetingRisks(); return [r.risks.map(x => x[0]).join(), r.unsure.length]; };
      const bandA = choices => { run(choices); S.choices = choices; return (meetingRisks().risks.find(x => x[0] === "Band A 太進取") || ["", ""])[1]; };
      try { return [run(["TA"]), run(["TB"]), run(["TC"]), run(["TC"], {}, true), run(["TE", "TC"]), run(["TA"], { CHI: "3" }), run(["TD", "TA"]), run([]), run(["TC", "TC", "TC", "TB", "TB", "TB", "TB", "TB", "TB", "TA"]),
        bandA(["TC", "TE", "TC"]), bandA(["TE"]), bandA(["TC"]), bandA(["TE", "TA"])]; }
      finally { for (const c in add) delete BYCODE[c]; S.choices = []; S.scens = {}; S.activeScen = "base"; syncActiveScen(); update(); }
    }, FULL);
    eq(got, [["", 0], ["冇保底", 0], ["冇保底,Band A 太進取", 0], ["冇保底,Band A 太進取", 0], ["資格風險,冇保底,Band A 太進取", 0], ["資格風險", 0], ["", 1], ["", 1], ["冇保底,Band A 太進取", 0],
      "A1、A3 用預計成績都未達中位數；A2 未符合入學要求（見資格風險）。", "A1 未符合入學要求（見資格風險）。", "A1 用預計成績未達中位數。", ""], "風險");
  });

  console.log("\n操作");
  await check("保守估計：跟住預計成績、改過就保留、可以用返自動；舊資料照用", async () => {
    const eng = () => page.evaluate(() => [S.st.ENG, S.scens.safe ? "自己改" : "自動"]);
    await setGrades(page, FULL);
    await page.click('[data-scen="safe"]'); eq(await eng(), ["4", "自動"], "自動估計");
    await page.click('[data-scen="base"]'); await page.selectOption("#g-ENG", "5**");
    await page.click('[data-scen="safe"]'); eq(await eng(), ["5*", "自動"], "預計成績改咗之後");
    await page.selectOption("#g-ENG", "3"); await page.click('[data-scen="base"]'); await page.selectOption("#g-ENG", "5");
    await saved(page); await page.reload(); await page.click('[data-scen="safe"]'); eq(await eng(), ["3", "自己改"], "自己改過嘅要保留");
    await page.click("#safeAuto"); eq(await eng(), ["4", "自動"], "用返自動估計");
    const old = async (safe, extra) => {
      await page.evaluate(([base, safe, extra]) => { clearTimeout(saveT); save = () => {}; localStorage.setItem(STORE, JSON.stringify({ st: { name: "", cls: "", no: "", ...safe }, activeScen: "safe", scens: { base, safe }, choices: [], eapp: [], f: { safe: { safe: true } }, ...extra })); }, [FULL, safe, extra]);
      await page.reload(); return eng();
    };
    eq(await old(FULL), ["4", "自動"], "舊資料未改過嘅副本"); eq(await old({ ...FULL, ENG: "3" }), ["3", "自己改"], "舊資料改過嘅保守估計");
    eq(await old(FULL, { ver: 3 }), ["5", "自己改"], "新資料同預計一樣都算自己改");
    const imp = async (safe, version) => { await page.setInputFiles("#importFile", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ version, st: FULL, activeScen: "base", scens: { base: FULL, safe }, choices: [], eapp: [] })) }); await page.waitForTimeout(100); return page.evaluate(() => [safeGrades().ENG, S.scens.safe ? "自己改" : "自動"]); };
    eq(await imp(FULL, 2), ["4", "自動"], "舊備份"); eq(await imp({ ...FULL, ENG: "3" }, 2), ["3", "自己改"], "舊備份改過"); eq(await imp(FULL, 3), ["5", "自己改"], "新備份");
    await page.evaluate(() => { S.activeScen = "base"; S.scens = {}; });
  });
  await check("輸入成績、重新載入後仍然喺度", async () => {
    await page.click("#tab-explore");
    await page.selectOption("#g-ENG", "5*"); await page.selectOption("#g-e0", "PHY"); await page.selectOption("#g-eg0", "4");
    await saved(page); await page.reload();
    eq(await page.evaluate(() => [S.st.ENG, S.st.electives[0], S.sample]), ["5*", { s: "PHY", g: "4" }, false], "儲存成績");
  });
  await check("全科 ±1 級模擬同還原、情景分開儲存", async () => {
    await setGrades(page, FULL);
    await page.click("#nudgeUp"); eq(await page.evaluate(() => [S.st.ENG, S.st.CHI]), ["5*", "5"], "+1 級");
    await page.click("#simReset"); eq(await page.evaluate(() => [S.st.ENG, S.st.CHI]), ["5", "4"], "還原");
    await page.click('[data-scen="target"]'); await page.selectOption("#g-ENG", "5**");
    await page.click('[data-scen="base"]'); eq(await page.evaluate(() => S.st.ENG), "5", "預計成績被情景影響");
  });
  await check("搜尋、加入志願、調位、20 個上限", async () => {
    await setGrades(page, FULL);
    await page.click("#tab-explore");
    await page.evaluate(() => { S.f.safe = Object.fromEntries(Object.keys(S.f.safe).map(k => [k, true])); renderFilters(); renderList(); });
    const codes = await page.evaluate(() => PROGS.filter(p => !p.nj).slice(0, 21).map(p => p.c));
    for (const c of codes.slice(0, 2)) { await page.fill("#q", c); await page.click(`#rlist [data-add="${c}"]`); }
    eq(await page.textContent("#pill"), "2", "志願數目");
    await page.click("#tab-choices"); await page.click('[data-down="0"]');
    eq(await page.evaluate(() => S.choices), [codes[1], codes[0]], "下移");
    await page.selectOption('[data-jump="0"]', "1");
    eq(await page.evaluate(() => S.choices), codes.slice(0, 2), "下拉選單調位");
    await page.evaluate(cs => { S.choices = cs.slice(0, 20); renderPill(); }, codes);
    await page.click("#tab-explore"); await page.fill("#q", codes[20]);
    await page.waitForSelector(`#rlist [data-add="${codes[20]}"]`);
    ok(await page.isDisabled(`#rlist [data-add="${codes[20]}"]`), "第 21 個志願仍然可以加入");
  });
  await check("E-APP 心水：加入、連結、複製、儲存、兩步清除", async () => {
    await page.evaluate(() => { S.choices = []; S.eapp = []; update(); });
    const p = await page.evaluate(() => (({ c, t }) => ({ c, t }))(PROGS.find(p => p.nj)));
    await page.click("#tab-explore"); await page.fill("#q", p.c); await page.click(`#rlist [data-eadd="${p.c}"]`);
    eq(await page.evaluate(() => [S.eapp.length, S.choices.length]), [1, 0], "E-APP 唔應該入 JUPAS 志願");
    await saved(page); await page.reload(); await page.click("#tab-choices");
    ok((await page.textContent(".eapp-row")).includes(p.t), "重新載入後唔見咗 E-APP 心水");
    ok(/^https:/.test(await page.getAttribute(".eapp-row a", "href")), "E-APP 心水冇查詢連結");
    await page.click("#copyList"); await page.waitForTimeout(100);
    ok((await page.evaluate(() => navigator.clipboard.readText())).includes(p.t), "複製內容冇 E-APP 心水");
    await page.click("#clearList"); eq(await page.evaluate(() => S.eapp.length), 1, "撳一次就清除咗");
    await page.click("#clearList"); eq(await page.evaluate(() => S.eapp.length), 0, "撳兩次都未清除");
  });
  await check("清空成績要撳兩次", async () => {
    await setGrades(page, FULL);
    await page.click("#clearAll"); eq(await page.evaluate(() => S.st.ENG), "5", "撳一次就清空咗");
    await page.click("#clearAll"); eq(await page.evaluate(() => S.st.ENG), "", "撳兩次都未清空");
  });
  await check("清除所有資料：撳兩次、姓名、情景、志願同儲存紀錄全部清走", async () => {
    await setGrades(page, { ...FULL, name: "測試學生", cls: "測試班", no: "99" });
    await page.click('[data-scen="target"]');
    await page.evaluate(() => { S.choices = PROGS.filter(p => !p.nj).slice(0, 2).map(p => p.c); S.eapp = [PROGS.find(p => p.nj).c]; S.f.q = "nursing"; renderFilters(); update(); renderPrintSheet(); });
    await saved(page);
    await page.click("#clearAll"); await page.click("#wipeAll"); eq(await page.inputValue("#g-name"), "測試學生", "撳一次就清除咗");
    await page.click("#wipeAll");
    const left = () => page.evaluate(() => [S.st.name + S.st.cls + S.st.no, S.sample, S.activeScen, Object.keys(S.scens), S.choices.length + S.eapp.length, S.f.q, /測試學生|測試班/.test((localStorage.getItem(STORE) || "") + document.body.innerHTML)]);
    const clean = ["", true, "base", ["base"], 0, "", false];
    eq(await left(), clean, "即時清除"); await page.reload(); eq(await left(), clean, "重新載入後");
  });
  await check("備份匯出、匯入；壞檔案唔會影響現有資料；姓名只當文字", async () => {
    const evil = '<img src=x onerror="window.__xss=1">';
    await setGrades(page, { ...FULL, name: evil });
    await page.evaluate(() => { S.choices = PROGS.filter(p => !p.nj).slice(0, 3).map(p => p.c); S.eapp = [PROGS.find(p => p.nj).c]; update(); });
    const state = () => page.evaluate(() => JSON.stringify([S.st, S.choices, S.eapp]));
    const before = await state();
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportJson")]);
    const f = path.join(shots, "backup.json"); await dl.saveAs(f);
    await page.setInputFiles("#importFile", { name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"st":1}') });
    await page.waitForFunction(() => $("toast").textContent.includes("格式無效")); eq(await state(), before, "壞檔案改咗資料");
    await page.evaluate(() => { S.choices = []; S.eapp = []; clearGrades(); S.st.name = ""; });
    await page.setInputFiles("#importFile", f);
    await page.waitForFunction(() => $("toast").textContent.includes("已成功匯入")); eq(await state(), before, "匯入後資料");
    await page.click("#tab-choices");
    await page.evaluate(() => { window.print = () => { window.__printed = 1; }; });
    await page.click("#printList"); await page.waitForTimeout(100);
    eq(await page.evaluate(() => [window.__printed, window.__xss, document.querySelectorAll("#printSheet tbody tr").length]), [1, null, 4], "列印表");
    fs.unlinkSync(f);
  });

  console.log("\n版面");
  for (const device of Object.keys(VIEWPORTS)) {
    const p = await open(file, device), w = VIEWPORTS[device].viewport.width;
    await setGrades(p, FULL);
    await p.evaluate(() => { S.choices = PROGS.filter(p => !p.nj).slice(0, 20).map(p => p.c); S.eapp = PROGS.filter(p => p.nj).slice(0, 2).map(p => p.c); update(); });
    await check(`${w}px 四個分頁冇橫向溢出`, async () => {
      const bad = [];
      for (const v of ["choices", "explore", "routes", "about"]) {
        await p.click(`#tab-${v}`);
        if (v === "explore") await p.evaluate(() => { S.f.safe = Object.fromEntries(Object.keys(S.f.safe).map(k => [k, true])); page = 99; renderList(); }); // 全部課程卡
        // 要用 clientWidth：手機版 innerWidth 會跟住內容撐闊，量唔到溢出。
        const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        await p.screenshot({ path: path.join(shots, `${device}-${v}.png`) });
        if (over > 0) bad.push(`${v} 闊咗 ${over}px`);
      }
      ok(!bad.length, bad.join("；"));
    });
    await check(`${w}px 拖拉柄${device !== "desktop" ? "隱藏，↑↓ 可用" : "顯示"}`, async () => {
      await p.click("#tab-choices");
      eq(await p.isVisible(".drag-h"), device === "desktop", "拖拉柄顯示");
      ok(await p.isVisible('[data-down="0"]'), "睇唔到 ↓ 按鈕");
    });
    if (device === "phone") {
      await p.emulateMedia({ colorScheme: "dark" }); await p.click("#tab-explore");
      await p.screenshot({ path: path.join(shots, "phone-dark-explore.png") });
    }
    await p.context().close();
  }
  await check("中文標題用字已加入字體連結 text=", async () => {
    const miss = await page.evaluate(() => {
      const link = [...document.querySelectorAll("link")].find(l => /Noto\+Serif\+HK/.test(l.href)), text = new URL(link.href).searchParams.get("text");
      VIEWS.forEach(show);
      const used = [...document.querySelectorAll(".brand .zh,.titleband h2,.res-head h2,h2.section-h")].map(e => e.textContent).join("");
      return [...new Set(used)].filter(c => /\p{Script=Han}/u.test(c) && !text.includes(c)).join("");
    });
    ok(!miss, `欠：${miss}`);
  });

  console.log("\n速度同安全");
  await check(`index.html 壓縮後少過 ${GZIP_LIMIT_KB} KB`, () => {
    const kb = Math.round(zlib.gzipSync(fs.readFileSync(file)).length / 1024);
    ok(kb < GZIP_LIMIT_KB, `而家 ${kb} KB`); return `${kb} KB`;
  });
  await check("除 Google Fonts 外冇連去其他網站", () => ok(!outside.size, [...outside].join("、")));
  await check("冇 JavaScript 錯誤", () => ok(!errors.length, [...new Set(errors)].slice(0, 5).join("；")));
  await check("repo 冇疑似密鑰、試算表連結或學生檔案", () => {
    const rules = [["密鑰", /AKIA[0-9A-Z]{16}|AIza[\w-]{35}|gh[pousr]_\w{30,}|github_pat_\w{30,}|xox[abprs]-[\w-]{10,}|sk-[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY/],
      ["Google 文件或 Apps Script 連結", /(docs|drive)\.google\.com\/[\w/]*(d|folders)\/[\w-]{20,}|script\.google\.com\/macros\/s\/[\w-]{20,}/], ["電郵地址", /[\w.+-]+@[\w-]+\.(com|edu|org|net|hk)\b/]];
    const hits = [];
    for (const f of git("ls-files", "-co", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
      if (!fs.existsSync(path.join(root, f))) continue;
      if (/STCC_JUPAS_.*\.json$|\.(xlsx?|csv|tsv)$/i.test(f)) hits.push(`${f}：疑似備份或成績檔案`);
      const t = fs.readFileSync(path.join(root, f), "utf8");
      for (const [n, re] of rules) if (re.test(t)) hits.push(`${f}：${n}`); // 只報檔名，唔印出內容
    }
    ok(!hits.length, hits.join("；"));
  });

  if (base) {
    console.log("\n同舊版比較");
    await check(`計分同 ${base} ${same ? "完全一樣" : "嘅分別"}`, async () => {
      let old = path.resolve(base);
      if (!fs.existsSync(old)) { old = path.join(shots, "base.html"); fs.writeFileSync(old, git("show", `${base}:index.html`)); }
      const run = async f => { const p = await open(f); const r = await p.evaluate(() => {
        let seed = 11; const R = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n, out = {};
        for (let t = 0; t < 20; t++) {
          const st = { CSD: R(9) ? "A" : "N", electives: ELECTIVES.filter(s => s !== "M2").map(s => [R(1000), s]).sort((a, b) => a[0] - b[0]).slice(0, 1 + R(4)).map(([, s]) => ({ s, g: s === "APL" ? "3" : LEVELS[R(7)] })) };
          for (const k of CORE) st[k] = LEVELS[R(7)];
          for (const p of PROGS) { const a = assess(p, st); (out[p.c] = out[p.c] || []).push([a.score, a.med, a.lq, a.safety, a.unmet]); }
        }
        return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, JSON.stringify(v)])); }); await p.context().close(); return r; };
      const a = await run(old), b = await run(file), diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(c => a[c] !== b[c]);
      const text = diff.length ? `${diff.length} 個課程有分別：${diff.slice(0, 20).join("、")}${diff.length > 20 ? "…" : ""}` : "冇分別";
      ok(!same || !diff.length, text); return text;
    });
  }
  await browser.close();
  console.log(`\n${passed} 項通過，${failed} 項失敗。截圖：${shots}`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
