# Bechedaw API

A modular Node.js and Express API foundation for Bechedaw.com. The project uses TypeScript, MongoDB's official Node.js driver, environment validation, and Better Auth as a dependency for a future authentication module. Authentication and marketplace business logic are not enabled yet.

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

Edit `.env` for your local MongoDB and frontend origin, then run:

```powershell
npm run dev
```

The API listens on `http://127.0.0.1:4000` by default. `GET /api/health` is a liveness endpoint and returns the service status and timestamp. It does not expose database details.

If `MONGODB_URI` is configured, the server verifies the database connection before listening. It is optional in development so the health endpoint can run without a local MongoDB service; it is required in production. Database modules should obtain the shared database via `getDatabase()` from `src/config/database.ts`.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | HTTP port (1–65535) |
| `HOST` | `127.0.0.1` | Interface to bind; use `0.0.0.0` in containers |
| `MONGODB_URI` | unset | MongoDB connection string; required in production |
| `MONGODB_DB_NAME` | `bechedaw` | Database name |
| `CORS_ORIGINS` | `http://localhost:3000` | Comma-separated allowed frontend origins; must be explicit in production |

`.env.example` contains local development values only. Keep real credentials in an ignored `.env` file or deployment secrets, never in source control.

## Scripts

```text
npm run dev        Start in watch mode
npm run build      Compile TypeScript to dist/
npm start          Run the compiled server
npm run lint       Run ESLint
npm run typecheck  Run TypeScript without emitting
```

## Architecture

- `src/config`: validated environment and shared MongoDB connection
- `src/middlewares`: centralized 404 and error handling
- `src/modules`: feature modules; health endpoint is the initial module
- `src/routes`: API route composition under `/api`
- `src/types`: shared API types
- `src/utils`: shared HTTP errors

Better Auth is installed but not configured or mounted. When authentication is added, create an auth module and use Better Auth's MongoDB adapter with `getDatabase()`; keep provider secrets in environment configuration and mount its handler before JSON parsing as required by its Express integration. JWT/RBAC, payments, AI integrations, and marketplace features are intentionally out of scope for this foundation.

## Production checks

```text
NODE_ENV=production
MONGODB_URI=mongodb+srv://...
CORS_ORIGINS=https://your-frontend.example
```

Set production secrets and real origins in the deployment environment. The example origin above is illustrative only and is not a configured production domain.
