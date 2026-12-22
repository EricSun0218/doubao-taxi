param(
  [switch]$Serve,
  [switch]$Check,
  [switch]$NoOpen
)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$port=if ($env:TAXI_PORT) {[int]$env:TAXI_PORT} else {4178}
if($port -lt 1024 -or $port -gt 65535){throw '本地游戏端口无效。'}
$node=Join-Path $root '.local\runtime\node.exe'
if(-not(Test-Path -LiteralPath $node)){$node=(Get-Command node.exe).Source}
$env:NODE_NO_WARNINGS='1'
function Test-TaxiServer {
  try {
    $response=Invoke-WebRequest -Uri ($url+'health') -TimeoutSec 2 -NoProxy -MaximumRedirection 0
    return ($response.StatusCode -eq 200 -and $response.Headers['X-Qingwan-App'] -contains 'taxi-voice' -and $response.Headers['X-Qingwan-Build'] -contains $build)
  } catch {return $false}
}
if($Serve -or $Check){
  $provider=Join-Path $root '.local\provider.ps1'
  try {
    if(-not $env:DEEPSEEK_API_KEY -and (Test-Path -LiteralPath $provider)){& $provider}
    if($Check){$env:VOLCENGINE_TTS_API_KEY=$null}
  } catch {throw '请检查 Codex 登录和规划服务设置。'}
  if($Check) {
    & $node --input-type=module -e 'import {Ride} from "./src/ride.mjs";const r=await Ride.open();console.log("DSH", r.harness.agent.options.model, r.harness.schemas.length,"tools",Boolean(process.env.DEEPSEEK_API_KEY));await r.close()'
  } else {
    $env:TAXI_IDLE_CLOSE='1'
    $env:TAXI_SESSION_MODE='interactive'
    & $node '.\src\server.mjs'
  }
  exit $LASTEXITCODE
}
# Never attach a newly built client to a previous backend, or interrupt
# another open game. Reuse a matching listener, otherwise use a free port.
$build=& $node --input-type=module -e 'import {stamp} from "./scripts/build-id.mjs";console.log(stamp().build)'
if($LASTEXITCODE -ne 0 -or $build -notmatch '^[a-f0-9]{16}$'){throw '无法确认本地游戏版本。'}
$listeners=[System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
$ready=$false
do {
  $url="http://127.0.0.1:$port/"
  if($listeners.Port -notcontains $port){break}
  if(Test-TaxiServer){$ready=$true;break}
  $port++
  if($port -gt 65535){throw '没有可用的本地游戏端口。'}
} while($true)
if(-not $ready){
  $env:TAXI_PORT=[string]$port
  $process=Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-File','scripts\local.ps1','-Serve' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  $started=$false
  for($n=0;$n -lt 60;$n++){
    if(Test-TaxiServer){$started=$true;break}
    if($process.HasExited){break}
    Start-Sleep -Milliseconds 220
  }
  if(-not $started){throw '青湾出租车启动失败。请检查本机服务配置及端口占用。'}
}
Write-Host "青湾出租车  $url"
if(-not $NoOpen){Start-Process -FilePath $url}
