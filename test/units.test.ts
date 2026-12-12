import { describe, expect, test } from "bun:test";
import { ConfigError, contentBase, contentIdFromHost, contentOrigin, contentRequest, loadConfig } from "../src/config.ts";
import { checkViewToken, makeViewToken, newArtifactId } from "../src/crypto.ts";
import { summarize, titleFromHtml } from "../src/artifacts.ts";
import { safeNext } from "../src/auth.ts";
import { HOUSE_STYLE_LIMIT, loadHouseStyle } from "../src/guide.ts";

const base = {
  APP_URL: "https://artifacts.example.com",
  CONTENT_HOST: "{id}.example-content.net",
  DATABASE_URL: "postgres://x",
  SESSION_SECRET: "s",
  GITHUB_CLIENT_ID: "a",
  GITHUB_CLIENT_SECRET: "b",
  GITHUB_ORG: "acme",
  STORAGE: "fs",
};
const noGitHub = { ...base, GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined, GITHUB_ORG: undefined };
const oidc = { OIDC_ISSUER: "https://id.example.com/", OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "d" };

describe("config", () => {
  test("production config loads", () => {
    const cfg = loadConfig(base);
    expect(cfg.siteName).toBe("openartifactd");
    expect(contentOrigin(cfg, "abc12345")).toBe("https://abc12345.example-content.net");
    expect(contentIdFromHost(cfg, "abc12345.example-content.net")).toBe("abc12345");
    expect(contentIdFromHost(cfg, "ABC12345.example-content.net")).toBe("abc12345");
    expect(contentIdFromHost(cfg, "artifacts.example.com")).toBeNull();
    expect(contentIdFromHost(cfg, "evil.com.example-content.net")).toBeNull();
    expect(contentIdFromHost(cfg, "a.b.example-content.net")).toBeNull();
  });

  test("wildcard pages may not share the app's domain", () => {
    expect(() => loadConfig({ ...base, CONTENT_HOST: "{id}.u.example.com" })).toThrow(/different domain/);
  });

  test("single-host pages: one plain host, which may share the app's domain but not its host", () => {
    const cfg = loadConfig({ ...base, CONTENT_HOST: "pages.example.com" });
    expect(cfg.contentMode).toBe("single");
    expect(contentBase(cfg, "abc12345", "1.2.sig")).toBe("https://pages.example.com/abc12345/t/1.2.sig/");
    expect(contentRequest(cfg, "pages.example.com", "/abc12345/t/1.2.sig/index.html")).toEqual({ id: "abc12345", path: "/t/1.2.sig/index.html" });
    expect(contentRequest(cfg, "PAGES.example.com", "/_probe")).toEqual({ id: null, path: "/_probe" });
    expect(contentRequest(cfg, "artifacts.example.com", "/abc12345/t/x/")).toBeNull();
    expect(contentRequest(cfg, "abc12345.pages.example.com", "/t/x/")).toBeNull();
    expect(contentIdFromHost(cfg, "abc12345.pages.example.com")).toBeNull();
    // Pasted with a scheme or a trailing slash: still the host.
    expect(loadConfig({ ...base, CONTENT_HOST: "https://Pages.Example.com/" }).contentHost).toBe("pages.example.com");
    expect(() => loadConfig({ ...base, CONTENT_HOST: "artifacts.example.com" })).toThrow(/different host/);
    expect(() => loadConfig({ ...base, CONTENT_HOST: "*.example-content.net" })).toThrow(/can't contain \*/);
    expect(() => loadConfig({ ...base, CONTENT_HOST: "pages.example.com/x" })).toThrow(/no path/);
    expect(() => loadConfig({ ...base, CONTENT_HOST: "{id}.{id}.example.net" })).toThrow(/once/);
  });

  test("wildcard mode still works as before", () => {
    const cfg = loadConfig(base);
    expect(cfg.contentMode).toBe("wildcard");
    expect(contentBase(cfg, "abc12345", "1.2.sig")).toBe("https://abc12345.example-content.net/t/1.2.sig/");
    expect(contentRequest(cfg, "abc12345.example-content.net", "/t/x/")).toEqual({ id: "abc12345", path: "/t/x/" });
  });

  test("dev sign-in only on localhost", () => {
    expect(() => loadConfig({ ...base, DEV_LOGIN: "true" })).toThrow(/localhost/);
  });

  test("starts with no sign-in provider: email and password accounts are on by default", () => {
    const cfg = loadConfig(noGitHub);
    expect(cfg.github).toBeNull();
    expect(cfg.localAccounts).toBe(true);
  });

  test("there has to be a way to sign in", () => {
    expect(() => loadConfig({ ...noGitHub, LOCAL_ACCOUNTS: "off" })).toThrow(/no way to sign in/);
  });

  test("lists every problem with the settings at once", () => {
    let err: unknown;
    try {
      loadConfig({ ...noGitHub, APP_URL: undefined, SESSION_SECRET: undefined, STORAGE: "s3", OIDC_ISSUER: "https://id.example.com" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const problems = (err as ConfigError).problems.join("\n");
    for (const name of ["APP_URL", "SESSION_SECRET", "S3_ENDPOINT", "S3_BUCKET", "OIDC_CLIENT_ID", "OIDC_ALLOWED_DOMAINS"]) expect(problems).toContain(name);
  });

  test("GitHub sign-in must be limited to orgs or users", () => {
    expect(() => loadConfig({ ...base, GITHUB_ORG: undefined })).toThrow(/GITHUB_ORG or GITHUB_USERS/);
    const cfg = loadConfig({ ...base, GITHUB_ORG: "Acme, other ", GITHUB_USERS: "Yuki,sam" });
    expect(cfg.github).toMatchObject({ orgs: ["acme", "other"], users: ["yuki", "sam"] });
  });

  test("OIDC sign-in must be limited, unless the provider decides", () => {
    expect(() => loadConfig({ ...noGitHub, ...oidc })).toThrow(/OIDC_ALLOWED_DOMAINS/);
    const cfg = loadConfig({ ...noGitHub, ...oidc, OIDC_ALLOWED_DOMAINS: "@Example.com", OIDC_NAME: "Okta" });
    expect(cfg.github).toBeNull();
    expect(cfg.oidc).toMatchObject({ issuer: "https://id.example.com", allowedDomains: ["example.com"], name: "Okta", allowAnyUser: false });
    expect(loadConfig({ ...noGitHub, ...oidc, OIDC_ALLOW_ANY_USER: "true" }).oidc?.allowAnyUser).toBe(true);
  });

  test("storage: a folder, any S3 bucket, or R2 by account id", () => {
    expect(loadConfig({ ...base, STORAGE: undefined }).storage).toEqual({ kind: "fs", dir: "./data/files" });
    const s3 = { STORAGE: "s3", S3_ENDPOINT: "https://s3.eu-west-1.amazonaws.com", S3_REGION: "eu-west-1", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };
    expect(loadConfig({ ...base, ...s3 }).storage).toMatchObject({ kind: "s3", region: "eu-west-1", bucket: "b" });
    const r2 = { STORAGE: "r2", R2_ACCOUNT_ID: "acct", R2_BUCKET: "b", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s" };
    expect(loadConfig({ ...base, ...r2 }).storage).toMatchObject({ kind: "s3", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" });
    expect(() => loadConfig({ ...base, STORAGE: "ftp" })).toThrow(/STORAGE/);
  });
});

describe("view tokens", () => {
  test("round trip", () => {
    const t = makeViewToken("k", "abc12345", 3);
    expect(checkViewToken("k", "abc12345", t)).toBe(3);
  });
  test("bound to the artifact, the secret and the version", () => {
    const t = makeViewToken("k", "abc12345", 3);
    expect(checkViewToken("k", "zzz12345", t)).toBeNull();
    expect(checkViewToken("other", "abc12345", t)).toBeNull();
    expect(checkViewToken("k", "abc12345", t.replace(/^3\./, "4."))).toBeNull();
  });
  test("expires", () => {
    const t = makeViewToken("k", "abc12345", 1, 60, Date.now() - 120_000);
    expect(checkViewToken("k", "abc12345", t)).toBeNull();
  });
});

test("artifact ids are DNS-safe", () => {
  for (let i = 0; i < 200; i++) expect(newArtifactId()).toMatch(/^[a-z][a-z0-9]{7}$/);
});

test("summaries and titles come from the HTML", () => {
  const html = `<html><head><title>Q1 plan</title><style>body{}</style></head><body><h1>Q1 &amp; Q2</h1><script>x()</script><p>Move backups.</p></body></html>`;
  expect(titleFromHtml(html)).toBe("Q1 plan");
  expect(summarize(html)).toBe("Q1 & Q2 Move backups.");
  expect(summarize(`<meta name="description" content="Short one">`)).toBe("Short one");
  expect(summarize(`<meta name="description" content="Last night's drill">`)).toBe("Last night's drill");
});

test("sign-in only redirects inside the app", () => {
  expect(safeNext("/a/x?v=2")).toBe("/a/x?v=2");
  expect(safeNext("//evil.com")).toBe("/");
  expect(safeNext("https://evil.com")).toBe("/");
  expect(safeNext(undefined)).toBe("/");
});

describe("house style", () => {
  const noFile = () => {
    throw new Error("ENOENT");
  };
  test("unset or blank is no house style", () => {
    expect(loadConfig(base).houseStyle).toBeNull();
    expect(loadHouseStyle({ HOUSE_STYLE: "  " }, noFile)).toBeNull();
  });
  test("HOUSE_STYLE is used as written, with \\n as a line break", () => {
    expect(loadConfig({ ...base, HOUSE_STYLE: " Accent #0F766E\\nDark ink " }).houseStyle).toBe("Accent #0F766E\nDark ink");
  });
  test("HOUSE_STYLE_FILE is read when HOUSE_STYLE is unset", () => {
    const read = (path: string) => (path === "/style.md" ? "# Brand\n\nAccent #0F766E\n" : noFile());
    expect(loadHouseStyle({ HOUSE_STYLE_FILE: "/style.md" }, read)).toBe("# Brand\n\nAccent #0F766E");
    expect(loadHouseStyle({ HOUSE_STYLE: "inline", HOUSE_STYLE_FILE: "/style.md" }, read)).toBe("inline");
    expect(() => loadHouseStyle({ HOUSE_STYLE_FILE: "/missing.md" }, read)).toThrow(/HOUSE_STYLE_FILE: can't read \/missing.md/);
  });
  test("a long house style is cut", () => {
    const style = loadHouseStyle({ HOUSE_STYLE: "x".repeat(HOUSE_STYLE_LIMIT + 50) }, noFile)!;
    expect(style.startsWith("x".repeat(HOUSE_STYLE_LIMIT) + "\n\n(House style cut")).toBe(true);
  });
});
