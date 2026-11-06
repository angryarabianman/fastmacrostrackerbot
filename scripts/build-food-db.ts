// Builds data/foods.sqlite from two European tables — ANSES-CIQUAL (France) and CoFID (UK, McCance & Widdowson's,
// Open Government Licence v3.0) — and USDA FoodData Central (SR Legacy + Foundation) for what they lack.
// Only name + kcal/protein/fat/carbs/fiber per 100 g are kept. Carbs are stored NET of fiber
// (EU label convention); USDA reports carbs including fiber, CIQUAL and CoFID already exclude it.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const RAW = join(ROOT, "data", "raw");
const OUT = join(ROOT, "data", "foods.sqlite");

const SOURCES = {
  usdaSr: {
    dir: "usda-sr",
    urls: ["https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip"],
  },
  usdaFoundation: {
    dir: "usda-foundation",
    urls: ["https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_csv_2025-12-18.zip"],
  },
  ciqual: {
    dir: "ciqual",
    urls: [
      "https://ciqual.anses.fr/cms/sites/default/files/inline-files/XML_2020_07_07.zip",
      // ciqual.anses.fr is sometimes down for maintenance; same file via the Internet Archive
      "https://web.archive.org/web/2024id_/https://ciqual.anses.fr/cms/sites/default/files/inline-files/XML_2020_07_07.zip",
    ],
  },
  // an .xlsx is a zip too
  cofid: {
    dir: "cofid",
    urls: ["https://assets.publishing.service.gov.uk/media/60538b91e90e07527df82ae4/McCance_Widdowsons_Composition_of_Foods_Integrated_Dataset_2021..xlsx"],
  },
};

// USDA categories that are noise for a gym tracker
const USDA_SKIP_CATEGORIES = new Set(["3", "24", "27"]); // baby foods, American Indian/Alaska Native, QC materials

type Row = { id: string; source: string; name: string; name_fr: string | null; kcal: number; protein: number; fat: number; carbs: number; fiber: number };

async function fetchSource(src: { dir: string; urls: string[] }): Promise<string> {
  const dir = join(RAW, src.dir);
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, src.urls[0].endsWith(".xlsx") ? "source.xlsx" : "source.zip");
  if (!existsSync(zip)) {
    let ok = false;
    for (const url of src.urls) {
      console.log(`  downloading ${url}`);
      const res = await fetch(url);
      const buf = new Uint8Array(await res.arrayBuffer());
      // a zip starts with "PK"; maintenance pages come back as HTML
      if (res.ok && buf[0] === 0x50 && buf[1] === 0x4b) {
        await Bun.write(zip, buf);
        ok = true;
        break;
      }
      console.log(`  got HTTP ${res.status}, not a zip — trying next mirror`);
    }
    if (!ok) throw new Error(`could not download ${src.dir}`);
  }
  const extracted = join(dir, "extracted");
  if (!existsSync(extracted)) {
    const p = Bun.spawnSync(["unzip", "-oq", zip, "-d", extracted]);
    if (p.exitCode !== 0) {
      rmSync(extracted, { recursive: true, force: true });
      throw new Error(`unzip failed for ${zip}: ${p.stderr.toString()}`);
    }
  }
  return extracted;
}

function findFile(dir: string, name: string): string {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name === name) return join(entry.parentPath, entry.name);
  }
  throw new Error(`${name} not found under ${dir}`);
}

// Minimal RFC 4180 parser: quoted fields, doubled quotes, newlines inside quotes.
function* parseCsv(text: string): Generator<string[]> {
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      yield row;
      row = [];
    } else field += c;
  }
  if (field || row.length) { row.push(field); yield row; }
}

async function readCsv(path: string): Promise<Record<string, string>[]> {
  const rows = parseCsv(await Bun.file(path).text());
  const header = rows.next().value as string[];
  const out: Record<string, string>[] = [];
  for (const r of rows) {
    if (r.length < header.length) continue;
    const o: Record<string, string> = {};
    header.forEach((h, i) => (o[h] = r[i]));
    out.push(o);
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

async function loadUsda(dir: string, source: "usda", onlyIds?: Set<string>): Promise<Row[]> {
  const foods = (await readCsv(findFile(dir, "food.csv"))).filter(
    (f) => (!onlyIds || onlyIds.has(f.fdc_id)) && !USDA_SKIP_CATEGORIES.has(f.food_category_id),
  );
  const wanted = new Set(foods.map((f) => f.fdc_id));
  const nutr = new Map<string, Map<string, number>>();
  for (const n of await readCsv(findFile(dir, "food_nutrient.csv"))) {
    if (!wanted.has(n.fdc_id) || n.amount === "") continue;
    let m = nutr.get(n.fdc_id);
    if (!m) nutr.set(n.fdc_id, (m = new Map()));
    m.set(n.nutrient_id, Number(n.amount));
  }
  const rows: Row[] = [];
  for (const f of foods) {
    const m = nutr.get(f.fdc_id);
    if (!m) continue;
    // 1008 = Energy; Foundation foods often only have Atwater specific (2048) / general (2047)
    const kcal = m.get("1008") ?? m.get("2048") ?? m.get("2047");
    const protein = m.get("1003");
    if (kcal === undefined || protein === undefined) continue;
    const fat = m.get("1004") ?? 0;
    const fiber = m.get("1079") ?? 0;
    const carbsTotal = m.get("1005") ?? m.get("1050") ?? 0; // by difference, else by summation
    rows.push({
      id: `${source}:${f.fdc_id}`, source, name_fr: null,
      // boilerplate that only makes names longer and hurts search ranking
      name: f.description.replace(/\s*\(Includes foods for USDA's Food Distribution Program\)/i, ""),
      kcal: round(kcal), protein: round(protein), fat: round(fat),
      carbs: round(Math.max(0, carbsTotal - fiber)), fiber: round(fiber),
    });
  }
  return rows;
}

const decodeEntities = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// CIQUAL values: "12,5", "traces", "< 0,5", "-"
function ciqualValue(raw: string): number | undefined {
  const s = raw.trim().replace(",", ".");
  if (s === "" || s === "-") return undefined;
  if (s.toLowerCase() === "traces") return 0;
  if (s.startsWith("<")) return Number(s.slice(1).trim()) / 2;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * CIQUAL's English names are translations, and one of them is a trap: "fresh cream cheese" is French fromage blanc —
 * a quark-like fresh cheese (≈50–150 kcal), not a cream cheese like Philadelphia (≈250–340 kcal). A search for
 * "cream cheese" found it first once European entries were preferred, so it is named for what it is.
 */
const ciqualName = (en: string, fr: string) =>
  /^fromage (blanc|frais)/i.test(fr) ? en.replace(/^fresh cream cheese/i, "Fromage blanc (quark)").replace(/fresh cream cheese/gi, "fromage blanc (quark)") : en;

async function loadCiqual(dir: string): Promise<Row[]> {
  const decoder = new TextDecoder("windows-1252");
  const read = async (name: string) => decoder.decode(await Bun.file(findFile(dir, name)).arrayBuffer());
  const CONST = { kcal: "328", protein: "25000", carbs: "31000", fat: "40000", fiber: "34100" };
  const wantedConst = new Set(Object.values(CONST));

  const compo = new Map<string, Map<string, number>>();
  const compoRe = /<alim_code>\s*(\d+)\s*<\/alim_code>\s*<const_code>\s*(\d+)\s*<\/const_code>\s*<teneur>([^<]*)<\/teneur>/g;
  for (const m of (await read("compo_2020_07_07.xml")).matchAll(compoRe)) {
    if (!wantedConst.has(m[2])) continue;
    const v = ciqualValue(m[3]);
    if (v === undefined) continue;
    let c = compo.get(m[1]);
    if (!c) compo.set(m[1], (c = new Map()));
    c.set(m[2], v);
  }

  const rows: Row[] = [];
  const tag = (block: string, t: string) => decodeEntities(block.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1]?.trim() ?? "");
  for (const m of (await read("alim_2020_07_07.xml")).matchAll(/<ALIM>([\s\S]*?)<\/ALIM>/g)) {
    const code = tag(m[1], "alim_code");
    const c = compo.get(code);
    const kcal = c?.get(CONST.kcal);
    const protein = c?.get(CONST.protein);
    if (!c || kcal === undefined || protein === undefined) continue;
    rows.push({
      id: `ciqual:${code}`, source: "ciqual", name: ciqualName(tag(m[1], "alim_nom_eng"), tag(m[1], "alim_nom_fr")), name_fr: tag(m[1], "alim_nom_fr"),
      kcal: round(kcal), protein: round(protein), fat: round(c.get(CONST.fat) ?? 0),
      carbs: round(c.get(CONST.carbs) ?? 0), fiber: round(c.get(CONST.fiber) ?? 0),
    });
  }
  return rows;
}

/** Rows of one worksheet of an unpacked .xlsx, cells by column letter. Enough for CoFID: shared and inline strings. */
async function readSheet(dir: string, sheetName: string): Promise<Record<string, string>[]> {
  const xml = (name: string) => Bun.file(join(dir, "xl", name)).text();
  const strings = [...(await xml("sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decodeEntities([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const rid = (await xml("workbook.xml")).match(new RegExp(`<sheet name="${sheetName.replace(/[.()]/g, "\\$&")}"[^>]*r:id="(\\w+)"`))?.[1];
  const target = (await xml("_rels/workbook.xml.rels")).match(new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`))?.[1];
  if (!rid || !target) throw new Error(`sheet ${sheetName} not found`);
  const rows: Record<string, string>[] = [];
  for (const r of (await xml(target.replace(/^\/?xl\//, ""))).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: Record<string, string> = {};
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = c[3] ?? "";
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      if (/t="s"/.test(c[2]) && v !== undefined) row[c[1]] = strings[Number(v)];
      else if (/t="inlineStr"/.test(c[2])) row[c[1]] = decodeEntities([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
      else if (v !== undefined) row[c[1]] = decodeEntities(v);
    }
    rows.push(row);
  }
  return rows;
}

// CoFID values: "12.5", "Tr" (trace), "N" (not measured), "" (none)
function cofidValue(raw: string | undefined): number | undefined {
  const s = (raw ?? "").trim();
  if (s === "" || s === "N") return undefined;
  if (s === "Tr") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

const GRAINS = /^(buckwheat|rice|oats?|oatmeal|porridge oats|pasta|noodles|spaghetti|macaroni|couscous|bulgur|bulgar|quinoa|barley|pearl barley|millet|semolina|polenta|lentils|beans|chick ?peas|split peas|peas, dried)\b/i;
const STATE_WORD = /\b(raw|dry|dried|uncooked|cooked|boiled|baked|fried|roasted|toasted|stewed|steamed|microwaved|canned|grilled|instant|flour)\b/i;

/**
 * CoFID names leave out the state of grains as sold ("Buckwheat, groats" is dry, 364 kcal), and the model then takes
 * them for cooked; say "dry". CoFID also calls Philadelphia-type cheese "Cheese, spreadable, …, soft, white":
 * say "cream cheese" too, so a search finds it.
 */
function cofidName(name: string, kcal: number): string {
  if (/^Cheese, spreadable,.*soft.*white/i.test(name)) return `${name} (cream cheese type)`;
  if (GRAINS.test(name) && !STATE_WORD.test(name) && kcal >= 300) return `${name}, dry`;
  return name;
}

async function loadCofid(dir: string): Promise<Row[]> {
  const sheet = await readSheet(dir, "1.3 Proximates");
  const header = sheet[0];
  const col = (title: string) => {
    const c = Object.keys(header).find((k) => header[k] === title);
    if (!c) throw new Error(`CoFID column "${title}" not found`);
    return c;
  };
  const C = {
    code: col("Food Code"), name: col("Food Name"), protein: col("Protein (g)"), fat: col("Fat (g)"),
    // available carbohydrate: fiber is not in it
    carbs: col("Carbohydrate (g)"), kcal: col("Energy (kcal) (kcal)"), aoac: col("AOAC fibre (g)"), nsp: col("NSP (g)"),
  };
  const rows: Row[] = [];
  for (const r of sheet.slice(3)) {
    const kcal = cofidValue(r[C.kcal]);
    const protein = cofidValue(r[C.protein]);
    if (!r[C.code] || !r[C.name] || kcal === undefined || protein === undefined) continue;
    rows.push({
      id: `cofid:${r[C.code]}`, source: "cofid", name: cofidName(r[C.name].trim(), kcal), name_fr: null,
      kcal: round(kcal), protein: round(protein), fat: round(cofidValue(r[C.fat]) ?? 0),
      carbs: round(cofidValue(r[C.carbs]) ?? 0), fiber: round(cofidValue(r[C.aoac]) ?? cofidValue(r[C.nsp]) ?? 0),
    });
  }
  return rows;
}

async function main() {
  console.log("USDA SR Legacy");
  const sr = await loadUsda(await fetchSource(SOURCES.usdaSr), "usda");
  console.log(`  ${sr.length} foods`);

  console.log("USDA Foundation");
  const fDir = await fetchSource(SOURCES.usdaFoundation);
  const foundationIds = new Set((await readCsv(findFile(fDir, "foundation_food.csv"))).map((r) => r.fdc_id));
  const foundation = await loadUsda(fDir, "usda", foundationIds);
  console.log(`  ${foundation.length} foods`);

  console.log("CIQUAL");
  const ciqual = await loadCiqual(await fetchSource(SOURCES.ciqual));
  console.log(`  ${ciqual.length} foods`);

  console.log("CoFID");
  const cofid = await loadCofid(await fetchSource(SOURCES.cofid));
  console.log(`  ${cofid.length} foods`);

  rmSync(OUT, { force: true });
  const db = new Database(OUT);
  db.exec(`
    CREATE TABLE foods (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, name TEXT NOT NULL, name_fr TEXT,
      kcal REAL NOT NULL, protein REAL NOT NULL, fat REAL NOT NULL, carbs REAL NOT NULL, fiber REAL NOT NULL
    );
    CREATE VIRTUAL TABLE foods_fts USING fts5(name, content='foods', content_rowid='rowid', tokenize='porter unicode61');
    CREATE TABLE food_meta (built_at TEXT NOT NULL);
  `);
  // the bot's own database keeps a copy of the foods and refreshes it when this changes
  db.run("INSERT INTO food_meta VALUES (?)", [new Date().toISOString()]);
  const insert = db.prepare(
    "INSERT OR REPLACE INTO foods VALUES ($id, $source, $name, $name_fr, $kcal, $protein, $fat, $carbs, $fiber)",
  );
  db.transaction((rows: Row[]) => {
    for (const r of rows) insert.run(Object.fromEntries(Object.entries(r).map(([k, v]) => [`$${k}`, v])) as never);
  })([...sr, ...foundation, ...ciqual, ...cofid]);
  db.exec("INSERT INTO foods_fts(rowid, name) SELECT rowid, name FROM foods; VACUUM;");
  const { n } = db.query("SELECT count(*) AS n FROM foods").get() as { n: number };
  const bySource = db.query("SELECT source, count(*) AS n FROM foods GROUP BY source").all() as { source: string; n: number }[];
  db.close();
  console.log(`\n${OUT}: ${n} foods (${bySource.map((s) => `${s.source} ${s.n}`).join(", ")}), ${(Bun.file(OUT).size / 1e6).toFixed(1)} MB`);
}

await main();
