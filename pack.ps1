# 知心 · 数据共情者 —— 打包脚本
# 决赛要求：将项目源代码及运行指南以 zip 压缩包形式提交
#
# 用法（Windows PowerShell 或 PowerShell 7 均可）：
#     powershell -ExecutionPolicy Bypass -File pack.ps1
#     pwsh -File pack.ps1
# 产出：dist/zhixin-agent-<时间戳>.zip（解压后为 zhixin-agent/ 目录）

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root      = $PSScriptRoot
$stamp     = Get-Date -Format 'yyyyMMdd-HHmmss'
$distDir   = Join-Path $root 'dist'
$zipPath   = Join-Path $distDir "zhixin-agent-$stamp.zip"
$stageRoot = Join-Path $root '.pack-stage'
$stage     = Join-Path $stageRoot 'zhixin-agent'

# 显式白名单，避免把 dist / .pack-stage / 临时文件打进包里
# 注意：本包只含 Demo 本体。zhixin-plugin/（插件形态）与 情绪客服工作流管理/（PPT）
#       属独立交付物，刻意不纳入（README 的目录树中有标注，避免解压后对不上号）。
$include = @(
  'index.html',
  'server.js',
  'README.md',
  '.env.example',
  'pack.ps1',
  '启动演示.bat',
  '安装开机自启.bat',
  '取消开机自启.bat',
  'data',
  'data_official_raw',
  'docs',
  'tests',
  'tools'
)

Write-Host ''
Write-Host '  知心 · 打包源码与运行指南'
Write-Host '  ----------------------------------------'

if (-not (Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir | Out-Null }
if (Test-Path $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

foreach ($item in $include) {
  $src = Join-Path $root $item
  if (-not (Test-Path -LiteralPath $src)) {
    Write-Host "  缺失（已跳过）：$item"
    continue
  }
  $dst = Join-Path $stage $item
  if ((Get-Item -LiteralPath $src).PSIsContainer) {
    Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
  } else {
    Copy-Item -LiteralPath $src -Destination $dst -Force
  }
  Write-Host "  已加入  $item"
}

if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory(
  $stage, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $true)
Remove-Item -LiteralPath $stageRoot -Recurse -Force

$size = [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1KB, 1)
$count = ([System.IO.Compression.ZipFile]::OpenRead($zipPath).Entries | Measure-Object).Count
Write-Host '  ----------------------------------------'
Write-Host "  产出： $zipPath  ($size KB, $count 个文件)"
Write-Host '  包内： Demo 本体 + 官方数据原件 + 文档 + 测试 + 工具（不含插件版与 PPT）'
Write-Host '  运行指南：解压后双击 index.html 即可演示；详见包内 README.md'
Write-Host ''
