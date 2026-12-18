import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMongoClientOptions,
  resolveHost,
} from "./runtime-settings.js";

test("runtime host defaults are local in development and public in production", () => {
  assert.equal(resolveHost("development", undefined), "127.0.0.1");
  assert.equal(resolveHost("test", undefined), "127.0.0.1");
  assert.equal(resolveHost("production", undefined), "0.0.0.0");
});

test("an explicitly configured host overrides the environment default", () => {
  assert.equal(resolveHost("development", "localhost"), "localhost");
  assert.equal(resolveHost("production", "10.0.0.5"), "10.0.0.5");
});

test("MongoDB TLS is required in production and local driver defaults are preserved", () => {
  const productionOptions = createMongoClientOptions("production");
  const developmentOptions = createMongoClientOptions("development");

  assert.equal(productionOptions.tls, true);
  assert.equal("tlsAllowInvalidCertificates" in productionOptions, false);
  assert.equal("tls" in developmentOptions, false);
  assert.deepEqual(developmentOptions, { serverSelectionTimeoutMS: 5000 });
});
