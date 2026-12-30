param([switch]$DeployAdmin)
$ErrorActionPreference = 'Stop'
$passengerRoot = Split-Path $PSScriptRoot -Parent
$projectsRoot = Split-Path $passengerRoot -Parent
$output = Join-Path ([Environment]::GetFolderPath('Desktop')) ('Alpha-Receipts-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $output | Out-Null

foreach ($app in @(
    @{ Root = $passengerRoot; File = 'AlphaRide.apk' },
    @{ Root = (Join-Path $projectsRoot 'alpha_plus'); File = 'AlphaPlus.apk' }
)) {
    Set-Location $app.Root
    git -c http.version=HTTP/1.1 -c gc.auto=0 -c maintenance.auto=false fetch --no-tags origin '+refs/heads/feat/bird-whatsapp-otp:refs/remotes/origin/feat/bird-whatsapp-otp'
    if ($LASTEXITCODE -ne 0) { throw 'Fetch failed. Local files were kept.' }
    git switch --detach origin/feat/bird-whatsapp-otp
    if ($LASTEXITCODE -ne 0) { throw 'Checkout failed. Keep local changes and send the error.' }

    # Stop daemons before cleaning generated Android outputs after plugin changes.
    Push-Location 'android'
    try {
        & .\gradlew.bat --stop
        if ($LASTEXITCODE -ne 0) { throw 'Gradle stop failed. Close Android Studio and retry.' }
    } finally { Pop-Location }
    flutter clean
    if ($LASTEXITCODE -ne 0) { throw 'Clean failed. Close Android Studio and retry.' }
    $androidCache = Join-Path $app.Root 'android\.gradle'
    if (Test-Path -LiteralPath $androidCache) {
        Remove-Item -LiteralPath $androidCache -Recurse -Force
    }
    flutter pub get
    if ($LASTEXITCODE -ne 0) { throw 'Dependency setup failed.' }
    flutter build apk --release --no-pub --dart-define=ALPHA_APP_CHECK_DEBUG=false
    if ($LASTEXITCODE -ne 0) { throw 'Build failed. Send the final compiler error.' }
    Copy-Item -LiteralPath 'build\app\outputs\flutter-apk\app-release.apk' -Destination (Join-Path $output $app.File)
}
Set-Location $passengerRoot
if ($DeployAdmin) {
    firebase deploy --only hosting --project alpha-ride-29708
    if ($LASTEXITCODE -ne 0) { throw "APKs are in $output but admin hosting deployment failed." }
}
Write-Host "Both updated APKs are ready in $output"
explorer.exe $output
