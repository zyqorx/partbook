#!/usr/bin/env node
/**
 * Validates the curated dataset in data/parts/*.json.
 *
 * The rules exist because the whole point of this catalogue is that a reader can
 * check every number. A spec with a value and no source is a bug, not a warning.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = 'data/parts';
const CATEGORIES = ['motherboards', 'dev-boards', 'modules', 'sensors', 'displays', 'passives'];
const INTERFACES = ['I2C', 'SPI', 'UART', 'USB', 'GPIO', 'PWM', '1-Wire', 'Analog', 'PCIe', 'M.2', 'SATA', 'LAN', 'WiFi'];
const KINDS = ['datasheet', 'vendor', 'distributor'];
const DRIVER_COMPONENTS = ['chipset', 'audio', 'lan', 'wifi', 'bluetooth', 'vga', 'sata', 'usb', 'other'];
const DRIVER_OS = ['win11', 'win10', 'win8', 'win7'];

const errors = [];
const warnings = [];
const slugs = new Set();
const sourceIds = new Set();

const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
if (files.length === 0) errors.push('no part files found in data/parts');

const parts = files.map((f) => {
  try {
    return { file: f, data: JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) };
  } catch (err) {
    errors.push(`${f}: not valid JSON (${err.message})`);
    return null;
  }
}).filter(Boolean);

for (const { file, data: p } of parts) {
  const where = `${file}`;
  if (!p.slug || !/^[a-z0-9][a-z0-9-]*$/.test(p.slug)) errors.push(`${where}: bad slug "${p.slug}"`);
  if (slugs.has(p.slug)) errors.push(`${where}: duplicate slug ${p.slug}`);
  slugs.add(p.slug);
  if (path.basename(file, '.json') !== p.slug) errors.push(`${where}: filename does not match slug ${p.slug}`);
  if (!CATEGORIES.includes(p.category)) errors.push(`${where}: unknown category "${p.category}"`);
  if (!p.name?.en) errors.push(`${where}: missing English name`);
  if (!p.name?.ar) errors.push(`${where}: missing Arabic name`);
  if (!p.summary?.en || !p.summary?.ar) warnings.push(`${where}: summary missing in one language`);
  if (!p.notes?.en || !p.notes?.ar) warnings.push(`${where}: buying notes missing in one language`);
  if (!Array.isArray(p.sources) || p.sources.length === 0) errors.push(`${where}: no sources`);
  for (const s of p.sources || []) {
    if (!s.id) errors.push(`${where}: source without id`);
    if (sourceIds.has(s.id)) errors.push(`${where}: duplicate source id ${s.id}`);
    sourceIds.add(s.id);
    if (!KINDS.includes(s.kind)) errors.push(`${where}: source ${s.id} has unknown kind "${s.kind}"`);
    if (!/^https:\/\//.test(s.url || '')) errors.push(`${where}: source ${s.id} needs an https URL`);
    if (!s.title) errors.push(`${where}: source ${s.id} needs a title`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.accessed || '')) errors.push(`${where}: source ${s.id} needs an accessed date`);
  }
  const ids = new Set((p.sources || []).map((s) => s.id));
  if (!Array.isArray(p.specs) || p.specs.length === 0) errors.push(`${where}: no specs`);
  const seenLabels = new Set();
  for (const s of p.specs || []) {
    if (!s.label_en) errors.push(`${where}: spec without an English label`);
    if (!s.label_ar) errors.push(`${where}: spec "${s.label_en}" has no Arabic label`);
    if (seenLabels.has(s.label_en)) warnings.push(`${where}: duplicate spec label "${s.label_en}"`);
    seenLabels.add(s.label_en);
    const hasValue = typeof s.value === 'string' && s.value.trim() !== '';
    const hasGap = typeof s.gap_en === 'string' && s.gap_en.trim() !== '';
    if (hasValue && !s.source) errors.push(`${where}: spec "${s.label_en}" has a value but no source`);
    if (hasValue && s.source && !ids.has(s.source)) errors.push(`${where}: spec "${s.label_en}" points at unknown source ${s.source}`);
    if (!hasValue && !hasGap) errors.push(`${where}: spec "${s.label_en}" is empty without an explanation`);
    if (!hasValue && s.source) warnings.push(`${where}: spec "${s.label_en}" is marked missing but still cites a source`);
  }
  for (const v of p.filters?.voltages || []) {
    if (!Number.isFinite(v)) errors.push(`${where}: voltage filter "${v}" is not a number`);
  }
  for (const i of p.filters?.interfaces || []) {
    if (!INTERFACES.includes(i)) errors.push(`${where}: interface filter "${i}" is not in the allowed list`);
  }
  const seenDriver = new Set();
  for (const d of p.drivers || []) {
    if (!DRIVER_COMPONENTS.includes(d.component)) errors.push(`${where}: driver with unknown component "${d.component}"`);
    if (!DRIVER_OS.includes(d.os)) errors.push(`${where}: driver with unknown OS "${d.os}"`);
    if (!d.name) errors.push(`${where}: driver for ${d.component}/${d.os} needs a name`);
    if (!d.version) errors.push(`${where}: driver for ${d.component}/${d.os} needs a version`);
    if (d.url && !/^https:\/\//.test(d.url)) errors.push(`${where}: driver for ${d.component}/${d.os} needs an https url`);
    if (!d.source || !ids.has(d.source)) errors.push(`${where}: driver for ${d.component}/${d.os} points at unknown source ${d.source}`);
    const k = `${d.component}/${d.os}`;
    if (seenDriver.has(k)) errors.push(`${where}: duplicate driver row for ${k}`);
    seenDriver.add(k);
  }
}

const stats = parts.reduce((acc, { data: p }) => {
  acc.parts++;
  for (const s of p.specs || []) {
    acc.specs++;
    if (s.value) acc.sourced++; else acc.gaps++;
  }
  acc.sources += (p.sources || []).length;
  acc.drivers += (p.drivers || []).length;
  return acc;
}, { parts: 0, specs: 0, sourced: 0, gaps: 0, sources: 0, drivers: 0 });

console.log(`checked ${stats.parts} parts, ${stats.specs} specs (${stats.sourced} sourced, ${stats.gaps} marked missing), ${stats.drivers} driver rows, ${stats.sources} source records`);
for (const w of warnings) console.warn(`warning: ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`error: ${e}`);
  console.error(`\n${errors.length} problem(s) found.`);
  process.exit(1);
}
console.log('dataset ok');
