# SIKKA FLEET

Production-ready fleet and ERP operations application built with React, Express, MongoDB Atlas, Leaflet/OpenStreetMap, PWA support, GPS provider synchronization and geofence automation.

## Prerequisites

- Node.js 20 or newer
- MongoDB Atlas access
- The GPS map uses OpenStreetMap tiles. Readable postal-area locations use the locally imported GeoNames India dataset; an optional LocationIQ or Geoapify key can add street-level details.

## Install

```powershell
cd "D:\Sikka Fleet"
npm install
npm install --prefix frontend
npm install --prefix backend
```

The backend environment is already configured in `backend/.env`. Keep this file private and never commit it.

### GPS providers

WheelsEye and FleetX are selected per registered vehicle. Provider endpoints
and credentials are configured only on the backend; the frontend receives
neither URLs nor credentials. FleetX performs a credential login before each
sync, uses the returned bearer token for live data, and retries once after a
401 by logging in again. WheelsEye and FleetX sync independently, so a failed
provider does not prevent the other provider or overwrite the failed
provider's last-known GPS data.

Configure FleetX using `FLEETX_LOGIN_URL`, `FLEETX_LIVE_URL`,
`FLEETX_BY_NUMBER_URL`, `FLEETX_HISTORY_URL`, `FLEETX_BASIC_AUTH`,
`FLEETX_USERNAME`, `FLEETX_PASSWORD`, and optionally `FLEETX_TOKEN`. Sync
authentication always uses a fresh token from the login response; the optional
token value is only included in error redaction. Use the login/live/by-number
endpoint values supplied by FleetX. The history endpoint is not currently
called and should remain empty until FleetX confirms its correct URL. Run
`node backend/scripts/testFleetx.js` locally to test login, live fleet data,
and one registered FleetX vehicle; output masks configured values and does not
print bearer tokens.

FleetX response fields are normalized for vehicle number, coordinates, speed,
ignition, and GPS time. The integration currently supports the live-fleet
endpoint; the provided by-vehicle endpoint is not required for scheduled fleet
syncs.

Plant occupancy is derived from real GPS coordinates. DASNA uses a 300 m
geofence; Salt and Tea use 500 m geofences. Other plants use their configured
database radius.

## Maps and readable locations

Reverse geocoding runs only on the backend. Configure `GOOGLE_GEOCODING_API_KEY`
to use Google as the primary address source. If that lookup fails or is not
configured, the service uses OpenStreetMap Nominatim, followed by the imported
GeoNames India postal-area database. If none can resolve an address, current
GPS coordinates remain the explicit fallback.

OpenStreetMap Overpass is queried independently for nearby mapped features
within 100 metres. The closest named or addressable feature and its measured
distance are stored with the address. Results are cached in MongoDB at five
decimal places; concurrent requests for the same coordinates share one lookup.
The Overpass client uses bounded retries, a timeout, public endpoint failover,
and a shared request interval. GPS synchronization queues address resolution
without waiting for external geocoding.

Set `GEOCODER_USER_AGENT` to identify the application when using OpenStreetMap.
`NOMINATIM_REVERSE_URL` may point to a compatible service endpoint. Optional
`OVERPASS_API_URL` and `OVERPASS_FALLBACK_URL` values take precedence over the
built-in public Overpass endpoint list. Public OSM services are best-effort;
cached results and offline GeoNames data remain available during outages.

The backend never sends Google credentials to the browser. Configure
`GOOGLE_GEOCODING_API_KEY` in `backend/.env` and in the deployment environment.

### Import the GeoNames India postal file once

The upstream `IN.zip` archive includes the tab-delimited `IN.txt` postal-code
file and its license/readme. The importer validates the twelve-column rows,
prints a dry-run size estimate, checks the free-tier storage budget, creates
the 2dsphere index, and uses idempotent upserts. It does not remove other
collections or data.

From the repository root in PowerShell:

```powershell
Invoke-WebRequest -Uri "https://download.geonames.org/export/zip/IN.zip" -OutFile ".\IN.zip"
Expand-Archive -Path ".\IN.zip" -DestinationPath ".\geonames-india" -Force
npm --prefix backend run import:geonames -- --file "$PWD\geonames-india\IN.txt"
npm --prefix backend run import:geonames -- --file "$PWD\geonames-india\IN.txt" --apply
```

The first importer command is a dry run. Review its row count and storage
estimate before running the second command. The apply command requires
`MONGO_URI` (or `MONGODB_URI`) and optionally `MONGODB_DB_NAME` in
`backend/.env`; it prints the actual collection/index storage after import.
Remove the downloaded archive and extracted directory after the import if they
are no longer needed.

GeoNames postal-code data is licensed under CC BY 4.0. The app displays
attribution to GeoNames and the license.

The long-running local/Render backend stores uploaded map icons under
`backend/uploads/`. The Vercel serverless deployment stores them in MongoDB
instead because its function filesystem is not durable.

## Start development

```powershell
npm run dev
```

- Frontend: http://localhost:5173
- Backend: http://localhost:5000

The first administrator account is created from the private `ADMIN_USERNAME` and
`ADMIN_PASSWORD` environment variables. Set a strong password before starting the
backend for the first time. Do not put credentials in this README or commit them.

## Deploy to Vercel

Deploy this repository as a single Vercel project with the repository root as its
Root Directory. The root `vercel.json` builds the Vite frontend from `frontend/`
and publishes `frontend/dist`; `api/index.js` forwards `/api`, `/uploads`, and
`/share` requests to the Express application as serverless functions.

Use the root `npm run build` command and set the Output Directory to
`frontend/dist` (or leave it to `vercel.json`). Configure these environment
variables in Vercel for every required environment: `MONGO_URI` (or
`MONGODB_URI`), `MONGODB_DB_NAME`, `JWT_SECRET`, `ADMIN_USERNAME`,
`ADMIN_PASSWORD`, `WHEELSEYE_API_URL`, `WHEELSEYE_API_TOKEN`, `CRON_SECRET`,
`CRONJOB_API_KEY`, `CRONJOB_API_BASE`, `CRONJOB_JOB_ID`, and the eight
`FLEETX_*` variables listed above. External cron-job.org credentials and
provider connection details are server-side only. GPS synchronization does
not require cron-job.org job lookup; any configured scheduler can use the
protected sync endpoint. The backend also accepts the legacy cron aliases
`CRONJOB_ORG_API_KEY` and `CRON_JOB_ID` while existing deployments migrate.
`GOOGLE_GEOCODING_API_KEY`
enables primary Google reverse geocoding. The backend can use Nominatim and
Overpass without a key; set
`GEOCODER_USER_AGENT` and optionally configure the endpoint overrides described
above. The offline GeoNames address lookup requires no geocoder key.
The backend loads these values through one dotenv-backed config loader, trims
outer whitespace, and preserves characters such as `/` and `=` in secrets.
The frontend uses same-origin `/api` by default; only set the build-time
`VITE_API_BASE_URL` when deploying the API on a different origin. Set
`ALLOWED_ORIGINS` to a comma-separated list of exact trusted origins if the API
is called from a different domain; do not use `*`.

Vercel Functions do not keep a persistent scheduler process. The Dashboard
reads sync history and health from MongoDB and does not display scheduler
controls, scheduler status, or provider connection diagnostics. Missing or
unavailable cron-job.org configuration does not block the Dashboard or GPS
sync.

Generate a strong `CRON_SECRET` locally with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep the value private; do not put it in source control or frontend variables.
Add the same generated secret to `backend/.env` and Vercel. Any scheduler can
trigger a sync without a cron-job.org job ID:

* `GET https://fleet.sikkaind.com/api/sync/cron` with an `x-cron-secret` header
  (use this URL as the cron-job.org job target), or
* `POST https://fleet.sikkaind.com/api/internal/gps-sync` with `x-cron-secret`
  and optionally `x-sync-source: github-actions` or `internal`.

Both routes use the same shared lock, write run history/status to MongoDB's
`gps_sync_runs` collection, and update the database sync-health record. The
internal scheduler on a persistent Render host runs independently every 30
minutes. Vercel requires cron-job.org, GitHub Actions, or another external
scheduler to call one of the protected endpoints.

To use cron-job.org's optional status API, set `CRONJOB_API_KEY`,
`CRONJOB_API_BASE`, and `CRONJOB_JOB_ID`. These values do not control the sync
endpoint. Configure any scheduler to call the protected endpoint with the
`x-cron-secret` header:

```powershell
node backend/scripts/testCronJobOrg.js
```

The cron-job.org status test prints no API key. Set the API base URL to the
official cron-job.org API endpoint in the server environment and use the job ID
from the cron-job.org account.
Vercel's API function is configured for a maximum 300-second execution, subject
to the current Vercel plan's limits and usage. Do not deploy an additional
Render worker for this setup.

Icon uploads are stored in MongoDB when running on Vercel (up to 1 MB per image).
The Dashboard refreshes persisted sync state and fleet data while open. Verify
that Dashboard shows only business sync information, and use the admin-only
`GET /api/vehicles/consistency` endpoint to compare the Vehicle Registry,
Dashboard, and GPS Track counts. Dashboard widgets omit inactive registrations;
the consistency response reports both total and active registration counts.

## Local production build

```powershell
npm run build
$env:NODE_ENV="production"
npm start
```

Express serves the built frontend on port 5000 in production.

## Deploy

1. Deploy MongoDB Atlas and allow the application host IP/network.
2. Set all variables from `backend/.env.example` in the host environment.
3. Set `NODE_ENV=production`, `PORT=5000`, and a secure `JWT_SECRET`.
4. Build the frontend and start Express with `npm run build && npm start`.
5. Enable HTTPS. Cookies use the Secure flag in production.

## GPS synchronization

Manual Sync and the protected cron endpoint synchronize active Vehicle Registry
entries linked to WheelsEye. Vehicle numbers are normalized before matching;
inactive, deleted, duplicate, and unregistered provider rows are not persisted.
Ignored inactive and unregistered rows are logged separately and do not count
as synchronization errors. Sync results report active registrations, successful
updates, vehicles without GPS data, ignored records, and actual errors. A failed
or empty response does not replace the last good GPS data.

GPS synchronization supports WheelsEye and FleetX independently. The
Vehicle Registry is the source of truth for Dashboard and GPS Track vehicle
lists. Dashboard widgets include active registrations only; GPS Track and the
Vehicle Registry retain inactive vehicles. Vehicles without a GPS fix remain
visible in GPS Track with a `No GPS data` status.

Plant plans are automatically removed one hour after the vehicle's GPS-recorded
exit from that plant. Plans created after the recorded exit are not affected.
