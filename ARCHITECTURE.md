Ideal Guacamole is an offline first calorie tracking progressive web
application.

## Features

- Log individual foods as you eat them.
- Log a one-off Quick Meal with calories and optional nutrients.
- Log all the foods in a saved recipe at once.
- Build a made-to-order recipe by choosing individual foods as ingredients, then
  log them together.
- Explore the app as a guest in demo mode with preloaded sample data. Accounts
  are provisioned on the server.

## Authorization and Authentication

Provision accounts on the server. Demo mode uses its own local data and runs
without an account session.

### Sign-in

Sign in with a username and password over HTTPS. Use a maintained Argon2id
library to hash and verify passwords. Store a unique `username` and the
library's encoded `password_hash`, which includes the salt and hashing
parameters, on `USER`. Rate-limit sign-in attempts.

After successful sign-in, create a `SESSION` with a fresh, cryptographically
random ID and the authenticated `user_id`. Set `expires_at` to a fixed UTC
deadline seven days (168 hours) after sign-in. Send the session ID in a
`Secure`, `HttpOnly`, `SameSite=Lax` cookie that expires at the same time. Use
HTTPS throughout the session and apply server-side CSRF protection to
state-changing requests.

### Sync and Logout

For every authenticated request, look up the cookie's `SESSION` and check its
expiration on the server. Use `SESSION.user_id` to authorize reads and writes
within that tenant. Keep session records and credential fields server-side. Sync
only `id`, `first_name`, `last_name`, `calorie_goal`, and the individual
nutrient goal fields from `USER` to IndexedDB.

Logout deletes the current session, clears its cookie, stops account sync, and
returns to the sign-in screen. If a session expires while the app is offline,
meal logging can continue in that account's local store. Resume sync after the
same user signs in again.

### Implementation References

- Argon2id parameters for the password hashing library.
  [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id)
- Session ID generation, cookie attributes, expiration, and logout.
  [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Framework protections and server-side validation for state-changing requests.
  [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## Technology Stack

- **Vite** provides the development server and builds the frontend.
  [Vite guide](https://vite.dev/guide/)
- **`vite-plugin-pwa`** generates the web app manifest and service worker for
  the installable app, which runs over HTTPS. The manifest defines the app name,
  icons, launch URL, and display mode. The service worker handles offline
  startup. [Vite PWA guide](https://vite-pwa-org.netlify.app/guide/)
- **RxDB** stores local data in IndexedDB and syncs changes with the server when
  connected. [RxDB project](https://github.com/pubkey/rxdb)
- **AWS DynamoDB** stores application data on the server.
- **Terraform** defines and provisions the AWS infrastructure.

## Infrastructure

Deploying and running the app must cost **$0**, using recurring free plans and
usage allowances.

```mermaid
architecture-beta
    service browser(internet)[Browser]
    service cdn(cloud)[CloudFront]

    group frontend[Frontend]
    service static_assets(server)[Static Asset Lambda] in frontend

    group backend[Backend]
    service api(server)[API Lambda] in backend
    service db(database)[DynamoDB] in backend

    junction frontend_route

    browser:R --> L:cdn
    cdn:T -- B:frontend_route
    frontend_route:R --> L:static_assets
    cdn:R --> L:api
    api:R --> L:db
```

### Request Routing

Serve the PWA and API on one HTTPS subdomain of `arkinmodi.com`. Add it to
CloudFront with a free, DNS-validated ACM certificate in `us-east-1` and point a
CNAME at the distribution through the existing DNS provider. Choose the hostname
before relying on offline logs because IndexedDB is scoped to the app's origin.

- The default route serves the frontend Lambda. Cache hashed assets long-term
  and revalidate HTML, the manifest, and the service worker.
- Route `/api/*` to the API Lambda with `CachingDisabled` and
  `AllViewerExceptHostHeader`. Forward cookies, headers, and query strings with
  the Lambda hostname as `Host`. Enable CloudFront's full method option for
  `POST` and enforce supported methods in Lambda. Check `Origin` against the
  public HTTPS origin on state-changing requests.

Both regional Lambda Function URLs use `AWS_IAM` and CloudFront origin access
control. For `POST` and `PUT`, send the hex-encoded SHA-256 body digest in
`x-amz-content-sha256`.

### Deployment and Cost

Upload Vite's `dist/` and a static-file handler directly as a Lambda ZIP. Check
the 50 MB zipped upload limit, the 250 MB uncompressed package limit, and the 6
MB buffered response limit per asset, including encoding overhead.

Use CloudFront's flat-rate Free plan and provisioned DynamoDB Standard within
its free allowance. The two functions share Lambda's recurring allowance. Lambda
and CloudWatch Logs can incur charges above their respective free limits.

### Infrastructure References

- [CloudFront custom domains](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/CNAMEs.html),
  [TLS requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html)
- [CloudFront origin request policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html),
  [cache policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html)
- [Lambda origin access](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-lambda.html),
  [Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)
- [CloudFront Free plan](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html),
  [Lambda pricing](https://aws.amazon.com/lambda/pricing/), and
  [Amazon DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/)

## Offline Startup

- Precache only app assets and bundled demo seed data on the first online visit.
  Keep sign-in and sync requests network-only.
- At launch, reopen the selected account or guest workspace. Show the sign-in
  screen when no workspace is selected. For account workspaces, cache meals for
  today and the preceding 89 local calendar days. Load older meals on demand for
  the selected date and its rolling seven-day average and keep that history in
  memory while viewed. Keep pending edits in RxDB until the server acknowledges
  them, including edits to meals outside the offline window.
- First sign-in and initial sync require a connection. Send queued changes when
  the server is reachable and the active account has a valid session.

RxDB stores profiles, food histories, foods, recipes, recipe ingredients, and
meals in separate collections. Account workspaces keep confirmed rows in these
collections and project unsynced edits from an outbox. The outbox sends commands
to the API. RxDB uses pull-only replication to deliver committed batches to a
temporary collection in each tab. The local write journal applies a batch to the
entity collections and publishes its revision and command acknowledgments after
those writes finish. The next pull starts from the last applied revision in
IndexedDB. The journal can finish interrupted commits before showing the
workspace.

## ER Diagram

```mermaid
erDiagram
    USER ||..o{ SESSION : has
    USER ||..o{ FOOD_HISTORY : owns
    USER ||..o{ FOOD : owns
    USER ||..o{ MEAL : owns
    USER ||..o{ RECIPE : owns
    USER ||--o{ RECIPE_INGREDIENT : owns

    FOOD_HISTORY ||..|{ FOOD : groups
    FOOD_HISTORY |o..|| FOOD : "points to latest"
    FOOD ||..o{ MEAL : "is logged in"

    RECIPE ||--o{ RECIPE_INGREDIENT : contains
    FOOD ||--o{ RECIPE_INGREDIENT : "is used in"
    RECIPE |o..o{ MEAL : groups

    USER {
        uuid id PK
        string username UK
        string password_hash
        string first_name
        string last_name
        int calorie_goal
        int? fat_goal
        int? saturated_fat_goal
        int? trans_fat_goal
        int? carbohydrate_goal
        int? dietary_fibre_goal
        int? soluble_fibre_goal
        int? insoluble_fibre_goal
        int? sugar_goal
        int? protein_goal
        int? cholesterol_goal
        int? sodium_goal
        int? potassium_goal
        int? calcium_goal
        int? iron_goal
        int? vitamin_a_goal
        int? vitamin_c_goal
        int? vitamin_d_goal
        int? vitamin_e_goal
        int? vitamin_k_goal
        int? vitamin_b1_goal
        int? vitamin_b2_goal
        int? vitamin_b3_goal
        int? vitamin_b5_goal
        int? vitamin_b6_goal
        int? vitamin_b7_goal
        int? vitamin_b9_goal
        int? vitamin_b12_goal
        int? choline_goal
        int? phosphorus_goal
        int? iodide_goal
        int? zinc_goal
        int? selenium_goal
        int? copper_goal
        int? magnesium_goal
        int? manganese_goal
        int? chromium_goal
        int? molybdenum_goal
        int? chloride_goal
        int? caffeine_goal
        int? taurine_goal
    }

    SESSION {
        string id PK
        uuid user_id FK
        datetime expires_at
    }

    FOOD_HISTORY {
        uuid id PK
        uuid user_id FK
        uuid latest_food_id FK
    }

    FOOD {
        uuid id PK
        uuid user_id FK
        uuid history_id FK
        datetime created_at
        datetime updated_at
        int? version
        boolean? is_hidden
        int calories
        string? manufacturer
        string name
        string? notes
        float serving_size
        int serving_size_units
        float fat
        float saturated_fat
        float trans_fat
        float carbohydrate
        float dietary_fibre
        float soluble_fibre
        float insoluble_fibre
        float sugar
        float protein
        float cholesterol
        float sodium
        float potassium
        float calcium
        float iron
        float vitamin_a
        float vitamin_c
        float vitamin_d
        float vitamin_e
        float vitamin_k
        float vitamin_b1
        float vitamin_b2
        float vitamin_b3
        float vitamin_b5
        float vitamin_b6
        float vitamin_b7
        float vitamin_b9
        float vitamin_b12
        float choline
        float phosphorus
        float iodide
        float zinc
        float selenium
        float copper
        float magnesium
        float manganese
        float chromium
        float molybdenum
        float chloride
        float caffeine
        float taurine
    }

    MEAL {
        uuid id PK
        uuid user_id FK
        datetime created_at
        datetime updated_at
        string category
        date consumed_on
        uuid food_id FK "cascade on food deletion"
        uuid? recipe_id FK "set null on recipe deletion"
        float quantity_consumed
    }

    RECIPE {
        uuid id PK
        uuid user_id FK
        string name
    }

    RECIPE_INGREDIENT {
        uuid user_id PK, FK
        uuid recipe_id PK, FK "cascade on recipe deletion"
        uuid food_id PK, FK "cascade on food deletion"
        float quantity
    }
```

### Server Persistence

Keep the ER entities as independent records. The API and sync service use a
storage interface for account, session, and workspace operations. The DynamoDB
adapter implements this interface so another database can use the same domain
records and API.

DynamoDB uses one table per entity. Users and sessions are keyed by ID. Food
histories, foods, recipes, and meals are keyed by user ID and record ID. Recipe
ingredients use the user ID, recipe ID, and food ID. A username lookup enforces
unique usernames, and separate sync records track account revisions and device
cursors.

Sync records replacements, deletions, and meal-count adjustments with each
committed account revision. The browser sends the last revision it applied, and
the server returns the changes after that point. First sync and missing history
use a fresh view. When the offline meal window rolls forward or an older day is
opened, sync also loads the newly requested meal rows.

Writes touch the affected rows and advance the sync cursor. Large changes are
staged in resumable chunks, and the change log becomes readable once the new
revision is committed.

### Tenant Ownership

Use the authenticated `user_id` to scope local data, search, sync, and cascades.
Related records must share that owner. The `USER` profile supplies the name and
daily calorie and nutrient goals. Seed the separate demo database with a local
profile whose `id` owns its sample data.

### Attribute Constraints

- Numeric values and serving counts are nonnegative. `FOOD.serving_size` is a
  positive amount in grams, millilitres, or counted servings, as defined by
  `serving_size_units`.
- Store calories per serving and other nutrients in grams per serving. Store and
  report unknown nutrients as zero.
- Store the daily calorie goal in kcal and each daily nutrient goal in whole
  nanograms in its own `<nutrient>_goal` field. Display nutrient goals in the
  same unit as the daily total. A missing or zero goal is unset.
- Store meal and ingredient quantities in their food's unit. Convert food
  servings by multiplying the serving count by `FOOD.serving_size`.
- Calculate each meal's calories as
  `(FOOD.calories / FOOD.serving_size) * MEAL.quantity_consumed`. Sum the rows
  to get a recipe group's total.

### Food Revision History

Save a new history and its first `FOOD` together, with `latest_food_id` pointing
to that row. Users can select earlier versions from the history.

- **Edit in place.** Keep the `food_id` and version number. Referencing meals
  and ingredients use the edited values, including any change to the unit.
- **Create a new version.** Insert a new `food_id` under the same history. The
  row is selectable locally and shows **Pending sync** until numbered. When sync
  first accepts it, assign the next version number and advance `latest_food_id`
  together. Retries reuse the assigned number. Concurrent versions are both
  saved, and the last one accepted becomes the default. Existing meal and
  ingredient rows keep their original `food_id`.

The sync service sets `latest_food_id` to a `FOOD` whose `history_id` equals
`FOOD_HISTORY.id` and whose `user_id` matches the authenticated owner. In SQL,
reference `FOOD (user_id, history_id, id)` from
`FOOD_HISTORY (user_id, id, latest_food_id)` using a matching unique key on
`FOOD`.

### Deletion

- Users can delete individual meals. Deleting a Quick Meal also deletes its
  private `FOOD` and `FOOD_HISTORY` in the same operation.
- Deleting a food version cascades to its meals and recipe ingredients. Show the
  affected meal count and ask for confirmation when there are any. If deleting
  the latest version, point to the latest remaining version. Delete the history
  with its last version.
- Deleting a recipe cascades to its ingredients and clears `MEAL.recipe_id`. If
  it has logged meals, warn that they will appear individually and ask for
  confirmation.

### Food Search

`searchFoods(query)` searches the active user's latest visible versions by name,
manufacturer, and notes, case-insensitively. Return `food_id`, `name`,
`calories`, `serving_size`, and `serving_size_units`.

Use `latest_food_id` to identify current versions and list earlier versions
separately. A food is visible when `is_hidden` is omitted or false. Exclude
hidden foods from meal search, previous-version results, and recipe ingredient
pickers.

### Dates and Times

Store `MEAL.consumed_on` as the selected calendar date in `YYYY-MM-DD` format.
Filter daily views and offline meal windows by date with an inclusive start and
exclusive end. Store creation and update timestamps in UTC.

### Quick Meal Logging

A Quick Meal creates a `MEAL`, a private `FOOD` with `is_hidden` set to true,
and its `FOOD_HISTORY` in one operation. The meal is the only entry that can use
that food. The food's serving size and the consumed quantity are both one
serving, so the entered calories and optional nutrients describe the whole meal.
Editing the entry in the diary saves its date, category, and food details
together.

### Recipe Logging

- Save meals to IndexedDB through RxDB before syncing and report local failures.
- Ask for a serving count and create one `MEAL` per ingredient with its
  `food_id`, `recipe_id`, and
  `quantity_consumed = RECIPE_INGREDIENT.quantity * servings`. Past logs use
  their stored rows. Recipe edits apply to future logs.
- Empty recipes can be stored. Prompt for ingredients in the editor and when
  logging an empty recipe. An empty recipe creates zero meal rows.
- Per user, group recipe logs by the calendar date, meal category, and
  `recipe_id`. Use one group per combination and scale portions with the serving
  count.
- Derive each recipe meal's ID from `user_id`, `consumed_on`, `category`,
  `recipe_id`, and `food_id`. Keep the selected date and ingredient amounts with
  the queued command so retries use the same IDs. Insert missing rows and set
  existing quantities to the calculated amounts.
- Show each logged ingredient as its own row, grouped by category and sorted by
  creation time. Edit or delete that row independently. When a recipe ingredient
  moves to another day or category, save it under the new deterministic key.
  Reject the move if that ingredient is already logged for the same recipe at
  the destination.
