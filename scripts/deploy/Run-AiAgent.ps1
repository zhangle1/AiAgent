[CmdletBinding()]
param(
    [ValidateSet("Start", "Stop", "Restart")]
    [string]$Action = "Start",
    [int]$BackendPort = 5000,
    [int]$FrontendPort = 3782,
    [string]$BackendApiUrl,
    [ValidateRange(1, 600)]
    [int]$BackendStartupTimeoutSeconds = 90
)

$ErrorActionPreference = "Stop"
$packageRoot = $PSScriptRoot
$backendRoot = Join-Path $packageRoot "backend"
$frontRoot = Join-Path $packageRoot "front"
$runtimeRoot = Join-Path $packageRoot "runtime"
$backendPidPath = Join-Path $runtimeRoot "backend.pid"
$frontPidPath = Join-Path $runtimeRoot "front.pid"
$backendOutLog = Join-Path $runtimeRoot "backend.out.log"
$backendErrLog = Join-Path $runtimeRoot "backend.err.log"
$packageManifestPath = Join-Path $packageRoot "package-manifest.json"

function Get-PackageManifest {
    if (-not (Test-Path -LiteralPath $packageManifestPath)) {
        Write-Warning "package-manifest.json was not found. This is an older package; API version compatibility cannot be verified before startup."
        return $null
    }
    try {
        return Get-Content -LiteralPath $packageManifestPath -Raw | ConvertFrom-Json
    }
    catch {
        throw "Invalid package-manifest.json. Recreate the deployment package with Build-ServerPackage.ps1. $($_.Exception.Message)"
    }
}

function Assert-PackageBackendIntegrity($manifest) {
    if ($null -eq $manifest -or [string]::IsNullOrWhiteSpace($manifest.backend_assembly_sha256)) { return }
    $backendAssemblyPath = Join-Path $backendRoot "AiAgent.Backend.dll"
    if (-not (Test-Path -LiteralPath $backendAssemblyPath)) {
        throw "Package manifest requires backend\\AiAgent.Backend.dll, but it is missing. Deploy the complete package."
    }
    $actualHash = (Get-FileHash -LiteralPath $backendAssemblyPath -Algorithm SHA256).Hash
    if (-not $actualHash.Equals([string]$manifest.backend_assembly_sha256, [StringComparison]::OrdinalIgnoreCase)) {
        throw "The backend assembly does not match package-manifest.json. Do not deploy only front or backend; replace both folders from the same ZIP package."
    }
}

function Get-RequiredApiRoutes($manifest) {
    $routes = @()
    if ($null -ne $manifest -and $null -ne $manifest.required_api_routes) {
        foreach ($route in @($manifest.required_api_routes)) {
            if ($route -is [string] -and $route.StartsWith("/api/")) { $routes += $route }
        }
    }
    if ($routes.Count -eq 0) {
        $routes = @("/api/v1/code-repositories/projects/0/documents/preview")
    }
    return $routes
}

function Get-HttpStatusCode([string]$url, [int]$timeoutMilliseconds = 5000) {
    $uri = [Uri]$url
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = -not $uri.IsLoopback
    $handler.AllowAutoRedirect = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    try {
        $client.Timeout = [TimeSpan]::FromMilliseconds($timeoutMilliseconds)
        $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        try { return [int]$response.StatusCode }
        finally { $response.Dispose() }
    }
    catch {
        throw "Could not reach backend API at $url. $($_.Exception.GetBaseException().Message)"
    }
    finally { $client.Dispose() }
}

function Assert-BackendApiContract([string]$apiUrl, [string[]]$routes) {
    foreach ($route in $routes) {
        $probeUrl = "$apiUrl$route"
        $status = Get-HttpStatusCode $probeUrl
        if ($status -eq 404) {
            throw "Backend API route is unavailable: $route. The frontend proxy targets $apiUrl, but that backend is older than this package or points to the wrong service."
        }
        if ($status -ge 500) { throw "Backend API probe returned HTTP $status for $probeUrl. Check '$backendOutLog' and '$backendErrLog'." }
        Write-Host "Backend API compatibility probe: $route returned HTTP $status." -ForegroundColor DarkGray
    }
}

function Assert-BackendProcessRunning([System.Diagnostics.Process]$process) {
    if (-not $process.HasExited) { return }
    $process.WaitForExit()
    $exitDetail = if ($null -ne $process.ExitCode) { " (exit code $($process.ExitCode))" } else { "" }
    $logs = @($backendOutLog, $backendErrLog) | Where-Object { Test-Path -LiteralPath $_ }
    $hint = ""
    if ($logs -and (Select-String -LiteralPath $logs -SimpleMatch "InitialAdministratorPassword must contain at least 16 characters" -Quiet -ErrorAction SilentlyContinue)) {
        $hint = " The initial administrator password must contain at least 16 characters in Production."
    }
    elseif ($logs -and (Select-String -LiteralPath $logs -SimpleMatch "No usable administrator exists" -Quiet -ErrorAction SilentlyContinue)) {
        $hint = " No active administrator exists. Configure the initial administrator before starting the backend."
    }
    throw "Backend process exited before HTTP readiness$exitDetail.$hint Check '$backendOutLog' and '$backendErrLog'."
}

function Wait-ForBackendReadiness([System.Diagnostics.Process]$process) {
    $probeUrl = "http://127.0.0.1:$BackendPort/api/v1/auth/status"
    $elapsed = [System.Diagnostics.Stopwatch]::StartNew()
    $budget = $BackendStartupTimeoutSeconds * 1000
    $detail = ""
    while ($elapsed.ElapsedMilliseconds -lt $budget) {
        Assert-BackendProcessRunning $process
        $requestTimeout = [int][Math]::Max(1, [Math]::Min(1500, $budget - $elapsed.ElapsedMilliseconds))
        $status = $null
        try {
            $status = Get-HttpStatusCode $probeUrl $requestTimeout
            $detail = "Last readiness response was HTTP $status."
        }
        catch { $detail = $_.Exception.Message }
        Assert-BackendProcessRunning $process
        if ($status -eq 200) { return }
        $delay = [int][Math]::Min(500, $budget - $elapsed.ElapsedMilliseconds)
        if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    }
    Assert-BackendProcessRunning $process
    throw "Backend process is still running, but did not become ready within $BackendStartupTimeoutSeconds seconds. $detail Check '$backendOutLog' and '$backendErrLog'."
}

function Resolve-FrontendApiUrl {
    $configuredUrl = $BackendApiUrl
    $configPath = Join-Path $frontRoot "api-proxy.json"

    if ([string]::IsNullOrWhiteSpace($configuredUrl) -and (Test-Path -LiteralPath $configPath)) {
        try {
            $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
            if ($config.backendApiUrl -is [string] -and -not [string]::IsNullOrWhiteSpace($config.backendApiUrl)) {
                $configuredUrl = $config.backendApiUrl
            }
        }
        catch {
            throw "Invalid front\api-proxy.json. Set backendApiUrl to an absolute http(s) URL, or leave it empty. $($_.Exception.Message)"
        }
    }

    if ([string]::IsNullOrWhiteSpace($configuredUrl)) {
        $configuredUrl = "http://127.0.0.1:$BackendPort"
    }
    if (-not [Uri]::IsWellFormedUriString($configuredUrl, [UriKind]::Absolute)) {
        throw "BackendApiUrl must be an absolute URL, for example http://127.0.0.1:$BackendPort."
    }

    $uri = [Uri]$configuredUrl
    if ($uri.Scheme -notin @("http", "https")) {
        throw "BackendApiUrl must use http or https."
    }
    return $configuredUrl.TrimEnd("/")
}

function Set-FrontendApiProxyTarget([string]$apiUrl) {
    $serverPath = Join-Path $frontRoot "server.js"
    $content = Get-Content -LiteralPath $serverPath -Raw
    $match = [regex]::Match($content, '"destination":"(?<url>https?://[^"]+)/api/:path\*"')
    if (-not $match.Success) {
        throw "Could not locate the API proxy configuration in front\server.js. Recreate the deployment package with Build-ServerPackage.ps1."
    }

    $updated = $content.Substring(0, $match.Groups["url"].Index) + $apiUrl + $content.Substring($match.Groups["url"].Index + $match.Groups["url"].Length)
    Set-Content -LiteralPath $serverPath -Value $updated -Encoding utf8
}

function Stop-AiAgentProcesses {
    foreach ($item in @(@{ Name = "front"; PidPath = $frontPidPath }, @{ Name = "backend"; PidPath = $backendPidPath })) {
        if (-not (Test-Path -LiteralPath $item.PidPath)) { continue }
        $processId = [int](Get-Content -LiteralPath $item.PidPath -Raw)
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) {
            Stop-Process -Id $processId -Force
            Write-Host "Stopped $($item.Name) process $processId."
        }
        Remove-Item -LiteralPath $item.PidPath -Force
    }
}

if ($Action -eq "Stop") {
    Stop-AiAgentProcesses
    return
}
foreach ($port in @($BackendPort, $FrontendPort)) {
    if ($port -lt 1024 -or $port -gt 65535) { throw "Port must be between 1024 and 65535." }
}
if (-not (Test-Path -LiteralPath (Join-Path $backendRoot "appsettings.Production.json"))) {
    throw "Missing backend\appsettings.Production.json. Copy appsettings.Production.json.example and fill in SQL Server, CORS and allowed roots first."
}
if (-not (Test-Path -LiteralPath (Join-Path $frontRoot "server.js"))) {
    throw "Missing front\server.js. Use the zip package produced by Build-ServerPackage.ps1."
}
$packageManifest = Get-PackageManifest
Assert-PackageBackendIntegrity $packageManifest
$requiredApiRoutes = Get-RequiredApiRoutes $packageManifest
$frontendApiUrl = Resolve-FrontendApiUrl
Set-FrontendApiProxyTarget $frontendApiUrl
$bundledNode = Join-Path $frontRoot "node.exe"
if (Test-Path -LiteralPath $bundledNode) {
    $nodeExe = $bundledNode
}
else {
    $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if (-not $nodeCommand -or -not (Test-Path -LiteralPath $nodeCommand.Source)) {
        throw "Node.js was not found. Recreate and deploy the package so front\node.exe is included, or install Node.js on this server."
    }
    $nodeExe = $nodeCommand.Source
}

New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
if ($Action -eq "Restart") {
    Stop-AiAgentProcesses
}
elseif ((Test-Path -LiteralPath $backendPidPath) -or (Test-Path -LiteralPath $frontPidPath)) {
    throw "AiAgent appears to be running. Use -Action Restart or -Action Stop first."
}

$env:ASPNETCORE_ENVIRONMENT = "Production"
$env:DOTNET_ENVIRONMENT = "Production"
$env:ASPNETCORE_URLS = "http://0.0.0.0:$BackendPort"
$backendExe = Join-Path $backendRoot "AiAgent.Backend.exe"
Add-Type -AssemblyName System.Net.Http
$backend = $null
try {
    if (Test-Path -LiteralPath $backendExe) {
        $backend = Start-Process -FilePath $backendExe -WorkingDirectory $backendRoot -WindowStyle Hidden -RedirectStandardOutput $backendOutLog -RedirectStandardError $backendErrLog -PassThru
    }
    else {
        $backendDll = Join-Path $backendRoot "AiAgent.Backend.dll"
        if (-not (Test-Path -LiteralPath $backendDll)) { throw "Backend executable was not found." }
        $backend = Start-Process -FilePath "dotnet" -ArgumentList ('"{0}"' -f $backendDll) -WorkingDirectory $backendRoot -WindowStyle Hidden -RedirectStandardOutput $backendOutLog -RedirectStandardError $backendErrLog -PassThru
    }
    # Windows PowerShell needs a process handle to preserve the exit code of a short-lived child.
    try { $null = $backend.Handle } catch { if (-not $backend.HasExited) { throw } }
    Wait-ForBackendReadiness $backend
    Assert-BackendApiContract $frontendApiUrl $requiredApiRoutes
    $env:PORT = "$FrontendPort"
    $env:HOSTNAME = "0.0.0.0"
    $front = Start-Process -FilePath $nodeExe -ArgumentList @("server.js") -WorkingDirectory $frontRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeRoot "front.out.log") -RedirectStandardError (Join-Path $runtimeRoot "front.err.log") -PassThru
}
catch {
    if ($backend -and -not $backend.HasExited) { Stop-Process -Id $backend.Id -Force -ErrorAction SilentlyContinue }
    throw
}

$backend.Id | Set-Content -LiteralPath $backendPidPath -Encoding ascii
$front.Id | Set-Content -LiteralPath $frontPidPath -Encoding ascii
Write-Host "AiAgent started. Frontend: http://0.0.0.0:$FrontendPort  Backend: http://0.0.0.0:$BackendPort/swagger  Frontend API proxy: $frontendApiUrl" -ForegroundColor Green
