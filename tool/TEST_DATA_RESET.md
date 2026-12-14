# Pre-launch test reset

Ordinary account deletion now offers explicit wallet clearance. The admin must confirm the complete phone, current balance and a 5–240 character reason. The backend clears the balance and writes one signed adjustment in the same transaction as the deletion fence. This does not transfer money or refund a driver. The old ledger, reason, administrator and account-deletion audit remain. Active rides and staff/self deletion stay blocked. The phone's role binding is released after successful cleanup, allowing registration with a new Firebase UID.

## Full test reset scope

`reset_test_data.cjs` defaults to a read-only inventory. It selects passenger/driver profiles and nested records, their Firebase Auth users, wallets/transactions, rides/receipts, offers, test recharge audit entries, notifications, phone bindings, OTP challenges, limits and user/driver uploaded files. Staff (admin or customerService claims), staff-owned records, platform settings, account-deletion audit and reset history are retained. Unknown collections are reported and left untouched. Old-UID deletion tombstones remain so stale tokens cannot recreate profiles.

This is destructive and is not an automatic backup/restore facility. Never run against a project containing live customer balances or trips. The project is fixed to alpha-ride-29708. Close both apps on all test phones and pause admin changes for the reset.

## Credentials and preview

Use the project owner's Windows computer. The Firebase Admin SDK needs application-default credentials. Use service-account impersonation rather than exporting a private key:

```powershell
gcloud auth application-default login --impersonate-service-account=486103357366-compute@developer.gserviceaccount.com --project=alpha-ride-29708
```

The signed-in owner needs permission to impersonate that service account, and the service account needs access to Firebase Auth, Firestore, Storage and Realtime Database. If permission is denied, stop and resolve access; do not paste tokens or service-account private keys into chat. Ordinary gcloud user ADC credentials do not work with Firebase Auth; see https://firebase.google.com/docs/admin/setup#test_with_gcloud_end_user_credentials .

Run `powershell -NoProfile -ExecutionPolicy Bypass -File .\tool\prepare_test_reset.ps1` after fetching the feature branch. This deploys all functions to activate the maintenance gate consistently plus the admin website, then prints an inventory. Answer **n** to deletion of the obsolete africa-south1 dispatch function. No APK rebuild is needed for these admin changes.

## Apply the reviewed inventory

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tool\prepare_test_reset.ps1 -Apply -PlanPath "C:\Users\YOUR_USER\Desktop\Alpha-Test-Reset-TIMESTAMP.json"
```

The script displays the project and requires typing `RESET alpha-ride-29708`. It enables maintenance, waits for the short cache to expire, fences old accounts, disables/revokes test logins, cancels test trips, removes the listed data and uploads, deletes those Auth accounts, then checks the listed Firestore paths are absent. It writes the reset audit and reopens the backend atomically. Storage generation checks prevent deleting replacements uploaded since preview.

On interruption, maintenance remains active; resume the **same** inventory. A concurrent apply is refused; after a forcibly closed process, allow three minutes for its lease to expire. A completed inventory is a no-op on repeat, so it cannot remove newly registered accounts. Fresh inventories expire after 24 hours; interrupted ones can be resumed. Do not delete the audit, maintenance document or inventory to bypass an error. Treat inventories as private files because they contain account and object identifiers.

After completion, sign out/reopen both apps and register fresh phone accounts. Driver documents and approval must be completed again. Check the reported unknown collections before claiming the project contains no other test data.
