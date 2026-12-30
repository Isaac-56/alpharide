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
# Match CI's Flutter SDK so newer tooling cannot silently migrate the Gradle wrapper.
$flutterVersionOutput = flutter --version --machine
Assert-Command 'Flutter version check failed.'
$flutterVersion = ($flutterVersionOutput -join "`n") | ConvertFrom-Json
if ($flutterVersion.frameworkVersion -ne '3.47.1') {
    throw "Flutter $($flutterVersion.frameworkVersion) is installed; the release workflow uses Flutter 3.47.1. Select that SDK before retrying."
}
function Restore-ReleaseGradleWrapper {
    $wrapper = 'android/gradle/wrapper/gradle-wrapper.properties'
    $committedLines = git show "HEAD:$wrapper"
    Assert-Command 'Could not read the committed Gradle wrapper.'
    $committed = ($committedLines -join "`n").TrimEnd() + "`n"
    if ($committed -notmatch '(?m)^distributionUrl=.*gradle-[0-9.]+-(bin|all)\.zip\s*$') {
        throw 'The committed Gradle distribution URL is invalid.'
    }
    $local = Get-Content -LiteralPath $wrapper -Raw
    if (($local -replace "`r`n", "`n").TrimEnd() -ne $committed.TrimEnd()) {
        $backup = Join-Path ([IO.Path]::GetTempPath()) ("alpha-gradle-wrapper-" + [guid]::NewGuid().ToString('N') + '.properties')
        Copy-Item -LiteralPath $wrapper -Destination $backup
        [IO.File]::WriteAllText((Join-Path (Get-Location).Path $wrapper), $committed, [Text.Encoding]::ASCII)
        Write-Host "Restored the committed Gradle wrapper. Local backup: $backup"
    }
    Write-Host ($committedLines | Where-Object { $_ -match '^distributionUrl=' })
}
foreach ($app in $apps) {
    Set-Location $app.Root
    git -c http.version=HTTP/1.1 -c http.lowSpeedLimit=100 -c http.lowSpeedTime=60 -c gc.auto=0 -c maintenance.auto=false fetch --no-tags origin '+refs/heads/feat/bird-whatsapp-otp:refs/remotes/origin/feat/bird-whatsapp-otp'
    Assert-Command 'Fetch failed. Local files were kept.'
    git -c gc.auto=0 -c maintenance.auto=false switch --detach origin/feat/bird-whatsapp-otp
    Assert-Command 'Checkout failed. Keep local changes.'
    if (-not (Test-Path 'android\key.properties')) { throw "Release signing is missing for $($app.Name)." }
    Restore-ReleaseGradleWrapper
}
# Use the same JDK as the existing release signing setup.
$javaBin = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin' } else { $null }
function Resolve-JavaTool([string]$Name) {
    if ($javaBin) {
        $candidate = Join-Path $javaBin ($Name + '.exe')
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    $command = Get-Command ($Name + '.exe') -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $candidate = Join-Path $env:ProgramFiles ('Android\Android Studio\jbr\bin\' + $Name + '.exe')
    if (Test-Path -LiteralPath $candidate) { return $candidate }
    throw "Java tool $Name is not available. Configure the existing Android Studio JDK."
}
$keytool = Resolve-JavaTool 'keytool'
$jarsigner = Resolve-JavaTool 'jarsigner'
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
    if ($app.Name -eq 'AlphaPlus') {
        flutter test --no-pub test/driver_presence_connection_test.dart
        Assert-Command 'Driver availability recovery regression failed.'
    }
    Restore-ReleaseGradleWrapper
    flutter build apk --release --no-pub --build-number=$BuildNumber --dart-define=ALPHA_APP_CHECK_DEBUG=false
    Assert-Command "APK build failed for $($app.Name)."
    Restore-ReleaseGradleWrapper
    flutter build appbundle --release --no-pub --build-number=$BuildNumber --dart-define=ALPHA_APP_CHECK_DEBUG=false
    Assert-Command "Bundle build failed for $($app.Name)."
    Copy-Item 'build\app\outputs\flutter-apk\app-release.apk' (Join-Path $output "$($app.Name).apk")
    $bundle = Join-Path $output "$($app.Name).aab"
    Copy-Item 'build\app\outputs\bundle\release\app-release.aab' $bundle
    $verification = & $jarsigner '-J-Duser.language=en' '-J-Duser.country=US' -verify $bundle
    Assert-Command 'Bundle signature verification failed.'
    if (($verification -join "`n") -notmatch 'jar verified') { throw "Unsigned bundle: $bundle" }
    $certificate = & $keytool '-J-Duser.language=en' '-J-Duser.country=US' -printcert -jarfile $bundle
    Assert-Command 'Bundle certificate check failed.'
    if (($certificate -join "`n") -notmatch '98:E9:53:55:D5:11:F6:8D:2D:C9:6A:75:80:00:6E:43:E1:C4:6A:2C:2E:2E:15:41:B0:1A:08:F4:6D:79:52:42') {
        throw "Bundle certificate does not match Alpha's release key: $bundle"
    }
}
Set-Location $passengerRoot
node tool/repair_android_release.cjs $projectsRoot --verify-signatures
Assert-Command 'APK signatures did not match the registered release certificate.'
if ($DeployBackend) {
    Write-Host 'Deploy only between test rides; all clients must be updated before starting the next test.'
    firebase deploy --only 'database,functions:passengerSearchPlaces,functions:passengerGetPlace,functions:passengerNearbyDrivers,functions:passengerAssignedDriverLocation,functions:prepareDriverAvailability,functions:createRide,functions:customerServiceCreateRide,functions:cancelRide,functions:customerServiceCancelRide,functions:scheduleRideDispatch,functions:notifyPendingDriverOffer,functions:processRideDispatch,functions:releaseOfflineDriverOffer,functions:retryRideDispatch,functions:acceptRideOffer,functions:rejectRideOffer,functions:expireRideOffers,functions:updateRideStatus,functions:recordRideProgress,functions:setRideWaiting,functions:releaseFinishedDriverPresence,functions:adminListRides,functions:adminListReceipts,functions:adminGetCommissionDetails,functions:submitDriverTopUp,functions:listDriverTopUps,functions:adminListDriverTopUps,functions:adminGetTopUpProof,functions:adminRejectDriverTopUp,functions:adminCreditDriverWallet,functions:adminDeleteAccount,hosting' --project alpha-ride-29708
    Assert-Command "Backend deployment failed. Builds are in $output; do not distribute them yet."
}
Write-Host "Both APKs and Play Store bundles are in $output. Real-device acceptance testing remains required."
Invoke-Item $output
