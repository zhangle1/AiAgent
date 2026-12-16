$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

function Read-ProjectText([string]$relativePath) {
    return Get-Content -LiteralPath (Join-Path $projectRoot $relativePath) -Raw
}

function Assert-Contract([bool]$condition, [string]$message) {
    if (-not $condition) { throw "Auth initialization contract failed: $message" }
}

$authSource = Read-ProjectText "backed\Services\Auth\AuthService.cs"
$programSource = Read-ProjectText "backed\Program.cs"
$readme = Read-ProjectText "README.md"
$spec = Read-ProjectText "docs\admin-configuration-and-access-spec.md"
$deployment = Read-ProjectText "scripts\deploy\DEPLOYMENT.md"

Assert-Contract ($authSource.Contains('Authentication:InitialAdministratorUsername')) "custom username must remain configurable"
Assert-Contract ($authSource.Contains('Authentication:InitialAdministratorPassword')) "custom password must remain configurable"
Assert-Contract ($authSource.Contains('DefaultAdministratorUsername = "superadmin"')) "a fresh catalog must have a default administrator username"
Assert-Contract ($authSource.Contains('DefaultAdministratorPassword = "123456"')) "a fresh catalog must have the designated initial password"
Assert-Contract ($authSource.Contains('_environment.IsProduction() && !db.Queryable<AiUser>().Any()')) "the default account must be limited to a fresh Production database"
Assert-Contract ($authSource.Contains('password.Length < 16 && !isEmptyDatabaseDefault')) "the default password exception must remain limited to empty catalogs"
Assert-Contract ($authSource.Contains('item.Role == "admin" && !item.IsDisabled')) "an existing usable administrator must prevent initialization"
Assert-Contract ($programSource.Contains('EnsureInitialAdministratorAsync')) "startup must call the explicit initialization flow"
Assert-Contract ($programSource.Contains('Startup is aborted')) "initialization failure must abort startup"

foreach ($document in @(@{ Name = "README"; Text = $readme }, @{ Name = "admin spec"; Text = $spec }, @{ Name = "deployment guide"; Text = $deployment })) {
    Assert-Contract ($document.Text.Contains('Authentication:InitialAdministratorUsername')) "$($document.Name) must document the custom username setting"
    Assert-Contract ($document.Text.Contains('Authentication:InitialAdministratorPassword')) "$($document.Name) must document the custom password setting"
    Assert-Contract ($document.Text.Contains('superadmin') -and $document.Text.Contains('123456')) "$($document.Name) must document the first-start credentials"
}

foreach ($relativePath in @("backed\appsettings.example.json", "backed\appsettings.dev.example.json")) {
    $settings = Get-Content -LiteralPath (Join-Path $projectRoot $relativePath) -Raw | ConvertFrom-Json
    Assert-Contract ($settings.Authentication.InitialAdministratorUsername -eq "") "$relativePath must not contain an administrator username"
    Assert-Contract ($settings.Authentication.InitialAdministratorPassword -eq "") "$relativePath must not contain an administrator password"
}

Write-Output "Admin initialization contract passed."
