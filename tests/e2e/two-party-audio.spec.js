import { test, expect } from "@playwright/test";
import { startTestServer } from "./helpers/test-server.mjs";
import { MOCK_SPEECH_SDK_SOURCE } from "./fixtures/mock-speech-sdk.js";

const ROOM_ID = "e2e-audio-room";

let testServer;

test.beforeAll(async () => {
  testServer = await startTestServer();
});

test.afterAll(async () => {
  await testServer?.close();
});

async function preparePage(page, role) {
  await page.route("**/*speech.sdk.bundle*.js", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: MOCK_SPEECH_SDK_SOURCE,
    });
  });

  await page.goto(`${testServer.baseUrl}/${role}/?e2e=1`);
  await page.waitForSelector("#joinBtn");
}

async function joinRoom(page) {
  await page.fill("#roomId", ROOM_ID);
  await page.click("#joinBtn");
}

function statsLocator(page) {
  return page.locator("#audioStats");
}

function logEntries(page) {
  return page.locator("#log .entry");
}

test.describe("two-party translated audio (E2E)", () => {
  test("caller and callee exchange synthesized PCM over WebRTC", async ({ browser }) => {
    const callerContext = await browser.newContext({
      permissions: ["microphone"],
    });
    const calleeContext = await browser.newContext({
      permissions: ["microphone"],
    });

    const caller = await callerContext.newPage();
    const callee = await calleeContext.newPage();

    await preparePage(caller, "caller");
    await preparePage(callee, "callee");

    await joinRoom(caller);
    await joinRoom(callee);

    await expect(logEntries(caller).filter({ hasText: /Voice link open/i })).toHaveCount(
      1,
      { timeout: 30_000 }
    );
    await expect(logEntries(callee).filter({ hasText: /Voice link open/i })).toHaveCount(
      1,
      { timeout: 30_000 }
    );

    await expect(logEntries(caller).filter({ hasText: /Live Interpreter active/i })).toHaveCount(
      1,
      { timeout: 30_000 }
    );
    await expect(logEntries(callee).filter({ hasText: /Live Interpreter active/i })).toHaveCount(
      1,
      { timeout: 30_000 }
    );

    await expect(statsLocator(caller)).toContainText(/WebRTC voice open/i, { timeout: 30_000 });
    await expect(statsLocator(callee)).toContainText(/WebRTC voice open/i, { timeout: 30_000 });

    await expect(statsLocator(caller)).toContainText(/Sent to partner: [1-9]/i, {
      timeout: 20_000,
    });
    await expect(statsLocator(callee)).toContainText(/Sent to partner: [1-9]/i, {
      timeout: 20_000,
    });

    const callerTest = await caller.evaluate(() => window.__demoTest?.());
    const calleeTest = await callee.evaluate(() => window.__demoTest?.());

    expect(callerTest?.interpreterStarted).toBe(true);
    expect(calleeTest?.interpreterStarted).toBe(true);
    expect(callerTest?.bytesSent).toBeGreaterThan(0);
    expect(calleeTest?.bytesSent).toBeGreaterThan(0);

    await callerContext.close();
    await calleeContext.close();
  });
});
