/**
 * When there is a service credential (specs/20261221-service-desk-portal T7, plan R-N7): the pair with either crm-api's or
 * activities-api's URL. The exchange itself is the shared copy, tested where it is written.
 */
import { describe, expect, it } from "bun:test";
import { serviceTokensFromEnv } from "./serviceToken";

const BASE = { AUTH_BASE_URL: "http://auth.test" };
const PAIR = { SERVICE_CLIENT_ID: "projects-api", SERVICE_CLIENT_SECRET: "s".repeat(40) };

describe("serviceTokensFromEnv", () => {
  it("is there with the pair and crm-api's URL", () => {
    expect(serviceTokensFromEnv({ ...BASE, ...PAIR, CRM_INTERNAL_URL: "http://crm.test" })).not.toBeNull();
  });

  it("is there with the pair and only activities-api's URL", () => {
    expect(serviceTokensFromEnv({ ...BASE, ...PAIR, ACTIVITIES_INTERNAL_URL: "http://activities.test" })).not.toBeNull();
  });

  it("is absent without either URL, or without one half of the pair", () => {
    expect(serviceTokensFromEnv({ ...BASE, ...PAIR })).toBeNull();
    const url = { ...BASE, ACTIVITIES_INTERNAL_URL: "http://activities.test" };
    expect(serviceTokensFromEnv({ ...url, SERVICE_CLIENT_ID: PAIR.SERVICE_CLIENT_ID })).toBeNull();
    expect(serviceTokensFromEnv({ ...url, SERVICE_CLIENT_SECRET: PAIR.SERVICE_CLIENT_SECRET })).toBeNull();
  });
});
