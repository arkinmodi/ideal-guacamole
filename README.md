# Ideal Guacamole

A local prototype of the offline-first calorie tracker described in
[ARCHITECTURE.md](./ARCHITECTURE.md).

## Run locally

Use Node.js 22.22.2+, 24.15.0+, or 26+ and Docker with Compose.

```sh
docker compose up -d
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in Chrome or Firefox. If
your Compose installation provides the standalone command, use `docker-compose`.
The Compose service uses the official DynamoDB Local image and a named volume.
The API creates the application tables on first run.

Open [DynamoDB Admin](http://127.0.0.1:8001) to browse the `ideal-guacamole-*`
tables.

The frontend, API, and shared model use strict TypeScript. Run
`npm run typecheck` to check types. The build runs the same check before
bundling the frontend.

The app opens on the sign-in screen. Choose **Continue as guest** to try sample
foods, a recipe, and meal logs. In **Meals**, use **+** to find or create foods
and recipes. Select an item to log or edit it. Tap a logged meal to edit or
remove that row. Logging a recipe adds its ingredients as individual meals. Open
**Nutrition** for daily totals and progress toward your goals. Set calorie and
nutrient targets under **My Profile → Daily goals**. Enter 0 to turn off a goal.

Provision a local account from the terminal and enter a password when prompted.

```sh
npm run provision -- arkin "Arkin" "Modi" 2000
```

Enter your username and password on the sign-in screen. Signed-in changes go to
IndexedDB first and sync to DynamoDB Local. Guest data and each account have
separate browser stores.

The browser stores each food, recipe, ingredient, and meal in its own RxDB
document. RxDB pulls committed batches from `/api/sync/pull` into a temporary
collection, and the browser applies each batch to the IndexedDB collections
together. The outbox sends commands to `/api/sync/commands` and keeps pending
edits until their outcomes arrive in a pull.

Account workspaces keep today and the previous 89 local calendar days of meals
in IndexedDB. The weekly average covers the selected date and the six prior
calendar days. The app loads older meals for that view on demand and keeps them
in memory. Queued edits stay in IndexedDB until the server acknowledges them.

## Try offline startup

Stop the development server, then build and serve the PWA at the same address.

```sh
npm run build
npm run preview
```

Open a workspace online once and wait for the service worker to activate. Go
offline, reload, and log a meal. Go online again to sync account changes. If the
session expired while offline, sign into the same account to resume sync. When
returning to Vite development, unregister the preview service worker for
`localhost:5173` in your browser's developer tools to keep IndexedDB data and
load the development app.

The default endpoint is loopback HTTP. For local HTTPS, put `LOCAL_TLS_KEY` and
`LOCAL_TLS_CERT` in `.env.local`, pointing to the key and certificate files for
a browser-trusted localhost certificate. Then open
[https://localhost:5173](https://localhost:5173). Sign-in requires this option
in Safari. Browser storage is specific to the scheme, host, and port.

## Prototype storage

Each entity in the ER diagram has its own DynamoDB table. Sync writes the
affected rows and records a change log with the device's sync cursor. Subsequent
requests return updates after the browser's last applied revision. Opening a
historical view loads its requested date range. The browser loads a fresh view
on first sync or when the requested change history is unavailable. The API uses
the interface in [`server/storage.ts`](./server/storage.ts), and the DynamoDB
implementation lives in [`server/dynamodb/`](./server/dynamodb/).

The browser queues changes while offline and replays them in order when it
reconnects. The prototype runs on loopback and uses process-local sign-in rate
limiting.
