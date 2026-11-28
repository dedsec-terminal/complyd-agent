#!/usr/bin/env node
// complyd agent (single-file build). Source: agent/complyd.js

// agent/complyd.js
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// core/version.js
var RANK = {
  dev: 0,
  snapshot: 0.5,
  alpha: 1,
  a: 1,
  beta: 2,
  b: 2,
  milestone: 3,
  m: 3,
  rc: 4,
  c: 4,
  cr: 4,
  pre: 4,
  preview: 4,
  release: 6,
  final: 6,
  ga: 6,
  post: 7,
  rev: 7,
  r: 7,
  sp: 7
};
var RELEASE = 6;
var UNKNOWN_PRE = 1.5;
function normalizeVersion(input) {
  if (input === void 0 || input === null) return "";
  let v = String(input).trim();
  v = v.replace(/^[=\s]+/, "");
  v = v.replace(/^v(?=\d)/i, "");
  return v;
}
function splitIdentifiers(text) {
  const out = [];
  for (const part of text.split(/[.\-_+]+/).filter(Boolean)) {
    const pieces = part.match(/\d+|[a-z]+/gi) || [];
    for (const p of pieces) out.push(/^\d+$/.test(p) ? Number(p) : p.toLowerCase());
  }
  return out;
}
function parseVersion(input) {
  let v = normalizeVersion(input).toLowerCase();
  let epoch = 0;
  const epochMatch = v.match(/^(\d+)!(.*)$/);
  if (epochMatch) {
    epoch = Number(epochMatch[1]);
    v = epochMatch[2];
  }
  v = v.replace(/\+.*$/, "");
  const m = v.match(/^(\d+(?:\.\d+)*)(.*)$/);
  if (!m) return { epoch, release: [], qualifiers: splitIdentifiers(v), raw: input };
  const release = m[1].split(".").map(Number);
  const qualifiers = splitIdentifiers(m[2] || "");
  return { epoch, release, qualifiers, raw: input };
}
function qualifierGroups(qualifiers) {
  if (qualifiers.length === 0) return [[RELEASE, 0]];
  const groups = [];
  let i = 0;
  while (i < qualifiers.length) {
    const q = qualifiers[i];
    if (typeof q === "number") {
      groups.push([UNKNOWN_PRE, q]);
      i += 1;
      continue;
    }
    const rank = Object.prototype.hasOwnProperty.call(RANK, q) ? RANK[q] : UNKNOWN_PRE;
    const next = qualifiers[i + 1];
    if (typeof next === "number") {
      groups.push([rank, next, q]);
      i += 2;
    } else {
      groups.push([rank, 0, q]);
      i += 1;
    }
  }
  return groups;
}
function compareVersions(a, b) {
  const pa = typeof a === "object" ? a : parseVersion(a);
  const pb = typeof b === "object" ? b : parseVersion(b);
  if (pa.epoch !== pb.epoch) return pa.epoch < pb.epoch ? -1 : 1;
  const len = Math.max(pa.release.length, pb.release.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.release[i] ?? 0;
    const y = pb.release[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  const ga = qualifierGroups(pa.qualifiers);
  const gb = qualifierGroups(pb.qualifiers);
  const glen = Math.max(ga.length, gb.length);
  for (let i = 0; i < glen; i += 1) {
    const x = ga[i] ?? [RELEASE, 0];
    const y = gb[i] ?? [RELEASE, 0];
    if (x[0] !== y[0]) return x[0] < y[0] ? -1 : 1;
    if (x[0] === UNKNOWN_PRE && x[2] !== y[2] && x[2] && y[2]) return x[2] < y[2] ? -1 : 1;
    if (x[1] !== y[1]) return x[1] < y[1] ? -1 : 1;
  }
  return 0;
}
function majorOf(input) {
  return parseVersion(input).release[0] ?? 0;
}

// core/manifests.js
var SUPPORTED_MANIFESTS = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "package.json",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "pom.xml"
];
function pkg(ecosystem, name, version, extra = {}) {
  return { ecosystem, name, version: normalizeVersion(version), resolved: true, direct: false, dev: false, ...extra };
}
function lowerBound(range) {
  const m = String(range).match(/\d+(?:\.\d+)*(?:[-.]?[0-9A-Za-z.]+)?/);
  return m ? m[0] : "";
}
function parsePackageJson(text, manifest = "package.json") {
  const json = JSON.parse(text);
  const out = [];
  const sections = [
    ["dependencies", false],
    ["optionalDependencies", false],
    ["devDependencies", true]
  ];
  for (const [section, dev] of sections) {
    for (const [name, spec] of Object.entries(json[section] || {})) {
      const s = String(spec).trim();
      if (/^(file:|link:|workspace:|git|github:|https?:|\.|\/)/.test(s) || s === "*" || s === "latest" || s === "") continue;
      const aliased = s.match(/^npm:(@?[^@]+)@(.+)$/);
      const realName = aliased ? aliased[1] : name;
      const range = aliased ? aliased[2] : s;
      const exact = /^=?v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(range);
      const version = exact ? range : lowerBound(range);
      if (!version) continue;
      out.push(pkg("npm", realName, version, { resolved: exact, direct: true, dev, manifest }));
    }
  }
  return dedupe(out);
}
function parsePackageLock(text, manifest = "package-lock.json") {
  const json = JSON.parse(text);
  const out = [];
  if (json.packages && typeof json.packages === "object") {
    const root = json.packages[""] || {};
    const directNames = /* @__PURE__ */ new Set([
      ...Object.keys(root.dependencies || {}),
      ...Object.keys(root.devDependencies || {}),
      ...Object.keys(root.optionalDependencies || {})
    ]);
    for (const [path2, meta] of Object.entries(json.packages)) {
      if (!path2 || !meta?.version || meta.link) continue;
      if (!path2.includes("node_modules/")) continue;
      const name = meta.name || path2.slice(path2.lastIndexOf("node_modules/") + "node_modules/".length);
      const topLevel = path2 === `node_modules/${name}`;
      out.push(pkg("npm", name, meta.version, { direct: topLevel && directNames.has(name), dev: Boolean(meta.dev), manifest }));
    }
    return dedupe(out);
  }
  const walk = (deps, depth) => {
    for (const [name, meta] of Object.entries(deps || {})) {
      if (meta?.version && !String(meta.version).startsWith("file:")) {
        out.push(pkg("npm", name, meta.version, { direct: depth === 0, dev: Boolean(meta.dev), manifest }));
      }
      walk(meta?.dependencies, depth + 1);
    }
  };
  walk(json.dependencies, 0);
  return dedupe(out);
}
var PEP508 = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(\(?\s*(?:===|==|~=|!=|<=|>=|<|>)[^;]*)?/;
function parseRequirementSpec(line, manifest, dev = false) {
  const m = line.match(PEP508);
  if (!m) return null;
  const name = m[1];
  const spec = (m[2] || "").replace(/[()\s]/g, "");
  if (!spec) return null;
  const exact = spec.match(/^={2,3}([^,]+)$/);
  if (exact && !exact[1].includes("*")) return pkg("PyPI", name, exact[1], { resolved: true, direct: true, dev, manifest });
  const lower = spec.match(/(?:>=|~=|==)([^,]+)/);
  if (!lower) return null;
  return pkg("PyPI", name, lower[1].replace(/\.\*$/, ""), { resolved: false, direct: true, dev, manifest });
}
function parseRequirements(text, manifest = "requirements.txt") {
  const out = [];
  const joined = text.replace(/\\\r?\n/g, " ");
  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").replace(/^#.*$/, "").replace(/--hash=\S+/g, "").trim();
    if (!line || line.startsWith("-") || /^[a-z+]+:\/\//i.test(line)) continue;
    const noMarker = line.split(";")[0].trim();
    const p = parseRequirementSpec(noMarker, manifest);
    if (p) out.push(p);
  }
  return dedupe(out);
}
function parseTomlPackageLock(text, manifest) {
  const out = [];
  let name = "";
  let version = "";
  let category = "";
  let source = "";
  const flush = () => {
    if (name && version && !/^(directory|editable|virtual|path)/.test(source)) {
      out.push(pkg("PyPI", name, version, { dev: category === "dev", manifest }));
    }
    name = version = category = source = "";
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "[[package]]") {
      flush();
      continue;
    }
    if (line.startsWith("[") && line !== "[[package]]") {
      if (!line.startsWith("[package.")) flush();
      continue;
    }
    let m;
    if (m = line.match(/^name\s*=\s*"([^"]+)"/)) name = name || m[1];
    else if (m = line.match(/^version\s*=\s*"([^"]+)"/)) version = version || m[1];
    else if (m = line.match(/^category\s*=\s*"([^"]+)"/)) category = m[1];
    else if (m = line.match(/^source\s*=\s*\{\s*(\w+)/)) source = m[1];
  }
  flush();
  return dedupe(out);
}
function parsePipfileLock(text, manifest = "Pipfile.lock") {
  const json = JSON.parse(text);
  const out = [];
  for (const [section, dev] of [["default", false], ["develop", true]]) {
    for (const [name, meta] of Object.entries(json[section] || {})) {
      const v = typeof meta === "string" ? meta : meta?.version;
      const exact = String(v || "").match(/^==(.+)$/);
      if (exact) out.push(pkg("PyPI", name, exact[1], { dev, manifest }));
    }
  }
  return dedupe(out);
}
function parsePyproject(text, manifest = "pyproject.toml") {
  const out = [];
  const block = text.match(/^\[project\][\s\S]*?^dependencies\s*=\s*\[([\s\S]*?)\]/m);
  if (block) {
    for (const m of block[1].matchAll(/["']([^"']+)["']/g)) {
      const p = parseRequirementSpec(m[1].split(";")[0].trim(), manifest);
      if (p) out.push(p);
    }
  }
  return dedupe(out);
}
function parseGoMod(text, manifest = "go.mod") {
  const out = [];
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ")") {
      inBlock = false;
      continue;
    }
    const body = inBlock ? line : line.startsWith("require ") ? line.slice(8).trim() : null;
    if (!body) continue;
    const m = body.match(/^(\S+)\s+(v\S+)(.*)$/);
    if (!m) continue;
    out.push(pkg("Go", m[1], m[2], { direct: !/\/\/\s*indirect/.test(m[3]), manifest }));
  }
  return dedupe(out);
}
function parsePom(text, manifest = "pom.xml") {
  const out = [];
  const props = {};
  const propsBlock = text.match(/<properties>([\s\S]*?)<\/properties>/);
  if (propsBlock) {
    for (const m of propsBlock[1].matchAll(/<([A-Za-z0-9_.-]+)>([^<]*)<\/\1>/g)) props[m[1]] = m[2].trim();
  }
  const projectVersion = (text.replace(/<parent>[\s\S]*?<\/parent>/, "").match(/<version>([^<]+)<\/version>/) || [])[1];
  if (projectVersion) props["project.version"] = projectVersion.trim();
  const resolve = (v) => String(v || "").replace(/\$\{([^}]+)\}/g, (_, k) => props[k] ?? `\${${k}}`).trim();
  const managed = /<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g;
  const body = text.replace(managed, "");
  for (const m of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const get = (tag) => (m[1].match(new RegExp(`<${tag}>([^<]*)</${tag}>`)) || [])[1];
    const group = resolve(get("groupId"));
    const artifact = resolve(get("artifactId"));
    const version = resolve(get("version"));
    const scope = (get("scope") || "compile").trim();
    if (!group || !artifact || !version || version.includes("${") || /[[(,]/.test(version)) continue;
    out.push(pkg("Maven", `${group}:${artifact}`, version, { direct: true, dev: scope === "test", manifest }));
  }
  return dedupe(out);
}
var PARSERS = {
  "package-lock.json": parsePackageLock,
  "npm-shrinkwrap.json": parsePackageLock,
  "package.json": parsePackageJson,
  "poetry.lock": (t, m) => parseTomlPackageLock(t, m),
  "uv.lock": (t, m) => parseTomlPackageLock(t, m),
  "Pipfile.lock": parsePipfileLock,
  "requirements.txt": parseRequirements,
  "pyproject.toml": parsePyproject,
  "go.mod": parseGoMod,
  "pom.xml": parsePom
};
var NPM_LOCKS = ["package-lock.json", "npm-shrinkwrap.json"];
var PY_LOCKS = ["poetry.lock", "uv.lock", "Pipfile.lock"];
function parseProject(files) {
  const names = Object.keys(files).filter((n) => PARSERS[n]);
  const errors = [];
  const run = (name) => {
    try {
      return PARSERS[name](files[name], name);
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
      return [];
    }
  };
  let packages = [];
  const npmLock = NPM_LOCKS.find((n) => names.includes(n));
  if (npmLock) packages.push(...run(npmLock));
  else if (names.includes("package.json")) packages.push(...run("package.json"));
  const pyLock = PY_LOCKS.find((n) => names.includes(n));
  if (pyLock) packages.push(...run(pyLock));
  else {
    if (names.includes("requirements.txt")) packages.push(...run("requirements.txt"));
    if (names.includes("pyproject.toml")) packages.push(...run("pyproject.toml"));
  }
  if (names.includes("go.mod")) packages.push(...run("go.mod"));
  if (names.includes("pom.xml")) packages.push(...run("pom.xml"));
  packages = dedupe(packages);
  return {
    manifests: names,
    ecosystems: [...new Set(packages.map((p) => p.ecosystem))],
    packages,
    errors
  };
}
function dedupe(list) {
  const seen = /* @__PURE__ */ new Map();
  for (const p of list) {
    if (!p.name || !p.version) continue;
    const key = `${p.ecosystem}:${p.name}@${p.version}`;
    const prev = seen.get(key);
    if (!prev) seen.set(key, p);
    else seen.set(key, { ...prev, direct: prev.direct || p.direct, dev: prev.dev && p.dev, resolved: prev.resolved || p.resolved });
  }
  return [...seen.values()].sort((a, b) => `${a.ecosystem}:${a.name}`.localeCompare(`${b.ecosystem}:${b.name}`));
}

// core/cvss.js
var W = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 }
};
function roundUp(value) {
  const intInput = Math.round(value * 1e5);
  if (intInput % 1e4 === 0) return intInput / 1e5;
  return (Math.floor(intInput / 1e4) + 1) / 10;
}
function parseVector(vector) {
  if (typeof vector !== "string") return null;
  const parts = vector.trim().split("/");
  const head = parts.shift() || "";
  const m = head.match(/^CVSS:(\d\.\d)$/);
  if (!m) return null;
  const metrics = {};
  for (const p of parts) {
    const [k, v] = p.split(":");
    if (k && v) metrics[k] = v;
  }
  return { version: m[1], metrics };
}
function scoreCvss3(vector) {
  const parsed = parseVector(vector);
  if (!parsed || !parsed.version.startsWith("3")) return null;
  const { AV, AC, PR, UI, S, C, I, A } = parsed.metrics;
  if (![AV, AC, PR, UI, S, C, I, A].every(Boolean)) return null;
  const changed = S === "C";
  const prWeights = changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 };
  const av = W.AV[AV];
  const ac = W.AC[AC];
  const pr = prWeights[PR];
  const ui = W.UI[UI];
  const c = W.CIA[C];
  const i = W.CIA[I];
  const a = W.CIA[A];
  if ([av, ac, pr, ui, c, i, a].some((x) => x === void 0)) return null;
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
  const exploitability = 8.22 * av * ac * pr * ui;
  if (impact <= 0) return 0;
  const raw = changed ? Math.min(1.08 * (impact + exploitability), 10) : Math.min(impact + exploitability, 10);
  return roundUp(raw);
}
function severityFromScore(score) {
  if (score === null || score === void 0 || Number.isNaN(score)) return null;
  if (score === 0) return "none";
  if (score < 4) return "low";
  if (score < 7) return "medium";
  if (score < 9) return "high";
  return "critical";
}

// core/osv.js
var OSV_API = "https://api.osv.dev/v1";
var BATCH_LIMIT = 1e3;
function normalizePackageName(ecosystem, name) {
  if (ecosystem === "PyPI") return String(name).toLowerCase().replace(/[-_.]+/g, "-");
  return String(name);
}
function packageKey(pkg2) {
  return `${pkg2.ecosystem}:${normalizePackageName(pkg2.ecosystem, pkg2.name)}@${normalizeVersion(pkg2.version)}`;
}
function sameNameAndEcosystem(affected, pkg2) {
  const eco = affected?.package?.ecosystem || "";
  if (eco.split(":")[0].toLowerCase() !== String(pkg2.ecosystem).toLowerCase()) return false;
  return normalizePackageName(pkg2.ecosystem, affected.package.name) === normalizePackageName(pkg2.ecosystem, pkg2.name);
}
function eventVersion(e) {
  return e.introduced ?? e.fixed ?? e.last_affected ?? e.limit;
}
function eventSort(a, b) {
  const va = eventVersion(a);
  const vb = eventVersion(b);
  if (va === "0") return vb === "0" ? 0 : -1;
  if (vb === "0") return 1;
  return compareVersions(va, vb);
}
function rangeAffects(version, events) {
  const sorted = [...events].sort(eventSort);
  let affected = false;
  for (const e of sorted) {
    if (e.introduced !== void 0) {
      if (e.introduced === "0" || compareVersions(version, e.introduced) >= 0) affected = true;
    } else if (e.fixed !== void 0) {
      if (compareVersions(version, e.fixed) >= 0) affected = false;
    } else if (e.last_affected !== void 0) {
      if (compareVersions(version, e.last_affected) > 0) affected = false;
    } else if (e.limit !== void 0) {
      if (compareVersions(version, e.limit) >= 0) affected = false;
    }
  }
  return affected;
}
function isAffected(record, pkg2) {
  const version = normalizeVersion(pkg2.version);
  if (!version) return false;
  for (const entry of record.affected || []) {
    if (!sameNameAndEcosystem(entry, pkg2)) continue;
    if ((entry.versions || []).some((v) => normalizeVersion(v) === version)) return true;
    for (const range of entry.ranges || []) {
      if (range.type !== "SEMVER" && range.type !== "ECOSYSTEM") continue;
      if (rangeAffects(version, range.events || [])) return true;
    }
  }
  return false;
}
function fixedVersionFor(record, pkg2) {
  const version = normalizeVersion(pkg2.version);
  const candidates = [];
  for (const entry of record.affected || []) {
    if (!sameNameAndEcosystem(entry, pkg2)) continue;
    for (const range of entry.ranges || []) {
      if (range.type === "GIT") continue;
      for (const e of range.events || []) {
        if (e.fixed && compareVersions(e.fixed, version) > 0) candidates.push(e.fixed);
      }
    }
  }
  if (candidates.length === 0) return "";
  candidates.sort(compareVersions);
  const sameMajor = candidates.find((v) => majorOf(v) === majorOf(version));
  return sameMajor || candidates[0];
}
var LABELS = { CRITICAL: "critical", HIGH: "high", MODERATE: "medium", MEDIUM: "medium", LOW: "low" };
function isMalicious(record) {
  if (String(record.id).startsWith("MAL-")) return true;
  if (record.database_specific?.["malicious-packages-origins"]) return true;
  return /^(malicious (code|package|version)s? in |embedded malware in |malware in )/i.test(String(record.summary || "").trim());
}
function severityOf(record, pkg2) {
  const entries = [...record.severity || []];
  for (const a of record.affected || []) {
    if (pkg2 && sameNameAndEcosystem(a, pkg2)) entries.push(...a.severity || []);
  }
  const v3 = entries.find((s) => s.type === "CVSS_V3" && parseVector(s.score));
  if (v3) {
    const score = scoreCvss3(v3.score);
    if (score !== null) return { level: severityFromScore(score), score, vector: v3.score, source: "cvss_v3" };
  }
  const label = LABELS[String(record.database_specific?.severity || "").toUpperCase()];
  const v4 = entries.find((s) => s.type === "CVSS_V4");
  if (label) return { level: label, score: null, vector: v4?.score || null, source: "advisory_label" };
  if (isMalicious(record)) return { level: "critical", score: null, vector: null, source: "malicious_package" };
  return { level: "medium", score: null, vector: v4?.score || null, source: "default" };
}
function groupAliases(records) {
  const parent = /* @__PURE__ */ new Map();
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const r of records) {
    union(r.id, r.id);
    for (const alias of r.aliases || []) union(r.id, alias);
  }
  const groups = /* @__PURE__ */ new Map();
  for (const r of records) {
    const root = find(r.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  }
  return [...groups.values()];
}
var ID_PREFERENCE = ["GHSA-", "GO-", "RUSTSEC-", "PYSEC-", "MAL-"];
function summarizeGroup(group, pkg2) {
  const preferred = ID_PREFERENCE.map((p) => group.find((r) => r.id.startsWith(p))).find(Boolean) || group[0];
  const ids = /* @__PURE__ */ new Set();
  for (const r of group) {
    ids.add(r.id);
    for (const a of r.aliases || []) ids.add(a);
  }
  const allIds = [...ids].sort();
  const cves = allIds.filter((id) => id.startsWith("CVE-"));
  const order = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
  let sev = null;
  for (const r of group) {
    const s = severityOf(r, pkg2);
    if (!sev || order[s.level] > order[sev.level] || order[s.level] === order[sev.level] && s.score > (sev.score ?? -1)) sev = s;
  }
  const fixes = group.map((r) => fixedVersionFor(r, pkg2)).filter(Boolean).sort(compareVersions);
  const cwe = /* @__PURE__ */ new Set();
  for (const r of group) for (const c of r.database_specific?.cwe_ids || []) cwe.add(c);
  return {
    advisory_id: preferred.id,
    display_id: cves[0] || preferred.id,
    ids: allIds,
    cves,
    summary: preferred.summary || group.find((r) => r.summary)?.summary || (preferred.details || "").slice(0, 160),
    severity: sev.level,
    cvss_score: sev.score,
    cvss_vector: sev.vector,
    severity_source: sev.source,
    // The highest fixed version across aliases closes every alias.
    fixed_version: fixes.length ? fixes[fixes.length - 1] : "",
    malicious: group.some(isMalicious),
    published: preferred.published || null,
    modified: group.map((r) => r.modified).filter(Boolean).sort().pop() || null,
    cwe_ids: [...cwe],
    references: (preferred.references || []).slice(0, 4).map((r) => r.url),
    url: `https://osv.dev/vulnerability/${preferred.id}`
  };
}
async function postJson(fetchImpl, url, body) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "complyd" },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`OSV ${url} -> HTTP ${res.status}`);
  return res.json();
}
async function queryBatch(packages, { fetchImpl = fetch } = {}) {
  const out = /* @__PURE__ */ new Map();
  for (let i = 0; i < packages.length; i += BATCH_LIMIT) {
    const chunk = packages.slice(i, i + BATCH_LIMIT);
    const json = await postJson(fetchImpl, `${OSV_API}/querybatch`, {
      queries: chunk.map((p) => ({ package: { ecosystem: p.ecosystem, name: p.name }, version: normalizeVersion(p.version) }))
    });
    chunk.forEach((p, idx) => out.set(packageKey(p), (json.results?.[idx]?.vulns || []).map((v) => v.id)));
  }
  return out;
}
async function fetchVuln(id, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${OSV_API}/vulns/${encodeURIComponent(id)}`, { headers: { "user-agent": "complyd" } });
  if (!res.ok) throw new Error(`OSV vuln ${id} -> HTTP ${res.status}`);
  return res.json();
}
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}
async function scanPackages(packages, { fetchImpl = fetch, cache = null, concurrency = 8 } = {}) {
  const errors = [];
  const unique = /* @__PURE__ */ new Map();
  for (const p of packages) if (p.version) unique.set(packageKey(p), p);
  const pkgs = [...unique.values()];
  const idsByKey = /* @__PURE__ */ new Map();
  const toQuery = [];
  for (const p of pkgs) {
    const hit = cache ? await cache.getQuery(packageKey(p)) : null;
    if (hit) idsByKey.set(packageKey(p), hit);
    else toQuery.push(p);
  }
  if (toQuery.length) {
    const fresh = await queryBatch(toQuery, { fetchImpl });
    for (const [k, ids] of fresh) {
      idsByKey.set(k, ids);
      if (cache) await cache.setQuery(k, ids);
    }
  }
  const allIds = [...new Set([...idsByKey.values()].flat())];
  const records = /* @__PURE__ */ new Map();
  await mapLimit(allIds, concurrency, async (id) => {
    try {
      let rec = cache ? await cache.getVuln(id) : null;
      if (!rec) {
        rec = await fetchVuln(id, { fetchImpl });
        if (cache) await cache.setVuln(id, rec);
      }
      records.set(id, rec);
    } catch (e) {
      errors.push(`${id}: ${e.message}`);
    }
  });
  const findings = [];
  for (const p of pkgs) {
    const recs = (idsByKey.get(packageKey(p)) || []).map((id) => records.get(id)).filter(Boolean).filter((r) => !r.withdrawn).filter((r) => isAffected(r, p));
    for (const group of groupAliases(recs)) {
      findings.push({ package: { ecosystem: p.ecosystem, name: p.name, version: normalizeVersion(p.version) }, ...summarizeGroup(group, p) });
    }
  }
  return { findings, scanned: pkgs.length, advisories_snapshot_at: (/* @__PURE__ */ new Date()).toISOString(), errors };
}

// core/intel.js
var KEV_URLS = [
  "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
  "https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json"
];
var EPSS_URL = "https://api.first.org/data/v1/epss";
async function fetchKev({ fetchImpl = fetch } = {}) {
  let lastError;
  for (const url of KEV_URLS) {
    try {
      const res = await fetchImpl(url, { headers: { "user-agent": "complyd" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const map = {};
      for (const v of json.vulnerabilities || []) {
        map[v.cveID] = {
          date_added: v.dateAdded,
          due_date: v.dueDate,
          name: v.vulnerabilityName,
          ransomware: v.knownRansomwareCampaignUse === "Known",
          required_action: v.requiredAction
        };
      }
      return { catalog_version: json.catalogVersion, released: json.dateReleased, count: Object.keys(map).length, entries: map };
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`KEV catalog unavailable: ${lastError?.message}`);
}
async function fetchEpss(cves, { fetchImpl = fetch } = {}) {
  const out = {};
  const list = [...new Set(cves)].filter((c) => /^CVE-\d{4}-\d+$/.test(c));
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const res = await fetchImpl(`${EPSS_URL}?cve=${chunk.join(",")}`, { headers: { "user-agent": "complyd" } });
    if (!res.ok) throw new Error(`EPSS HTTP ${res.status}`);
    const json = await res.json();
    for (const row of json.data || []) out[row.cve] = { score: Number(row.epss), percentile: Number(row.percentile), date: row.date };
  }
  return out;
}
function applyIntel(findings, { kev = {}, epss = {} } = {}) {
  return findings.map((f) => {
    const cves = f.cves || [];
    const kevHit = cves.map((c) => kev[c] && { cve: c, ...kev[c] }).find(Boolean) || null;
    const epssBest = cves.map((c) => epss[c] && { cve: c, ...epss[c] }).filter(Boolean).sort((a, b) => b.score - a.score)[0] || null;
    return { ...f, kev: kevHit, epss: epssBest };
  });
}

// core/policy.js
var SEVERITIES = ["critical", "high", "medium", "low"];
var BASE = {
  version: 1,
  timelines: {
    // Days from the ORIGINAL discovery date, never from the CVE publish date.
    critical: 30,
    high: 30,
    medium: 90,
    low: 180
  },
  kev: {
    // Organizational policy. BOD 22-01 binds federal agencies; CSPs commonly adopt it.
    enabled: true,
    days: 14,
    // When true, the CISA catalog due date also applies (earliest wins). An old catalog
    // date makes a newly discovered KEV overdue on arrival, which is shown explicitly.
    use_catalog_due_date: false
  },
  due_soon_days: 7,
  gate: {
    fail_on_severity: ["critical"],
    fail_on_kev: true,
    fail_on_malicious: true,
    fail_on_overdue: true,
    count_unresolved_versions: true
  },
  exceptions: {
    max_days: 90,
    require_justification: true,
    require_distinct_approver: true,
    // KEV and malicious findings cannot be risk-accepted through self-service.
    blocked_for_kev: true,
    blocked_for_malicious: true
  },
  monitoring: {
    heartbeat_stale_minutes: 15,
    inventory_stale_hours: 24,
    advisory_snapshot_max_age_hours: 24
  }
};
var PRESETS = {
  "fedramp-legacy": {
    id: "fedramp-legacy",
    name: "FedRAMP legacy ConMon timeframes",
    description: "High (incl. CVSS critical) 30 days, Moderate 90 days, Low 180 days from discovery, as in the legacy FedRAMP ConMon strategy. FedRAMP's newer Vulnerability Detection and Response rules use impact/reachability-based windows instead; this preset does not implement those.",
    ...BASE
  },
  soc2: {
    id: "soc2",
    name: "SOC 2 typical internal SLA",
    description: "SOC 2 does not prescribe timelines; auditors test against the organization's own policy. These are common internal targets.",
    ...BASE,
    timelines: { critical: 15, high: 30, medium: 60, low: 120 }
  },
  strict: {
    id: "strict",
    name: "Strict (internet-facing production)",
    description: "Aggressive internal targets for exposed services. High gates fail the build too.",
    ...BASE,
    timelines: { critical: 7, high: 14, medium: 30, low: 90 },
    kev: { ...BASE.kev, days: 7 },
    gate: { ...BASE.gate, fail_on_severity: ["critical", "high"] }
  }
};
var DEFAULT_POLICY_ID = "fedramp-legacy";
function isPlainObject(x) {
  return x && typeof x === "object" && !Array.isArray(x);
}
function deepMerge(base, over) {
  if (!isPlainObject(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isPlainObject(v) && isPlainObject(base[k]) ? deepMerge(base[k], v) : v;
  return out;
}
function resolvePolicy(input) {
  let policy;
  if (!input) policy = PRESETS[DEFAULT_POLICY_ID];
  else if (typeof input === "string") {
    if (!PRESETS[input]) throw new Error(`unknown policy preset "${input}" (expected one of ${Object.keys(PRESETS).join(", ")})`);
    policy = PRESETS[input];
  } else {
    const base = PRESETS[input.extends || DEFAULT_POLICY_ID];
    if (!base) throw new Error(`unknown policy preset "${input.extends}"`);
    policy = deepMerge(base, input);
    policy.id = input.id || `${base.id}+custom`;
  }
  const errors = validatePolicy(policy);
  if (errors.length) throw new Error(`invalid policy: ${errors.join("; ")}`);
  return policy;
}
function validatePolicy(p) {
  const errors = [];
  for (const s of SEVERITIES) {
    const d = p?.timelines?.[s];
    if (!Number.isInteger(d) || d < 1 || d > 3650) errors.push(`timelines.${s} must be an integer number of days (1-3650)`);
  }
  if (!Number.isInteger(p?.kev?.days) || p.kev.days < 1) errors.push("kev.days must be a positive integer");
  if (!Array.isArray(p?.gate?.fail_on_severity) || p.gate.fail_on_severity.some((s) => !SEVERITIES.includes(s)))
    errors.push("gate.fail_on_severity must list severities");
  if (!Number.isInteger(p?.exceptions?.max_days) || p.exceptions.max_days < 1) errors.push("exceptions.max_days must be a positive integer");
  return errors;
}
var DAY = 864e5;
function dueDate(finding, policy) {
  const discovered = new Date(finding.first_seen).getTime();
  const sev = SEVERITIES.includes(finding.severity) ? finding.severity : "medium";
  let due = discovered + policy.timelines[sev] * DAY;
  let basis = `${sev} timeline (${policy.timelines[sev]}d)`;
  if (finding.kev && policy.kev.enabled) {
    const kevDue = discovered + policy.kev.days * DAY;
    if (kevDue < due) {
      due = kevDue;
      basis = `KEV policy (${policy.kev.days}d)`;
    }
    if (policy.kev.use_catalog_due_date && finding.kev.due_date) {
      const cat = (/* @__PURE__ */ new Date(`${finding.kev.due_date}T23:59:59Z`)).getTime();
      if (cat < due) {
        due = cat;
        basis = "CISA KEV catalog due date";
      }
    }
  }
  return { due_at: new Date(due).toISOString(), basis };
}
function slaStatus(finding, policy, now = Date.now()) {
  const t = typeof now === "number" ? now : new Date(now).getTime();
  const { due_at, basis } = dueDate(finding, policy);
  const dueMs = new Date(due_at).getTime();
  if (finding.status === "resolved") {
    const resolvedMs = new Date(finding.resolved_at).getTime();
    return { due_at, basis, state: resolvedMs <= dueMs ? "met" : "missed", days_remaining: null };
  }
  const exception = activeException(finding, t);
  if (exception && exception.type !== "operational_requirement") {
    return { due_at, basis, state: "excepted", days_remaining: Math.ceil((dueMs - t) / DAY) };
  }
  const days = Math.ceil((dueMs - t) / DAY);
  const state = t > dueMs ? "overdue" : days <= policy.due_soon_days ? "due_soon" : "on_track";
  return { due_at, basis, state, days_remaining: days };
}
function activeException(finding, now = Date.now()) {
  const e = finding.exception;
  if (!e || !e.approved_by) return null;
  if (e.expires_at && new Date(e.expires_at).getTime() < now) return null;
  return e;
}
function evaluateGate(findings, policy, now = Date.now()) {
  const violations = [];
  for (const f of findings) {
    if (f.status === "resolved") continue;
    const ex = activeException(f, now);
    if (ex?.type === "false_positive") continue;
    if (!policy.gate.count_unresolved_versions && f.package?.resolved === false) continue;
    const id = `${f.display_id} in ${f.package.name}@${f.package.version}`;
    const excepted = ex && ex.type === "risk_acceptance";
    if (policy.gate.fail_on_malicious && f.malicious) violations.push({ rule: "malicious_package", finding: f.id, message: `${id}: known malicious package` });
    if (policy.gate.fail_on_kev && f.kev) violations.push({ rule: "kev", finding: f.id, message: `${id}: listed in CISA KEV` });
    if (excepted) continue;
    if (policy.gate.fail_on_severity.includes(f.severity))
      violations.push({ rule: "severity", finding: f.id, message: `${id}: ${f.severity} severity` });
    if (policy.gate.fail_on_overdue && slaStatus(f, policy, now).state === "overdue")
      violations.push({ rule: "overdue", finding: f.id, message: `${id}: past remediation due date` });
  }
  return { pass: violations.length === 0, violations };
}

// core/controls.js
function controlsForFinding(f) {
  const out = {
    "nist-800-53": ["RA-5", "SI-2"],
    fedramp: ["RA-5", "SI-2"],
    soc2: ["CC7.1"],
    iso27001: ["A.8.8"]
  };
  if (f.kev) {
    out["nist-800-53"].push("SI-5");
    out.fedramp.push("SI-5");
    out.soc2.push("CC3.2");
    out.iso27001.push("A.5.7");
  }
  if (f.malicious) {
    out["nist-800-53"].push("SI-3");
    out.fedramp.push("SI-3");
    out.soc2.push("CC6.8");
    out.iso27001.push("A.8.7");
  }
  return out;
}

// core/compliance.js
var SEV_ORDER = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
var HOUR = 36e5;
var DAY2 = 24 * HOUR;
function priorityOf(f) {
  if (f.kev || f.malicious) return "P1";
  if (f.severity === "critical" && (f.epss?.percentile ?? 0) >= 0.9) return "P1";
  if (f.severity === "critical" || f.severity === "high") return "P2";
  if (f.severity === "medium") return "P3";
  return "P4";
}
function enrichFinding(f, policy, now) {
  return {
    ...f,
    sla: slaStatus(f, policy, now),
    priority: priorityOf(f),
    controls: controlsForFinding(f),
    exception_active: Boolean(activeException(f, now))
  };
}
function sortFindings(list) {
  const pr = { P1: 0, P2: 1, P3: 2, P4: 3 };
  return [...list].sort(
    (a, b) => (a.status === "resolved") - (b.status === "resolved") || pr[a.priority] - pr[b.priority] || SEV_ORDER[b.severity] - SEV_ORDER[a.severity] || (b.epss?.score ?? 0) - (a.epss?.score ?? 0) || String(a.display_id).localeCompare(String(b.display_id))
  );
}

// core/reports.js
var TOOL = { name: "complyd", version: "1.1.1", uri: "https://github.com/dedsec-terminal/complyd" };

// agent/complyd.js
var VERSION = TOOL.version;
var DEFAULT_CLOUD = process.env.COMPLYD_CLOUD || "https://complyd-ded.vercel.app";
var HOME = process.env.COMPLYD_HOME || (process.platform === "win32" && process.env.APPDATA ? path.join(process.env.APPDATA, "complyd") : path.join(os.homedir(), ".complyd"));
var CONFIG = path.join(HOME, "config.json");
var IGNORE = /* @__PURE__ */ new Set(["node_modules", ".git", ".hg", "dist", "build", "out", ".next", ".nuxt", "coverage", ".venv", "venv", "env", "__pycache__", ".tox", "target", "vendor", ".terraform", ".cache"]);
var MAX_FILE = 20 * 1024 * 1024;
var tty = process.stdout.isTTY && !process.env.NO_COLOR;
var paint = (code) => (s) => tty ? `\x1B[${code}m${s}\x1B[0m` : String(s);
var [red, green, yellow, dim, bold] = ["31", "32", "33", "2", "1"].map(paint);
var sha = (s) => createHash("sha256").update(s).digest("hex");
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=");
      if (inline !== void 0) out[k] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}
function discoverProjects(roots, { maxDepth = 6 } = {}) {
  const projects = [];
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = {};
    const readErrors = [];
    for (const e of entries) {
      if (!e.isFile() || !SUPPORTED_MANIFESTS.includes(e.name)) continue;
      try {
        const full = path.join(dir, e.name);
        if (fs.statSync(full).size <= MAX_FILE) files[e.name] = fs.readFileSync(full, "utf8");
        else readErrors.push(`${e.name}: larger than 20 MB, not scanned`);
      } catch (err) {
        readErrors.push(`${e.name}: unreadable (${err.code || err.message})`);
      }
    }
    if (Object.keys(files).length || readErrors.length) {
      const parsed = parseProject(files);
      const errors = [...readErrors, ...parsed.errors];
      if (parsed.packages.length || errors.length) {
        projects.push({ root: dir, root_id: sha(path.resolve(dir).toLowerCase()).slice(0, 32), name: path.basename(dir), manifests: parsed.manifests, packages: parsed.packages, errors });
      }
    }
    if (depth >= maxDepth) return;
    for (const e of entries) if (e.isDirectory() && !IGNORE.has(e.name) && !e.name.startsWith(".")) visit(path.join(dir, e.name), depth + 1);
  };
  for (const r of roots) visit(path.resolve(r), 0);
  return projects;
}
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch {
    return null;
  }
}
function writeConfig(cfg) {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), { mode: 384 });
  try {
    fs.chmodSync(CONFIG, 384);
  } catch {
  }
}
async function api(cloud, token, method, route, body) {
  const res = await fetch(`${cloud.replace(/\/$/, "")}/api${route}`, {
    method,
    headers: { "content-type": "application/json", "user-agent": `complyd-agent/${VERSION}`, ...token ? { authorization: `Bearer ${token}` } : {} },
    body: body ? JSON.stringify(body) : void 0
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}
function checkCloud(cloud) {
  const u = new URL(cloud);
  if (u.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(u.hostname)) {
    throw new Error("refusing to send credentials over plain HTTP to a remote host; use https://");
  }
}
var MAX_BODY = 700 * 1024;
async function upload(cfg, projects) {
  const payload = projects.map((p) => ({ root_id: p.root_id, name: p.name, manifests: p.manifests, packages: p.packages, errors: p.errors, removed: Boolean(p.removed) }));
  const batches = [];
  let cur = [];
  let size = 0;
  for (const item of payload) {
    const n = Buffer.byteLength(JSON.stringify(item));
    if (cur.length && (size + n > MAX_BODY || cur.length >= 20)) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(item);
    size += n;
  }
  if (cur.length) batches.push(cur);
  const results = [];
  const send = async (batch) => {
    try {
      results.push(...(await api(cfg.cloud, cfg.agent_token, "POST", "/agent/inventory", { projects: batch })).results);
    } catch (e) {
      if (/too large|HTTP 413/i.test(e.message) && batch.length > 1) {
        const mid = Math.ceil(batch.length / 2);
        await send(batch.slice(0, mid));
        await send(batch.slice(mid));
      } else throw e;
    }
  };
  for (const b of batches) await send(b);
  return results;
}
function summarize(projects, results) {
  const totals = results.reduce((a, r) => ({ findings: a.findings + (r.findings || 0), resolved: a.resolved + (r.resolved || 0) }), { findings: 0, resolved: 0 });
  const pkgs = projects.reduce((a, p) => a + p.packages.length, 0);
  console.log(`  ${projects.length} project(s), ${pkgs} packages scanned, ${bold(totals.findings)} open finding(s)${totals.resolved ? `, ${green(`${totals.resolved} resolved`)}` : ""}`);
  for (const r of results.filter((x) => x.status !== "complete")) console.log(yellow(`  ! ${r.status}: ${(r.errors || [r.error]).filter(Boolean).join("; ")}`));
}
async function cmdJoin(args) {
  const fleet = String(args._[1] || "").toLowerCase();
  if (!fleet) throw new Error("usage: complyd join <fleet> [--code CODE] [--path DIR] [--label NAME] [--watch]");
  const cloud = String(args.cloud || DEFAULT_CLOUD).replace(/\/$/, "");
  checkCloud(cloud);
  const roots = String(args.path || process.cwd()).split(";").map((r) => path.resolve(r.trim()));
  const projects = discoverProjects(roots);
  console.log(bold(`complyd ${VERSION}`) + dim(` -> ${cloud}`));
  console.log(`  scanning ${roots.join(", ")}: ${projects.length} project(s) found`);
  console.log(dim("  uploads only: package names + versions, folder name, hashed path. Nothing else leaves this machine."));
  if (!projects.length) console.log(yellow("  no supported lockfiles here (package-lock.json, requirements.txt, poetry.lock, uv.lock, Pipfile.lock, go.mod, pom.xml). Use --path to point at your code."));
  const joined = await api(cloud, null, "POST", "/agent/join", {
    fleet,
    join_code: args.code || process.env.COMPLYD_JOIN_CODE || void 0,
    label: args.label || void 0,
    hostname: fleet === "community" ? void 0 : os.hostname(),
    os: process.platform,
    agent_version: VERSION
  });
  const cfg = { cloud, fleet: joined.fleet.slug, machine_id: joined.machine_id, label: joined.label, agent_token: joined.agent_token, roots, dashboard_url: joined.dashboard_url, joined_at: (/* @__PURE__ */ new Date()).toISOString() };
  writeConfig(cfg);
  console.log(green(`  joined "${joined.fleet.name}" as ${joined.label}`));
  if (projects.length) summarize(projects, await upload(cfg, projects));
  console.log(`
  dashboard: ${bold(joined.dashboard_url)}`);
  console.log(dim(`  config saved to ${CONFIG}. Re-scan anytime: complyd sync   (keep watching: complyd sync --watch)`));
  if (args.watch) await watch(cfg, args);
}
async function cmdSync(args) {
  const cfg = readConfig();
  if (!cfg?.agent_token) throw new Error("not joined yet: run `complyd join community` first");
  const projects = discoverProjects(cfg.roots);
  summarize(projects, await upload(cfg, projects));
  console.log(`  dashboard: ${cfg.dashboard_url}`);
  if (args.watch) await watch(cfg, args);
}
async function watch(cfg, args) {
  const minutes = Math.max(5, Number(args.interval || 15));
  const roots = /* @__PURE__ */ new Map();
  const snapshot = () => {
    const projects = discoverProjects(cfg.roots);
    for (const p of projects) roots.set(p.root_id, p.root);
    return projects;
  };
  let last = new Map(snapshot().map((p) => [p.root_id, sha(JSON.stringify(p.packages))]));
  let lastFull = Date.now();
  const FULL_MS = 6 * 36e5;
  console.log(dim(`  watching: heartbeat every minute, rescan every ${minutes} min (Ctrl+C to stop)`));
  setInterval(() => api(cfg.cloud, cfg.agent_token, "POST", "/agent/heartbeat", { agent_version: VERSION }).catch((e) => console.error(yellow(`heartbeat failed: ${e.message}`))), 6e4);
  setInterval(async () => {
    try {
      const projects = snapshot();
      const now = new Map(projects.map((p) => [p.root_id, sha(JSON.stringify(p.packages))]));
      const full = Date.now() - lastFull > FULL_MS;
      const changed = projects.filter((p) => full || last.get(p.root_id) !== now.get(p.root_id) || p.errors.length);
      if (full) lastFull = Date.now();
      for (const id of last.keys()) {
        if (now.has(id)) continue;
        if (!fs.existsSync(roots.get(id) || "")) changed.push({ root_id: id, name: "removed", manifests: [], packages: [], errors: [], removed: true });
        else now.set(id, last.get(id));
      }
      if (changed.length) {
        await upload(cfg, changed);
        console.log(`${(/* @__PURE__ */ new Date()).toISOString()} synced ${changed.length} changed project(s)`);
      }
      last = now;
    } catch (e) {
      console.error(yellow(`sync failed: ${e.message}`));
    }
  }, minutes * 6e4);
  await new Promise(() => {
  });
}
function cmdStatus() {
  const cfg = readConfig();
  if (!cfg) return console.log("Not joined. Run: complyd join community");
  const { agent_token: _t, ...safe } = cfg;
  console.log(JSON.stringify({ ...safe, config: CONFIG }, null, 2));
}
function cmdLeave() {
  if (fs.existsSync(CONFIG)) fs.rmSync(CONFIG);
  console.log("Local config removed. Ask the fleet admin to remove this machine from the dashboard.");
}
async function cmdScan(args) {
  const target = path.resolve(args._[1] || ".");
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error(`scan target is not a directory: ${target}`);
  const policy = args.policy && fs.existsSync(args.policy) ? resolvePolicy(JSON.parse(fs.readFileSync(args.policy, "utf8"))) : resolvePolicy(args.policy || void 0);
  const now = Date.now();
  const projects = discoverProjects([target], { maxDepth: 8 });
  const all = projects.flatMap((p) => p.packages);
  const scan = await scanPackages(all, {});
  const errors = [...scan.errors, ...projects.flatMap((p) => p.errors)];
  const intel = { kev: {}, epss: {} };
  try {
    intel.kev = (await fetchKev()).entries;
  } catch (e) {
    if (policy.gate.fail_on_kev) errors.push(e.message);
  }
  try {
    intel.epss = await fetchEpss(scan.findings.flatMap((f) => f.cves));
  } catch {
  }
  const findings = [];
  for (const p of projects) {
    for (const hit of scan.findings) {
      const pkg2 = p.packages.find((k) => packageKey(k) === packageKey(hit.package));
      if (!pkg2) continue;
      const location = path.relative(target, path.join(p.root, pkg2.manifest || p.manifests[0])).replace(/\\/g, "/");
      findings.push({ ...hit, id: `${location}#${pkg2.name}@${pkg2.version}#${hit.advisory_id}`, status: "open", first_seen: new Date(now).toISOString(), location, package: { ...hit.package, resolved: pkg2.resolved, direct: pkg2.direct, dev: pkg2.dev } });
    }
  }
  const enriched = sortFindings(applyIntel(findings, intel).map((f) => enrichFinding(f, policy, now)));
  const gate = evaluateGate(enriched, policy, now);
  if (errors.length) {
    gate.pass = false;
    gate.violations.unshift({ rule: "scan_incomplete", message: "scan incomplete: failing closed" });
  }
  const report = {
    schema: "complyd.scan/v2",
    generated_at: new Date(now).toISOString(),
    scanner: { name: TOOL.name, version: VERSION },
    policy: { id: policy.id, sha256: sha(JSON.stringify(policy)) },
    scan: { status: errors.length ? "incomplete" : "complete", projects: projects.length, packages: all.length, errors },
    gate,
    findings: enriched.map((f) => ({ id: f.id, advisory: f.display_id, ids: f.ids, severity: f.severity, cvss: f.cvss_score, kev: Boolean(f.kev), malicious: f.malicious, priority: f.priority, package: f.package, location: f.location, fixed_version: f.fixed_version, due_at: f.sla.due_at, controls: f.controls, url: f.url }))
  };
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(report, null, 2));
  if (!args.quiet) {
    for (const f of report.findings.slice(0, 40)) {
      const sev = f.severity === "critical" || f.severity === "high" ? red : f.severity === "medium" ? yellow : dim;
      console.log(`${sev(f.severity.padEnd(8))} ${f.priority} ${bold(f.advisory.padEnd(20))} ${f.package.name}@${f.package.version}${f.fixed_version ? dim(` -> ${f.fixed_version}`) : ""}${f.kev ? red(" KEV") : ""}${f.malicious ? red(" MALICIOUS") : ""}  ${dim(f.location)}`);
    }
    if (report.findings.length > 40) console.log(dim(`... ${report.findings.length - 40} more (use --json)`));
    console.log(`
${all.length} packages, ${report.findings.length} findings, scan ${report.scan.status}`);
    console.log(gate.pass ? green(`gate: PASS (${policy.id})`) : red(`gate: FAIL - ${gate.violations.length} violation(s) (${policy.id})`));
  }
  if (errors.length) process.exitCode = 2;
  else if (!gate.pass && !args["no-fail"]) process.exitCode = 1;
}
function usage() {
  console.log(`complyd ${VERSION} - dependency compliance agent

  complyd join community [--path DIR] [--label NAME] [--watch]
  complyd join <fleet> --code <JOIN_CODE> [--path DIR] [--label NAME] [--watch]
  complyd sync [--watch]          re-scan and upload using the saved config
  complyd status | leave
  complyd scan [DIR] [--policy fedramp-legacy|soc2|strict] [--json out.json] [--no-fail]

  Dashboard: ${DEFAULT_CLOUD}/dashboard
  Exit codes (scan): 0 pass, 1 gate failed, 2 scan incomplete`);
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (args.version || cmd === "version") return console.log(VERSION);
  const commands = { join: cmdJoin, sync: cmdSync, status: cmdStatus, leave: cmdLeave, scan: cmdScan };
  return (commands[cmd] || usage)(args);
}
var self = fileURLToPath(import.meta.url);
var invoked = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : "";
if (true) {
  main().catch((e) => {
    console.error(red(`error: ${e.message}`));
    process.exitCode = 2;
  });
}
export {
  discoverProjects
};
