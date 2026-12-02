#!/usr/bin/env node
/**
 * Release gate: verify the Windows installer and packaged executable carry a
 * valid Authenticode signature, and that app-update.yml exposes the publisher
 * identity electron-updater must verify before installing an update.
 *
 * Usage:
 *   node scripts/check-win-signature.cjs [file ...]
 *
 * With no arguments it checks dist/win-unpacked/MiChat.exe and
 * dist/michat-<package version>-setup.exe.
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const defaultFiles = [
  path.join(ROOT, 'dist', 'win-unpacked', 'MiChat.exe'),
  path.join(ROOT, 'dist', `michat-${pkg.version}-setup.exe`)
]
const files =
  process.argv.length > 2 ? process.argv.slice(2).map((file) => path.resolve(file)) : defaultFiles

const missing = files.filter((file) => !fs.existsSync(file))
if (missing.length > 0) {
  console.error('[signature] missing release artifact(s):')
  for (const file of missing) console.error(`  - ${file}`)
  process.exit(1)
}

const updateConfig = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app-update.yml')
if (!fs.existsSync(updateConfig)) {
  console.error(`[signature] ${updateConfig} is missing; a release build must ship app-update.yml`)
  process.exit(1)
}
const updateText = fs.readFileSync(updateConfig, 'utf8')
const publisherMatch = updateText.match(/^publisherName:\s*(.+)\s*$/m)
if (!publisherMatch) {
  console.error(
    `[signature] ${updateConfig} has no publisherName; electron-updater would skip signature verification`
  )
  process.exit(1)
}
const expectedPublisher = publisherMatch[1].trim().replace(/^['"]|['"]$/g, '')

const quote = (value) => `'${value.replace(/'/g, "''")}'`
const command = [
  `$bad = @()`,
  `$expectedPublisher = ${expectedPublisher ? quote(expectedPublisher) : "''"}`,
  `foreach ($f in @(${files.map(quote).join(', ')})) {`,
  `  $s = Get-AuthenticodeSignature -LiteralPath $f`,
  `  if ($s.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {`,
  `    $bad += "$f => $($s.Status)"`,
  `  } elseif ($expectedPublisher -and $s.SignerCertificate.Subject -notmatch ('(^|, *)CN=' + [regex]::Escape($expectedPublisher) + '(,|$)')) {`,
  `    $bad += "$f => publisher mismatch ($($s.SignerCertificate.Subject))"`,
  `  }`,
  `}`,
  `if ($bad.Count -gt 0) { $bad | ForEach-Object { Write-Error $_ }; exit 1 }`,
  `Write-Output "Authenticode signature valid for $($files.Count) file(s)"`
].join('\n')

try {
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
    { stdio: 'inherit' }
  )
  console.log(`[signature] verified ${files.length} file(s)`)
} catch {
  console.error(
    '[signature] release artifacts are not signed with a valid Authenticode certificate'
  )
  process.exit(1)
}
