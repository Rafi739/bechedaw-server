# Bechedaw API

A modular Node.js and Express API foundation for Bechedaw.com. The project uses TypeScript, MongoDB's official Node.js driver, environment validation, and Better Auth for the initial authentication foundation.

## Requirements

- Node.js 24 or later
- npm
- MongoDB for database-backed modules

## Setup

Install dependencies:

```powershell
npm install
Copy-Item .env.example .env
```

Replace the MongoDB placeholders and set a private Better Auth secret in `.env`, then run:

```powershell
npm run dev
```

The development default is `http://127.0.0.1:4000`; production defaults to binding `0.0.0.0` so a hosting platform can reach the server. `GET /api/health` is a liveness endpoint and returns the service status and timestamp. It does not expose database details.

The server connects to MongoDB and verifies the connection with a ping before listening in every environment. It reads `MONGODB_URI` and `MONGODB_DB_NAME` from `.env` (or the process environment) and will not start if either value is missing or the connection fails. Database modules should obtain the shared database via `getDatabase()` from `src/config/database.ts`.

MongoDB connections require TLS in production. The server enables the official driver's `tls` option for production connections without weakening certificate validation; development retains the driver's normal URI-based TLS behavior.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | HTTP port (1–65535) |
| `HOST` | `127.0.0.1` in development; `0.0.0.0` in production | Interface to bind; an explicit value overrides the environment default |
| `MONGODB_URI` | — | MongoDB Atlas connection string; required |
| `MONGODB_DB_NAME` | — | Database name; required |
| `BETTER_AUTH_URL` | — | Backend base URL used by Better Auth; required |
| `BETTER_AUTH_SECRET` | — | Private Better Auth encryption/signing secret; at least 32 characters |
| `CORS_ORIGINS` | `http://localhost:3000` | Comma-separated allowed frontend origins; must be explicit in production |
| `GEMINI_API_KEY` | — | Optional private Google Gemini API key; required to enable the shopping assistant |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model used by the backend shopping assistant |
| `SSLCOMMERZ_STORE_ID` | — | SSLCommerz store ID; required with the password and callback base URL to enable payments |
| `SSLCOMMERZ_STORE_PASSWORD` | — | Private SSLCommerz store password; keep it in `.env` or deployment secrets |
| `SSLCOMMERZ_SANDBOX` | `true` | `true` uses SSLCommerz sandbox; set `false` only with production credentials |
| `SSLCOMMERZ_CALLBACK_BASE_URL` | — | Public backend HTTP(S) origin (no path) used to construct provider callbacks; HTTPS is required in production |

`.env.example` contains placeholders only. Keep real credentials in the ignored `.env` file or deployment secrets, never in source control.

Generate a secret locally with Node.js and store the output in `.env` or your deployment secret manager:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

## Scripts

```text
npm run dev        Start in watch mode
npm run build      Compile TypeScript to dist/
npm start          Run the compiled server
npm run lint       Run ESLint
npm run typecheck  Run TypeScript without emitting
npm test           Run database-free tests
```

## Architecture

- `src/config`: validated environment and shared MongoDB connection
- `src/middlewares`: centralized 404 and error handling
- `src/modules`: feature modules for health, auth, category, listing, seller applications, orders, payments, reviews, admin dashboard analytics, and user management
- `src/routes`: API route composition under `/api`
- `src/types`: shared API types
- `src/utils`: shared HTTP errors

## Authentication foundation

Better Auth is mounted at `/api/auth` using its supported Node handler. It uses the shared MongoDB database and the official MongoDB adapter. The JWT plugin is enabled. Its signing keys are stored by the adapter in MongoDB.

New users receive the `buyer` role by default. The `role` field is not accepted as client input, so registration cannot self-assign `seller` or `admin`. Role changes are restricted to trusted server-side workflows. `CORS_ORIGINS` is also used as Better Auth's trusted-origin list.

Auth cookies use the `Secure` attribute in production and remain compatible with local HTTP development. Configure `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, and `CORS_ORIGINS` for each environment. The auth instance is initialized on the first auth request and reuses the shared database connection; server startup still requires a successful MongoDB connection.

## Gemini shopping assistant

`POST /api/ai/assistant` accepts a single strict JSON field, `message` (trimmed, 1–1,000 characters); conversation history and client-provided listing data are not accepted. The API key remains on the backend in `GEMINI_API_KEY`; configure `GEMINI_MODEL` to select a different Gemini model. Leaving the key blank disables the feature and requests receive HTTP 503.

Example request:

```json
{
  "message": "I'm looking for a used camera in Dhaka."
}
```

Successful responses have this structure:

```json
{
  "answer": "I found a few options that may fit.",
  "recommendations": [
    {
      "id": "64b64c2f0f7a4f2c8a9b1234",
      "title": "Used camera",
      "price": 250,
      "condition": "good",
      "location": "Dhaka"
    }
  ]
}
```

The assistant searches through the existing public listing service, which limits results to active, unreserved listings. Gemini receives at most eight sanitized listing snapshots without seller or buyer identity and selects listings by ID. IDs are checked against those exact database results, duplicate and unknown IDs are discarded, and returned listing details are always reconstructed from the database. Gemini's generated prose is never returned: the server supplies the `answer`, so product names, prices, availability, sellers, and marketplace policy cannot be asserted from generated text. If there are no selected public listings, the API responds with an empty `recommendations` array and clearly states that no matches were found. Provider failures return a generic server error without exposing provider details.

The endpoint is limited to 20 requests per IP address per 15-minute window and returns HTTP 429 when the limit is exceeded. This in-memory limit is per server process; multi-instance deployments should also use a shared gateway or distributed limiter. Proxy trust is disabled by default, so forwarded headers such as `X-Forwarded-For` do not affect client IPs. Requests arriving through a reverse proxy will therefore share the proxy connection's IP unless trust is explicitly configured for known proxy addresses/hops in a future deployment-specific change; do not trust arbitrary forwarded headers.

The backend uses Google's official `@google/genai` SDK. Keep `GEMINI_API_KEY` in server environment/deployment secrets only; `.env.example` contains a blank placeholder.

## Category and listing modules

The category API uses the existing `categories` collection and exposes:

| Method | Endpoint | Access |
| --- | --- | --- |
| `GET` | `/api/categories` | Public; active categories only |
| `POST` | `/api/categories` | Authenticated admin |
| `PATCH` | `/api/categories/:id` | Authenticated admin |
| `DELETE` | `/api/categories/:id` | Authenticated admin |

`GET /api/categories` accepts an optional `limit` from 1 to 100 (default 50) and returns `{ "items": [...] }`, sorted by category name. Category writes use strict Zod input schemas; create accepts `name`, `slug`, optional `description`/`imageUrl`, and optional `isActive`, while patch accepts a non-empty subset. Duplicate slugs return 409. Deletion returns 409 while any listing references the category; invalid IDs return 400 and missing categories return 404.

Example admin request and response:

```http
POST /api/categories
Content-Type: application/json

{"name":"Cameras","slug":"cameras","description":"Cameras and accessories"}
```

```json
{
  "item": {
    "_id": "64b64c2f0f7a4f2c8a9b1234",
    "name": "Cameras",
    "slug": "cameras",
    "description": "Cameras and accessories",
    "isActive": true,
    "createdAt": "2026-01-02T03:04:05.000Z",
    "updatedAt": "2026-01-02T03:04:05.000Z"
  }
}
```

The listing module provides typed schemas and a repository for the existing `listings` collection, plus these API routes:

| Method | Endpoint | Access |
| --- | --- | --- |
| `GET` | `/api/listings` | Public; active listings only |
| `GET` | `/api/listings/:id` | Public; active listings only |
| `POST` | `/api/listings` | Authenticated sellers |
| `PATCH` | `/api/listings/:id` | Authenticated owner-seller |
| `DELETE` | `/api/listings/:id` | Authenticated owner-seller |
| `GET` | `/api/admin/listings/moderation` | Authenticated admins |
| `GET` | `/api/admin/listings/moderation/:id` | Authenticated admins |
| `PATCH` | `/api/admin/listings/moderation/:id/approve` | Authenticated admins |
| `PATCH` | `/api/admin/listings/moderation/:id/reject` | Authenticated admins |

Public listing queries accept `page` (default `1`, maximum `1,000,000`), `pageSize` (default `20`, maximum `100`), `search` (title/description text search), `categoryId`, `condition`, and `sort` (`newest`, `price-asc`, or `price-desc`). Responses include `items` and pagination metadata (`page`, `pageSize`, `totalItems`, and `totalPages`). Invalid IDs and query values receive a validation error; listings that are not active are not exposed by public reads.

Seller write routes require the verified Better Auth session and `seller` role. The seller ID comes only from `request.auth.user.id`; strict request schemas reject client-supplied `sellerId`, status, and moderation metadata. New listings use the `draft` status and stay private until an admin approves them. Sellers cannot choose status or moderation metadata, or update/delete another seller's listing. Editing a draft keeps it in the queue; editing an active listing resets it to `draft` and clears its previous review metadata so the changed content is reviewed again. Rejected, sold, and archived listings cannot be edited through `PATCH`. Sellers receive HTTP 409 if they try to delete a sold or reserved listing, or any listing with order or review history; the check and deletion run in a MongoDB transaction.

Admin moderation routes require the verified Better Auth session and `admin` role. The queue contains draft listings only and uses the same safe pagination bounds, ordered newest first. Detail lookup is limited to listings awaiting review. Approval transitions `draft` to `active`; rejection transitions `draft` to `rejected` and requires a trimmed reason of 20–1000 characters. Each decision stores the reviewer ID from `request.auth.user.id` and the review timestamp. Only `draft` listings can transition, so sold, archived, active, rejected, or already-reviewed listings cannot be moderated again. The conditional single-document update makes concurrent decisions atomic: only one can match `status: "draft"`; subsequent decisions receive a conflict. No multi-document transaction is needed.

Listing slug uniqueness and text-search/filter indexes are initialized once before the service's first listing API operation; failures prevent the operation and may be retried. Indexes are not created on each repository operation. The category and listing repositories continue to expose explicit index methods for deployment migrations, and importing these modules does not connect to MongoDB.

## Admin dashboard analytics

`GET /api/admin/dashboard/overview` returns aggregate-only statistics for the admin dashboard. It requires a verified Better Auth session with the `admin` role; guests receive 401 and buyers/sellers receive 403. The endpoint accepts no filters and does not return user records or private account, order, or payment fields.

The response is wrapped as `{ "overview": { ... } }` and contains:

- `users`: total, buyer, seller, and admin counts.
- `sellerApplications.pending`.
- `listings`: total and counts for the existing `draft`, `active`, `rejected`, `sold`, and `archived` states. `pendingModeration` is a convenience count equal to `draft`, because draft is the current moderation-queue state.
- `orders`: total and counts for pending, confirmed, delivered, cancelled, and rejected states.
- `reviews`: total and average rating (zero when there are no reviews).
- `payments`: total, pending, verified successful count, and verified successful amount in BDT. A payment contributes to successful totals only when its status is `succeeded` and it has a server-recorded `verifiedAt` date.
- `daily`: order counts, verified successful payment counts and amounts, and listing creation counts for the last seven UTC calendar days, including today. Missing dates are returned with zero values.

The module uses MongoDB aggregation pipelines against the existing Better Auth `user`, `sellerApplications`, `listings`, `orders`, `reviews`, and `payments` collections; it does not fetch whole collections into application memory. Independent aggregation queries run concurrently. Date-query indexes for listing creation, order creation, and verified payment dates are initialized on the first dashboard request; index or aggregation errors use the central error handler and are not exposed to clients. Dashboard tests use injected collection ports and verify pipeline constraints, response mapping, authorization, empty results, missing dates, and safe errors; they do not prove aggregation performance or index use against production-sized MongoDB data.

## Admin user management

The admin user-management routes read and update the existing Better Auth `user` collection. Every endpoint requires a verified Better Auth session and the `admin` role; unauthenticated requests receive 401 and buyers/sellers receive 403.

| Method | Endpoint | Access |
| --- | --- | --- |
| `GET` | `/api/admin/users` | Admin; paginated search and role-filtered user list |
| `GET` | `/api/admin/users/:id` | Admin; safe user profile |
| `PATCH` | `/api/admin/users/:id/role` | Admin; change an eligible role |

`GET /api/admin/users` supports `page` (default `1`, maximum `1,000,000`), `limit` (default `20`, maximum `100`), `search` (case-insensitive literal match against name or email, up to 100 characters), and `role` (`buyer`, `seller`, or `admin`). Results are ordered newest first with a stable ID tie-breaker. Account-status filtering is not exposed because the current Better Auth user schema has no supported account-status field.

List responses contain `items` and pagination metadata:

```json
{
  "items": [
    {
      "id": "64b64c2f0f7a4f2c8a9b1234",
      "name": "Ayesha Rahman",
      "email": "ayesha@example.test",
      "role": "buyer",
      "createdAt": "2026-01-02T03:04:05.000Z",
      "emailVerified": true
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "totalItems": 1,
    "totalPages": 1
  }
}
```

`GET /api/admin/users/:id` returns `{ "user": { ...safe profile fields... } }`. `PATCH /api/admin/users/:id/role` accepts only `{ "role": "buyer" | "seller" | "admin" }` and returns the updated safe profile. Additional fields such as email, password, verification state, and account status are rejected. Role updates condition on the current stored role. Admins cannot remove their own admin role. The endpoint cannot grant seller role; new seller roles remain exclusive to the existing approved seller-application workflow. Admins may revoke a seller role by changing it to buyer.

The installed Better Auth version is 1.7.30, and the current auth configuration enables its JWT plugin but does not configure the admin/ban plugin or an account-ban field. Therefore, account suspension and suspension-status filtering are intentionally not implemented. Express authorization resolves sessions with `disableCookieCache: true`, so subsequent protected API requests see the current database role; this module does not revoke sessions or previously issued JWTs for external consumers.

## Order management

The order module permits one pending order per second-hand listing at a time. Buyers cannot choose the buyer or seller ID, price, quantity, or listing snapshot; the buyer comes from the verified Better Auth session, while seller and snapshot fields are copied from the listing. Quantity is fixed at one.

| Method | Endpoint | Access |
| --- | --- | --- |
| `POST` | `/api/orders` | Authenticated buyers; place an order for an active listing |
| `GET` | `/api/orders/my` | Authenticated buyers; list their orders |
| `GET` | `/api/orders/:id` | Authenticated buyer or seller on that order |
| `GET` | `/api/seller/orders` | Authenticated sellers; list their orders |
| `PATCH` | `/api/seller/orders/:id/confirm` | Owning seller; confirm a pending order |
| `PATCH` | `/api/seller/orders/:id/reject` | Owning seller; reject a pending order |
| `PATCH` | `/api/seller/orders/:id/deliver` | Owning seller; mark a confirmed order delivered |
| `PATCH` | `/api/orders/:id/cancel` | Owning buyer; cancel a pending order |

Supported transitions are `pending` to `confirmed`, `rejected`, or `cancelled`, and `confirmed` to `delivered`. Rejected, cancelled, and delivered orders are terminal. Repeated and invalid transitions return a conflict. Owners are always derived from the verified session and repository updates also condition on the expected owner and current status.

Order creation reserves an active listing using an atomic conditional listing update and inserts its pending order in the same MongoDB transaction. A reservation remains active but is hidden from public listing reads and blocks seller edits/deletion. Seller confirmation atomically changes the order to `confirmed`, marks the listing `sold`, and clears the reservation. Seller rejection or buyer cancellation atomically changes the order and releases the reservation. Thus a listing is not marked sold before confirmation, and only one buyer can reserve it at a time.

Transactions require MongoDB transaction support, such as a replica set or sharded cluster. Order creation and state changes intentionally have no non-transactional fallback; unsupported deployments fail instead of allowing partially updated order/listing state. Database-free tests use injected repositories and an in-memory transaction harness; they validate application logic but do not prove live MongoDB transaction or concurrency behavior. Order and listing indexes are initialized once before order operations, and index failures block those operations.

## Payments

The payment module integrates with SSLCommerz's hosted checkout. Leave `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, and `SSLCOMMERZ_CALLBACK_BASE_URL` blank to keep payment unavailable; the sandbox flag alone does not enable checkout. To enable it, obtain an SSLCommerz store ID and password for the chosen environment, set `SSLCOMMERZ_SANDBOX=true` for sandbox or `false` for live credentials, and configure `SSLCOMMERZ_CALLBACK_BASE_URL` as a publicly reachable backend origin. Use credentials issued for the matching sandbox or production environment, and do not put credentials in source control. The provider API hosts are `https://sandbox.sslcommerz.com` and `https://securepay.sslcommerz.com`; checkout and validation paths follow SSLCommerz's official SDK (`/gwprocess/v4/api.php` and `/validator/api/validationserverAPI.php`). See the [official SSLCommerz PHP SDK](https://github.com/sslcommerz/SSLCommerz-PHP) and [Java SDK](https://github.com/sslcommerz/SSLCommerz-Java) for provider protocol details.

| Method | Endpoint | Access |
| --- | --- | --- |
| `POST` | `/api/payments/initialize` | Authenticated buyer; initializes checkout for their pending order |
| `POST` | `/api/payments/callbacks/success` | SSLCommerz signed success redirect; server-side validated |
| `POST` | `/api/payments/callbacks/failure` | SSLCommerz signed failure callback |
| `POST` | `/api/payments/callbacks/cancel` | SSLCommerz signed cancellation callback |
| `POST` | `/api/payments/callbacks/ipn` | SSLCommerz signed IPN; server-side validates success |

The callback origin creates these URLs, which must be reachable by SSLCommerz:

| Callback | URL |
| --- | --- |
| Success redirect | `POST {SSLCOMMERZ_CALLBACK_BASE_URL}/api/payments/callbacks/success` |
| Failure redirect | `POST {SSLCOMMERZ_CALLBACK_BASE_URL}/api/payments/callbacks/failure` |
| Cancel redirect | `POST {SSLCOMMERZ_CALLBACK_BASE_URL}/api/payments/callbacks/cancel` |
| IPN | `POST {SSLCOMMERZ_CALLBACK_BASE_URL}/api/payments/callbacks/ipn` |

`POST /api/payments/initialize` requires a verified buyer session. Its strict body accepts the order ID and shipping/contact details only; buyer name/email come from the session, while amount and currency (`BDT`) come from the stored order. A buyer can initialize payment only for their own pending order. SSLCommerz currently accepts BDT amounts from Tk 10.00 through Tk 500,000.00; unsupported precision and amounts outside those limits are rejected. The server first commits a pending payment record, then initializes provider checkout and saves the returned URL before responding. Provider initialization failures release the pending-order slot. Concurrent attempts are constrained by a unique partial index allowing one pending payment per order.

The success redirect and IPN must pass SSLCommerz's signed callback check and server-to-server validation using `val_id`; transaction ID, amount, and currency are compared exactly with the stored payment before the order is marked paid. Failure and cancellation callbacks require the official `verify_sign`/`verify_key` signature and must match the stored transaction amount and currency. Browser redirects alone cannot mark an order paid. Callbacks are idempotent and all payment/order state writes use the same MongoDB session in a transaction.

Payment initialization and callback writes require MongoDB transaction support (replica set or sharded cluster). A process interruption after reserving the pending payment but before saving the provider URL can leave an in-progress payment requiring operational reconciliation; the module does not automatically retry that provider request. If a verified provider success arrives after an order has become ineligible, the payment and order are recorded for review rather than silently fulfilling the order; this foundation does not implement refunds or manual reconciliation endpoints. Buyer cancellation and seller rejection are blocked after an order is marked paid.

Payment tests inject provider responses and in-memory repositories; they do not prove live SSLCommerz credentials, actual provider callback delivery/signatures, or MongoDB transaction/concurrency behavior. Complete sandbox-to-production verification with real provider accounts and a replica-set deployment before enabling live checkout.

## Reviews

The review module lets a buyer leave one review for an order after it reaches `delivered`. The service derives the buyer from the verified Better Auth session and derives listing and seller IDs from the stored order and listing. The request schema accepts only `orderId`, `rating` (integer from 1 to 5), and a trimmed `comment` (1–2,000 characters); additional fields such as `buyerId`, `sellerId`, and `listingId` are rejected. Buyers cannot review their own listings.

| Method | Endpoint | Access |
| --- | --- | --- |
| `POST` | `/api/reviews` | Authenticated buyer; create one review for a delivered order |
| `GET` | `/api/listings/:id/reviews` | Public; list reviews for active, unreserved or sold listings |

Create a review with:

```json
{
  "orderId": "64b64c2f0f7a4f2c8a9b1234",
  "rating": 5,
  "comment": "Accurately described and in great condition."
}
```

The public listing route accepts `page` (default `1`, maximum `1,000,000`) and `pageSize` (default `20`, maximum `100`). Reviews remain viewable after a listing is sold, which is necessary because reviews can only be created after delivery; active listings with an outstanding order reservation and non-public draft/rejected/archived listings are not exposed through this endpoint. Its response contains `items` and pagination metadata. Public review items include the review ID, rating, comment, reviewer display name, and creation time; buyer/seller IDs, order ID, and email are not returned. Reviews are ordered newest first with a stable ID tie-breaker.

Review creation inserts the review and updates the listing's `averageRating` and `reviewCount` in one MongoDB transaction using the same client session. A unique index on `orderId` prevents concurrent duplicate reviews; listing and buyer indexes support review lookup. Index creation is initialized before review operations. The transaction requires MongoDB transaction support (a replica set or sharded cluster); there is deliberately no non-transactional fallback. The unit tests use injected repositories and an in-memory transactional harness to test service behavior, rollback, and competing requests, but they do not prove real MongoDB transaction isolation or index behavior. Validate those guarantees against a replica-set integration environment before production use.

## Seller application workflow

The seller application module uses the `sellerApplications` collection and Better Auth's existing singular `user` collection. Its API is:

| Method | Endpoint | Access |
| --- | --- | --- |
| `POST` | `/api/seller-applications` | Authenticated buyers |
| `GET` | `/api/seller-applications/mine` | Authenticated applicant |
| `GET` | `/api/admin/seller-applications` | Authenticated admins |
| `GET` | `/api/admin/seller-applications/:id` | Authenticated admins |
| `PATCH` | `/api/admin/seller-applications/:id/approve` | Authenticated admins |
| `PATCH` | `/api/admin/seller-applications/:id/reject` | Authenticated admins |

Submission accepts only the applicant's `fullName`, `phone`, `address`, and `reason`; the verified session supplies `userId`, and clients cannot set status or review fields. The service rejects non-buyers and duplicate pending applications. `GET /mine` returns the authenticated user's application history, including after approval changes their role to seller. Admin listing supports `page` (default 1, maximum 1,000,000), `pageSize` (default 20, maximum 100), and optional `status` (`pending`, `approved`, or `rejected`); it defaults to the pending queue. List responses include `items` and pagination metadata.

Example submission:

```json
{
  "fullName": "Ayesha Rahman",
  "phone": "+880 1712-345678",
  "address": "12 Example Road, Dhaka",
  "reason": "I want to offer quality products to customers in my community."
}
```

Successful submission responds with `{ "id": "<application-id>" }`. `GET /api/seller-applications/mine` returns `{ "items": [...] }` for the verified session user; admins receive paginated `{ "items": [...], "pagination": { "page", "pageSize", "totalItems", "totalPages" } }`.

Approval takes no body. Rejection requires a strict JSON body with a meaningful `rejectionReason`:

```json
{
  "rejectionReason": "The application does not include enough sourcing information."
}
```

Only admins may review applications, and applicants cannot review their own application.

Approval updates the pending application and the applicant's Better Auth `role` to `seller` in one MongoDB transaction. Rejection records the admin, review time, and required reason. The status update is conditional on the application still being pending, while a partial unique index allows only one pending application per user and permits resubmission after rejection. The service initializes indexes once before its first write or review operation; a failed index build prevents that operation and can be retried. Indexes are not created on every repository operation.

The workflow requires MongoDB transaction support, such as a replica set or sharded cluster. It does not fall back to non-transactional writes; unsupported transactions fail rather than report a partial or atomic success. Route tests exercise authentication, authorization, ownership context, validation, duplicate handling, and safe errors; live transaction behavior still requires replica-set integration testing.

## Production checks

For a Render web service, use `npm install && npm run build` as the build command and `npm start` as the start command. Render supplies `PORT`; do not hardcode it. Set `HOST=0.0.0.0` in the Render environment (or rely on the production default) so the service is reachable. Explicit `HOST` values override the default.

```text
NODE_ENV=production
HOST=0.0.0.0
# PORT is supplied by Render; omit a fixed value.
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-host>/?retryWrites=true&w=majority
CORS_ORIGINS=https://your-frontend.example
```

Set production secrets and real origins in the deployment environment. The example origin above is illustrative only and is not a configured production domain.

## Deployment and Frontend Integration

### Live Deployment

- **Frontend:** https://bechedaw-client-six.vercel.app/
- **Backend:** https://bechedaw-server.onrender.com
- **Health Check:** https://bechedaw-server.onrender.com/api/health

### Frontend Integration

The Next.js frontend communicates with the Express backend.

Configure the frontend environment variable:

```env
NEXT_PUBLIC_API_URL=https://bechedaw-server.onrender.com
```

The frontend uses this API origin for marketplace data and backend integration. Authentication requests are routed through the frontend `/api/auth` rewrite.

### Deployment Configuration

The backend is deployed on Render.

Build command:

```bash
npm install --include=dev && npm run build
```

Start command:

```bash
npm start
```

Configure production environment variables in the Render dashboard. Never commit `.env` files, passwords, API keys, database credentials or authentication secrets.

### Production Verification Notes

- Check `/api/health` to verify backend availability.
- Verify frontend and backend environment configuration after deployment.
- Test authentication and protected routes in the deployed environment.
- Payment integration must be tested with valid SSLCommerz credentials and verified callbacks before claiming live payment support.
- Database transaction-dependent workflows should be verified against the production MongoDB deployment.
