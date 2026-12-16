# Run with Windows PowerShell 5.1. The fixture uses loopback only.
param([string]$TestParent = [System.IO.Path]::GetTempPath())
$ErrorActionPreference = "Stop"
$source = Join-Path (Split-Path -Parent $PSScriptRoot) "Run-AiAgent.ps1"
$parent = (Resolve-Path -LiteralPath $TestParent).Path
$root = Join-Path $parent ("aiagent-launcher-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $root | Out-Null
$launcher = Join-Path $root "Run-AiAgent.ps1"

function Get-AvailablePort {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { return $listener.LocalEndpoint.Port } finally { $listener.Stop() }
}

try {
    Copy-Item -LiteralPath $source -Destination $launcher
    $backend = New-Item -ItemType Directory -Path (Join-Path $root "backend")
    $front = New-Item -ItemType Directory -Path (Join-Path $root "front")
    '{}' | Set-Content -LiteralPath (Join-Path $backend.FullName "appsettings.Production.json") -Encoding ascii
    '"destination":"http://127.0.0.1:5000/api/:path*"' | Set-Content -LiteralPath (Join-Path $front.FullName "server.js") -Encoding ascii
    $fixture = Join-Path $backend.FullName "AiAgent.Backend.exe"
    Add-Type -OutputAssembly $fixture -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

public static class LauncherFixture {
    public static int Main(string[] args) {
        if (args.Length != 0) return 0;
        if (Environment.GetEnvironmentVariable("AIAGENT_LAUNCHER_FIXTURE") == "exit") {
            Console.Error.WriteLine("Authentication:InitialAdministratorPassword must contain at least 16 characters");
            return 27;
        }
        Thread.Sleep(13500);
        var uri = new Uri(Environment.GetEnvironmentVariable("ASPNETCORE_URLS"));
        var listener = new TcpListener(IPAddress.Loopback, uri.Port);
        listener.Start();
        while (true) {
            using (var client = listener.AcceptTcpClient())
            using (var stream = client.GetStream()) {
                var reader = new StreamReader(stream);
                var request = reader.ReadLine();
                if (request == null) continue;
                string line;
                do { line = reader.ReadLine(); } while (!String.IsNullOrEmpty(line));
                var status = request.Contains("/api/v1/auth/status") ? "200 OK" : "401 Unauthorized";
                var response = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                stream.Write(response, 0, response.Length);
            }
        }
    }
}
'@
    Copy-Item -LiteralPath $fixture -Destination (Join-Path $front.FullName "node.exe")
    $backendPort = Get-AvailablePort
    $frontendPort = Get-AvailablePort
    $env:AIAGENT_LAUNCHER_FIXTURE = "exit"
    $failure = $null
    try { & $launcher -BackendPort $backendPort -FrontendPort $frontendPort }
    catch { $failure = $_.Exception.Message }
    if ($failure -notmatch 'exit code 27' -or $failure -notmatch 'at least 16 characters' -or $failure -notmatch 'backend.err.log') {
        throw "Expected the backend exit and bootstrap rule, received: $failure"
    }

    $env:AIAGENT_LAUNCHER_FIXTURE = "slow"
    & $launcher -BackendPort $backendPort -FrontendPort $frontendPort -BackendStartupTimeoutSeconds 25
    if (-not (Test-Path -LiteralPath (Join-Path $root "runtime/backend.pid"))) { throw "Delayed backend did not start." }
    Write-Host "Passed: backend exit reports the administrator rule, and startup succeeds after a 13.5-second delay."
}
finally {
    Remove-Item Env:AIAGENT_LAUNCHER_FIXTURE -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $launcher) { & $launcher -Action Stop }
    if ((Split-Path -Parent $root) -eq $parent -and (Split-Path -Leaf $root) -match '^aiagent-launcher-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
