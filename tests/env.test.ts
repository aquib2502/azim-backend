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

  it("takes proxy names and address ranges in TRUST_PROXY, never a hop count or true", () => {
    const list = "loopback, linklocal, uniquelocal, 10.0.0.1, 172.16.0.0/12, ::1, fd00::/8";
    expect(parseEnv({ ...valid, TRUST_PROXY: list }).TRUST_PROXY).toBe(list);
    for (const value of ["1", "true", "false", "*", "proxy", "10.0.0.0/33", "loopback,"]) {
      expect(() => parseEnv({ ...valid, TRUST_PROXY: value }), value).toThrow(/TRUST_PROXY/);
    }
  });

  it("does not repeat secret values in the message", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "mysql://u:hunter2@host/db" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
    );
  });
});
