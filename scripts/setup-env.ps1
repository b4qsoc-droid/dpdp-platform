<#
.SYNOPSIS
  Creates a local .env from .env.example with freshly generated random secrets.

.DESCRIPTION
  - Replaces __GENERATE__ with a 40-character URL-safe random string.
  - Replaces __GENERATE_BASE64_32__ with base64 of 32 cryptographically random bytes.
  - Expands ${VAR} references using values defined earlier in the file, so the
    resulting .env works with tools that do not support interpolation.
  - Refuses to overwrite an existing .env unless -Force is given.

.EXAMPLE
  pnpm setup:env
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1 -Force
#>
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$template = Join-Path $root '.env.example'
$target = Join-Path $root '.env'

if ((Test-Path $target) -and -not $Force) {
  Write-Host ".env already exists. Re-run with -Force to regenerate it (this rotates every local secret and requires 'pnpm infra:reset')." -ForegroundColor Yellow
  exit 1
}

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
function New-RandomBytes([int]$count) {
  $bytes = New-Object byte[] $count
  $rng.GetBytes($bytes)
  return $bytes
}
function New-UrlSafeSecret {
  $s = [Convert]::ToBase64String((New-RandomBytes 30))
  return $s.Replace('+', 'A').Replace('/', 'B').Replace('=', '')
}

$values = [ordered]@{}
$output = New-Object System.Collections.Generic.List[string]

foreach ($line in Get-Content -Path $template -Encoding UTF8) {
  if ($line -match '^\s*#' -or $line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
    $output.Add($line)
    continue
  }
  $name = $Matches[1]
  $value = $Matches[2]

  if ($value -eq '__GENERATE__') {
    $value = New-UrlSafeSecret
  } elseif ($value -eq '__GENERATE_BASE64_32__') {
    $value = [Convert]::ToBase64String((New-RandomBytes 32))
  }

  $value = [regex]::Replace($value, '\$\{([A-Za-z_][A-Za-z0-9_]*)\}', {
      param($m)
      $ref = $m.Groups[1].Value
      if (-not $values.Contains($ref)) { throw "Variable '$name' references '$ref' before it is defined." }
      return $values[$ref].Trim('"')
    })

  $values[$name] = $value
  $output.Add("$name=$value")
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($target, (($output -join "`n") + "`n"), $utf8NoBom)
Write-Host "Created $target with new local secrets. Never commit this file." -ForegroundColor Green
