import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { test } from "node:test";
import { errorHandler } from "./error-handler.js";
import {
  createRequireAuth,
  requireRole,
} from "../modules/auth/auth.middleware.js";
import type {
  AuthSession,
  AuthSessionResolver,
} from "../modules/auth/auth.types.js";
import { USER_ROLES } from "../modules/auth/roles.js";

function createSession(role: AuthSession["user"]["role"]): AuthSession {
  const now = new Date();

  return {
    session: {
      id: "verified-session",
      createdAt: now,
      updatedAt: now,
      userId: "verified-user",
      expiresAt: new Date(now.getTime() + 60_000),
      token: "verified-session-token",
    },
    user: {
      id: "verified-user",
      createdAt: now,
      updatedAt: now,
      name: "Test User",
      email: "test@example.test",
      emailVerified: true,
      role,
    },
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

async function withTestServer(
  resolveSession: AuthSessionResolver,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  const authenticate = createRequireAuth(resolveSession);

  app.get("/protected", authenticate, (request, response) => {
    response.json({
      userId: request.auth?.user.id,
      sessionId: request.auth?.session.id,
      role: request.auth?.user.role,
    });
  });
  app.get(
    "/admin",
    authenticate,
    requireRole("admin"),
    (_request, response) => {
      response.json({ authorized: true });
    },
  );
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

test("unauthenticated requests are rejected even with forged identity headers", async () => {
  await withTestServer(async () => null, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/admin`, {
      headers: {
        "x-user-id": "attacker",
        "x-user-role": "admin",
      },
    });

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: { message: "Authentication required" },
    });
  });
});

test("requireRole alone rejects requests without authenticated context", async () => {
  const app = express();
  app.get("/admin", requireRole("admin"), (_request, response) => {
    response.json({ authorized: true });
  });
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");

    const response: Response = await fetch(
      `http://127.0.0.1:${address.port}/admin`,
    );

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: { message: "Authentication required" },
    });
  } finally {
    await closeServer(server);
  }
});

test("authenticated context comes from the resolved session, not request headers", async () => {
  const session = createSession("buyer");

  await withTestServer(async () => session, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/protected`, {
      headers: {
        "x-user-id": "attacker",
        "x-user-role": "admin",
      },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      userId: "verified-user",
      sessionId: "verified-session",
      role: "buyer",
    });
  });
});

test("authenticated users without the required role receive 403", async () => {
  await withTestServer(
    async () => createSession("buyer"),
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/admin`);

      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), {
        error: { message: "Insufficient permissions" },
      });
    },
  );
});

test("each supported role can be authorized when explicitly required", async () => {
  let session = createSession("buyer");

  const resolver: AuthSessionResolver = async () => session;

  const app = express();
  for (const role of USER_ROLES) {
    app.get(
      `/${role}`,
      createRequireAuth(resolver),
      requireRole(role),
      (_request, response) => {
        response.json({ authorized: true });
      },
    );
  }
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");

    for (const role of USER_ROLES) {
      session = createSession(role);
      const response: Response = await fetch(
        `http://127.0.0.1:${address.port}/${role}`,
      );

      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { authorized: true });
    }
  } finally {
    await closeServer(server);
  }
});

test("missing and invalid session roles fail closed", async () => {
  let session = createSession(undefined);

  await withTestServer(
    async () => session,
    async (baseUrl) => {
      const missingRoleResponse = await fetch(`${baseUrl}/admin`);
      assert.equal(missingRoleResponse.status, 403);

      session = createSession("unrecognized-role");
      const invalidRoleResponse = await fetch(`${baseUrl}/admin`);
      assert.equal(invalidRoleResponse.status, 403);
    },
  );
});

test("internal resolver errors are not exposed in responses or logs", async () => {
  const sensitiveMessage = "test-only-sensitive-error-marker";
  const logEntries: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    logEntries.push(args);
  };

  try {
    await withTestServer(
      async () => {
        throw new Error(sensitiveMessage);
      },
      async (baseUrl) => {
        const response = await fetch(`${baseUrl}/protected`);

        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), {
          error: { message: "Internal server error" },
        });
      },
    );
  } finally {
    console.error = originalConsoleError;
  }

  assert.deepEqual(logEntries, [["Request failed (Error)."]]);
  assert.equal(JSON.stringify(logEntries).includes(sensitiveMessage), false);
});
