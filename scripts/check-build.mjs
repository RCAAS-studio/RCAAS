#!/usr/bin/env node
/**
 * Build gate: fail when the build refers to a script or stylesheet that isn't on disk.
 *
 * On 18 December 2026 a production build went live with two of its ~100 chunks missing (most likely removed by
 * antivirus as they were written): every page rendered but none ran, and the Studio sat on "Checking your
 * session…". `next build` itself reported success. This runs after it (postbuild) and checks every
 * static/{chunks,css,media} file named by the build's own output: <distDir>/server/** (pages and their client
 * manifests) and the webpack runtime's chunk table. The static export (GitHub Pages) is skipped: it never serves
 * the Studio, and a gap there shows on the Pages copy, not in production.
 *
 * Usage: node scripts/check-build.mjs [distDir]. Exit 1 when anything is missing, 2 when there is no build.
 */
import fs from 'node:fs';
import path from 'node:path';

const REF = /static\/(?:chunks|css|media)\/[^"'\\\s)]+?\.(?:js|css)/g;

function* files(dir, ext) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full, ext);
    else if (ext.test(entry.name)) yield full;
  }
}

/** Chunks the webpack runtime loads on demand: its literal paths plus "static/chunks/"+(names[e]||e)+"."+hashes[e]+".js". */
export function runtimeChunks(source) {
  const out = [...source.matchAll(REF)].map((m) => m[0]);
  const table = source.match(/"static\/chunks\/"\+\(\(\{([^}]*)\}\)\[e\]\|\|e\)\+"\."\+\(\{([^}]*)\}\)\[e\]\+"\.js"/);
  if (table) {
    const names = Object.fromEntries([...table[1].matchAll(/(\d+):"([^"]+)"/g)].map((m) => [m[1], m[2]]));
    for (const m of table[2].matchAll(/(\d+):"([0-9a-f]+)"/g)) out.push(`static/chunks/${names[m[1]] || m[1]}.${m[2]}.js`);
  }
  return out;
}

/** root holds static/ (the distDir); sources are the files that name chunks. */
export function missingFiles(root, sources) {
  const refs = new Set();
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    const found = /[\\/]webpack-[^\\/]+\.js$/.test(file) ? runtimeChunks(text) : [...text.matchAll(REF)].map((m) => m[0]);
    for (const ref of found) refs.add(decodeURIComponent(ref));
  }
  return { checked: refs.size, missing: [...refs].filter((ref) => !fs.existsSync(path.join(root, ref))).sort() };
}


if (process.argv[1]?.endsWith('check-build.mjs')) {
  if (process.env.NEXT_OUTPUT_EXPORT === '1' && !process.argv[2]) { console.log('check-build: static export, skipped.'); process.exit(0); }
  const root = process.argv[2] || process.env.NEXT_DIST_DIR || '.next';
  const chunks = path.join(root, 'static', 'chunks');
  if (!fs.existsSync(path.join(root, 'server')) || !fs.existsSync(chunks)) {
    console.error(`check-build: no build output in ${root}. Run it after \`npm run build\`.`);
    process.exit(2);
  }
  const runtime = fs.readdirSync(chunks).filter((f) => /^webpack-.+\.js$/.test(f)).map((f) => path.join(chunks, f));
  const { checked, missing } = missingFiles(root, [...files(path.join(root, 'server'), /\.(html|js|json|rsc)$/), ...runtime]);
  if (missing.length) {
    console.error(`check-build: ${missing.length} of ${checked} files the build refers to are missing from ${path.join(root, 'static')}:\n`);
    for (const m of missing) console.error(`  ${m}`);
    console.error('\nDo not put this build live. Look for an antivirus removal (Windows: Get-MpThreatDetection), then build again.');
    process.exit(1);
  }
  console.log(`check-build: all ${checked} scripts and stylesheets the build refers to are on disk.`);
}
