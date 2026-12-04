$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$page = 'http://127.0.0.1:4731/'
$state = 'http://127.0.0.1:4731/api/state'

function Show-Fail([string]$message) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($message, 'Yinmo') | Out-Null
}

function Test-Up {
  try {
    Invoke-WebRequest -UseBasicParsing $state -TimeoutSec 2 | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Find-Server([string]$dir) {
  foreach ($item in (Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
    if ($item.PSIsContainer) {
      if ($item.Name -eq 'node_modules' -or $item.Name -eq '.git') { continue }
      $found = Find-Server $item.FullName
      if ($found) { return $found }
    } elseif ($item.Name -eq 'yinmo-server.mjs') {
      return $item
    } elseif ($item.Extension -eq '.mjs') {
      # 兼容旧环境变量名 PIPELINE_PORT；正式端口用 YINMO_PORT
      if (Select-String -LiteralPath $item.FullName -Pattern 'YINMO_PORT|PIPELINE_PORT' -Quiet -Encoding utf8) { return $item }
    }
  }
  return $null
}

if (-not (Test-Up)) {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Show-Fail 'node.exe was not found. Install Node.js, then double-click again.'
    exit 1
  }
  $server = Find-Server $root
  if (-not $server) {
    Show-Fail 'Yinmo server script was not found.'
    exit 1
  }
  Start-Process -FilePath $node.Source -ArgumentList @($server.FullName) -WorkingDirectory $server.DirectoryName -WindowStyle Hidden
  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    if (Test-Up) { $ready = $true; break }
    Start-Sleep -Milliseconds 250
  }
  if (-not $ready) {
    Show-Fail 'Yinmo did not open within 10 seconds. Check whether port 4731 is already taken.'
    exit 1
  }
}

Start-Process $page
