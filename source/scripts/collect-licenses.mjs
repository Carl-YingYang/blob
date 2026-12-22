#!/usr/bin/env node
/**
 * Collects the license of every installed package (direct + transitive)
 * into docs/LICENSES-FULL.txt — generated from the real node_modules.
 * Usage: node scripts/collect-licenses.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const modulesDir = path.join(root, 'node_modules')
const out = path.join(root, 'docs', 'LICENSES-FULL.txt')

const rows = []

function readPkg(dir) {
  const pkgPath = path.join(dir, 'package.json')
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
  } catch {
    return null
  }
}

function addRow(name, pkg) {
  const license = pkg.license ?? (Array.isArray(pkg.licenses) ? pkg.licenses.join(' OR ') : 'UNKNOWN')
  const homepage = pkg.homepage ?? ''
  rows.push(`${name}@${pkg.version ?? '?'} | ${license}${homepage ? ' | ' + homepage : ''}`)
}

function walk(dir, prefix = '') {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.name.startsWith('@')) {
      walk(full, prefix + e.name + '/')
      continue
    }
    const pkg = readPkg(full)
    if (pkg) addRow(prefix + e.name, pkg)
    // nested node_modules
    const nested = path.join(full, 'node_modules')
    if (fs.existsSync(nested)) walk(nested, prefix + e.name + '/')
  }
}

walk(modulesDir)
rows.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))

fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(
  out,
  `Blob dependency license inventory\nGenerated: ${new Date().toISOString()}\nPackages: ${rows.length}\n\n` + rows.join('\n') + '\n',
  'utf-8'
)
console.log(`wrote ${out} (${rows.length} packages)`)
