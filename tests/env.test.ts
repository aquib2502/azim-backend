import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env.js";

const valid = {
  DATABASE_URL: "postgresql://u:p@localhost:5433/db",
  ALLOWED_ORIGINS: "http://localhost:3000, http://localhost:3001",
};

describe("env", () => {
  it("applies defaults and splits the allowed origins", () => {
    expect(parseEnv(valid)).toEqual({
      NODE_ENV: "development",
      PORT: 4000,
      DATABASE_URL: valid.DATABASE_URL,
      UPLOAD_DIR: "./uploads",
      TRUST_PROXY: "loopback, uniquelocal",
      ALLOWED_ORIGINS: ["http://localhost:3000", "http://localhost:3001"],
    });
  });

  it("names every missing variable", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL[\s\S]*ALLOWED_ORIGINS/);
  });

  it("rejects an origin that would never match an Origin header", () => {
    expect(() => parseEnv({ ...valid, ALLOWED_ORIGINS: "http://localhost:3000/" })).toThrow(/ALLOWED_ORIGINS/);
  });

  it("takes an internal key of 32 characters or more, and an empty one as none", () => {
    expect(parseEnv({ ...valid, INTERNAL_API_KEY: "k".repeat(32) }).INTERNAL_API_KEY).toBe("k".repeat(32));
    expect(parseEnv({ ...valid, INTERNAL_API_KEY: "", TRUST_PROXY: "" })).toMatchObject({
      INTERNAL_API_KEY: undefined,
      TRUST_PROXY: "loopback, uniquelocal",
    });
    expect(() => parseEnv({ ...valid, INTERNAL_API_KEY: "short-secret" })).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(/^(?![\s\S]*short-secret)[\s\S]*INTERNAL_API_KEY/),
      }),
    );
  });

  it("does not repeat secret values in the message", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "mysql://u:hunter2@host/db" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
    );
  });
});
