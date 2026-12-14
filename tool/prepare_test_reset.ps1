param([switch]$Apply, [string]$PlanPath)
$ErrorActionPreference = "Stop"
$project = "alpha-ride-29708"
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo
if (-not $PlanPath) {
    $PlanPath = Join-Path ([Environment]::GetFolderPath("Desktop")) ("Alpha-Test-Reset-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".json")
}
if ($Apply) {
    if (-not (Test-Path $PlanPath)) { throw "Pass the exact preview inventory using -PlanPath." }
    Write-Host "This permanently removes the test data listed in $PlanPath. Staff and settings are preserved."
    Write-Host "Close AlphaRide and Alpha Plus on ALL test phones. Do not recharge wallets or edit accounts during the reset."
    $confirmation = Read-Host "Type RESET alpha-ride-29708 to apply this inventory"
    if ($confirmation -cne "RESET alpha-ride-29708") { throw "Reset cancelled; no changes made." }
    node "$PSScriptRoot\reset_test_data.cjs" --plan $PlanPath --apply --confirm $project
    if ($LASTEXITCODE -ne 0) { throw "Reset interrupted. Keep the inventory and send the error. Do not start a different reset." }
    return
}
Push-Location "$repo\functions"
try {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
} finally { Pop-Location }
node --test "$repo\functions\test\admin_account_logic.test.js" "$repo\functions\test\test_reset_gate.test.js" "$PSScriptRoot\test\reset_test_data.test.cjs"
if ($LASTEXITCODE -ne 0) { throw "Reset safety tests failed." }
Write-Host "Deploying the admin balance-clearance option and reset maintenance checks."
Write-Host "If Firebase asks to delete processRideDispatch(africa-south1), answer n."
firebase deploy --only "functions,hosting" --project $project
if ($LASTEXITCODE -ne 0) { throw "Deployment failed. No reset was started." }
node "$PSScriptRoot\reset_test_data.cjs" --plan $PlanPath
if ($LASTEXITCODE -ne 0) { throw "Preview failed. No test data was deleted. Check application-default credentials and send the error." }
Write-Host "Preview saved: $PlanPath"
Write-Host "Review these counts before running this script with -Apply -PlanPath and that exact path."
