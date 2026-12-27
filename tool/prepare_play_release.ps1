param(
    [ValidateRange(2,2147483647)][int]$BuildNumber = 2,
    [switch]$DeployBackend
)
$ErrorActionPreference = 'Stop'
$passengerRoot = Split-Path $PSScriptRoot -Parent
$projectsRoot = Split-Path $passengerRoot -Parent
$apps = @(
    @{ Root = $passengerRoot; Name = 'AlphaRide' },
    @{ Root = (Join-Path $projectsRoot 'alpha_plus'); Name = 'AlphaPlus' }
)
function Assert-Command([string]$Message) {
    if ($LASTEXITCODE -ne 0) { throw $Message }
}
foreach ($app in $apps) {
    Set-Location $app.Root
    git -c http.version=HTTP/1.1 -c http.lowSpeedLimit=100 -c http.lowSpeedTime=60 -c gc.auto=0 -c maintenance.auto=false fetch --no-tags origin '+refs/heads/feat/bird-whatsapp-otp:refs/remotes/origin/feat/bird-whatsapp-otp'
    Assert-Command 'Fetch failed. Local files were kept.'
    git -c gc.auto=0 -c maintenance.auto=false switch --detach origin/feat/bird-whatsapp-otp
    Assert-Command 'Checkout failed. Keep local changes.'
    if (-not (Test-Path 'android\key.properties')) { throw "Release signing is missing for $($app.Name)." }
}
Set-Location $passengerRoot
npm --prefix functions ci
Assert-Command 'Backend dependencies failed.'
Push-Location functions
try {
    node --test
    Assert-Command 'Backend tests failed.'
} finally { Pop-Location }
$output = Join-Path ([Environment]::GetFolderPath('Desktop')) ('Alpha-Play-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $output | Out-Null
foreach ($app in $apps) {
    Set-Location $app.Root
    Push-Location android
    try {
        & .\gradlew.bat --stop
        Assert-Command 'Gradle stop failed.'
    } finally { Pop-Location }
    flutter pub get
    Assert-Command 'Flutter dependencies failed.'
    flutter build apk --release --no-pub --build-number=$BuildNumber --dart-define=ALPHA_APP_CHECK_DEBUG=false
    Assert-Command "APK build failed for $($app.Name)."
    flutter build appbundle --release --no-pub --build-number=$BuildNumber --dart-define=ALPHA_APP_CHECK_DEBUG=false
    Assert-Command "Bundle build failed for $($app.Name)."
    Copy-Item 'build\app\outputs\flutter-apk\app-release.apk' (Join-Path $output "$($app.Name).apk")
    Copy-Item 'build\app\outputs\bundle\release\app-release.aab' (Join-Path $output "$($app.Name).aab")
}
Set-Location $passengerRoot
node tool/repair_android_release.cjs $projectsRoot --verify-signatures
Assert-Command 'APK signatures did not match the registered release certificate.'
if ($DeployBackend) {
    Write-Host 'Deploy only between test rides; all clients must be updated before starting the next test.'
    firebase deploy --only 'functions:createRide,functions:customerServiceCreateRide,functions:cancelRide,functions:customerServiceCancelRide,functions:scheduleRideDispatch,functions:processRideDispatch,functions:retryRideDispatch,functions:acceptRideOffer,functions:rejectRideOffer,functions:expireRideOffers,functions:updateRideStatus,functions:recordRideProgress,functions:setRideWaiting,functions:releaseFinishedDriverPresence,functions:adminListRides,functions:adminListReceipts,functions:adminGetCommissionDetails,hosting' --project alpha-ride-29708
    Assert-Command "Backend deployment failed. Builds are in $output; do not distribute them yet."
}
Write-Host "Both APKs and Play Store bundles are in $output. Real-device acceptance testing remains required."
Invoke-Item $output
