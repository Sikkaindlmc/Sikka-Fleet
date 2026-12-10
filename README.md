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

The backend loads environment variables from `backend/.env` (see
`backend/config/env.js`), not a root-level `.env`. Keep this file private and
never commit it. The backend development command watches `backend/.env` and
restarts automatically when it changes. Startup prints a FleetX configuration
status line with only set/missing indicators; it never prints environment values.

### GPS providers

WheelsEye and FleetX are selected per registered vehicle. Provider endpoints
and credentials are configured only on the backend; the frontend receives
neither URLs nor credentials. FleetX login tokens are cached in server memory,
sent as bearer tokens with the configured `clientid`, and refreshed with one
retry after HTTP 401 or 403. WheelsEye and FleetX sync independently, so a
failed provider does not prevent the other provider or overwrite the failed
provider's last-known GPS data.

Configure these FleetX variables in `backend/.env` for local development and
in Vercel's server-side Project Settings → Environment Variables for Preview
and Production:

```dotenv
FLEETX_BASE_URL=https://api.fleetx.io
FLEETX_LOGIN_URL=https://api.fleetx.io/api/v1/login
FLEETX_LIVE_URL=https://api.fleetx.io/api/v1/analytics/live
FLEETX_HISTORY_URL=https://api.fleetx.io/api/v2/trips/merged
FLEETX_CLIENT_ID=fleetxweb
FLEETX_USERNAME=
FLEETX_PASSWORD=
FLEETX_AUTH_HEADER=
FLEETX_DMS_BASE_URL=https://api.fleetx.io
FLEETX_BEARER_TOKEN=
```

Set `FLEETX_AUTH_HEADER` to the Basic value that works in Postman. The backend
sends it as `Authorization: Basic <value>` and trims whitespace, avoiding a
duplicate `Basic` prefix. Empty values and the
`<YOUR_BASIC_AUTH_IF_NEEDED>` placeholder are rejected with a clear server
configuration error. Keep credentials out of source control and frontend
variables. GPS Track requests FleetX history on demand when the selected period
has no matching local records; normal live syncs do not fetch trip history.

The CCTV page requests DVR recordings through the backend, uses Asia/Kolkata
dates and times, and accepts FleetX HTTP 200 or 202 responses. The optional
`FLEETX_DMS_BASE_URL` defaults to `https://api.fleetx.io`; the optional
`FLEETX_BEARER_TOKEN` is a server-only fallback token. CCTV page access is
controlled by the CCTV View permission. The page currently plays recorded
video only; it does not offer a separate live view.

FleetX live records are normalized and stored with the existing live GPS
records, including provider IDs, driver details, status, odometer, fuel and
extra attributes when supplied. GPS data is matched by vehicle number or a
unique registered provider/device identifier. Unmatched FleetX units are
upserted into unregistered live records and do not become business vehicle
registrations automatically. Run
`node backend/scripts/test-fleetx.js` from the repository root to verify login,
live vehicles, and today's history against FleetX (uses configured credentials
and prints only statuses, vehicle numbers, and history point count). The normal
protected sync endpoint is
`POST /api/sync` for an authenticated user with sync permission, or
`POST /api/internal/gps-sync` with `x-cron-secret` for a configured scheduler.
Verify the result at `GET /api/sync/status`, then confirm the vehicle in GPS
Track and ask Sikka AI for its latest location/status.

GPS Track shows separate WheelsEye and FleetX vehicle counts and provider
health. Provider errors are translated to plain-language messages; the browser
does not receive raw provider errors, response codes, credentials, or URLs.
Vehicles with no GPS data and duplicate-registration errors are identified
there by provider and registration number.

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

Locally, the backend runs both GPS providers once at startup and then every 30
minutes while it is running. Vercel continues to use the protected
`/api/sync/cron` endpoint. A GPS sync can only update registered vehicles linked
to that provider; register or link FleetX vehicles in Vehicle Registry to have
their GPS records appear in the live vehicle list. When FleetX returns data but
there are no linked registrations, GPS Track reports the received count and
explains that the records need to be linked.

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
`CRONJOB_API_KEY`, `CRONJOB_API_BASE`, `CRONJOB_JOB_ID`, and the FleetX
variables listed above. External cron-job.org credentials and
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

### GPS provider verification

1. Add the FleetX endpoint/client ID values and rotated `FLEETX_USERNAME`,
   `FLEETX_PASSWORD`, and `FLEETX_AUTH_HEADER` as server-only variables
   in Vercel Preview and Production. Do not use a `VITE_` variable. Redeploy
   after changing environment variables.
2. Register each vehicle with its actual GPS provider. In local development,
   run `node backend/scripts/test-fleetx.js` to check FleetX login, live data,
   and today's first-vehicle history, then
   trigger `POST /api/sync` while authenticated or call the protected
   `GET /api/sync/cron` endpoint with `x-cron-secret`.
3. Check `GET /api/sync/status`, GPS Track's separate provider status/count
   cards, provider filters, and per-vehicle GPS data. Compare plant/Outside
   widgets against GPS Track and query a current and historical date range.
4. To test isolation safely, use a Vercel Preview deployment with an
   intentionally incorrect FleetX password. Trigger one sync and verify
   WheelsEye can still complete, FleetX's last successful data remains visible
   as stale, and GPS Track displays a plain-language FleetX error. Restore the
   rotated credential and redeploy. Do not run this failure test in Production.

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
