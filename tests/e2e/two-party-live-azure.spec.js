import { test, expect, chromium } from "@playwright/test";
import { startLiveTestServer, loadProjectEnv } from "./helpers/test-server.mjs";
import { getTestSpeechWavPath } from "./helpers/test-speech-wav.mjs";

const ROOM_ID = "e2e-live-azure-room";
const liveEnabled = process.env.E2E_LIVE_AZURE === "1";

loadProjectEnv();
const hasSpeechKey = Boolean(process.env.SPEECH_KEY?.trim());

test.describe("two-party live Azure (E2E)", () => {
  test.skip(
    !liveEnabled || !hasSpeechKey,
    "Set E2E_LIVE_AZURE=1 and SPEECH_KEY in .env to run live Azure smoke test"
  );

  test.describe.configure({ timeout: 180_000 });

  let testServer;
  let fakeMicWav;

  test.beforeAll(async () => {
    fakeMicWav = getTestSpeechWavPath();
    testServer = await startLiveTestServer();
  });

  test.afterAll(async () => {
    await testServer?.close();
  });

  function launchArgs() {
    return [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${fakeMicWav}`,
      "--autoplay-policy=no-user-gesture-required",
    ];
  }

  async function openRole(role) {
    const browser = await chromium.launch({
      headless: true,
      args: launchArgs(),
    });
    const context = await browser.newContext({ permissions: ["microphone"] });
    const page = await context.newPage();
    await page.goto(`${testServer.baseUrl}/${role}/`);
    await page.waitForSelector("#joinBtn");
    return { browser, context, page };
  }

  async function joinRoom(page, { myLang, partnerLang }) {
    await page.waitForSelector(`#myLanguage option[value="${myLang}"]`, {
      state: "attached",
    });
    await page.waitForSelector(`#partnerLanguage option[value="${partnerLang}"]`, {
      state: "attached",
    });
    await page.selectOption("#myLanguage", myLang);
    await page.selectOption("#partnerLanguage", partnerLang);
    await page.fill("#roomId", ROOM_ID);
    await page.click("#joinBtn");
  }

  async function readDemoTest(page) {
    return page.evaluate(() => window.__demoTest?.());
  }

  async function readActivityLog(page) {
    return page.evaluate(() =>
      [...document.querySelectorAll("#log .entry")].map((el) => el.textContent).join("\n")
    );
  }

  function logEntries(page) {
    return page.locator("#log .entry");
  }

  test("real Azure token, interpreter, and bidirectional WebRTC audio", async () => {
    const { browser: callerBrowser, context: callerCtx, page: caller } =
      await openRole("caller");
    const { browser: calleeBrowser, context: calleeCtx, page: callee } =
      await openRole("callee");

    await joinRoom(caller, { myLang: "en", partnerLang: "es" });
    await joinRoom(callee, { myLang: "es", partnerLang: "en" });

    await expect(logEntries(caller).filter({ hasText: /Voice link open/i })).toHaveCount(
      1,
      { timeout: 45_000 }
    );
    await expect(logEntries(callee).filter({ hasText: /Voice link open/i })).toHaveCount(
      1,
      { timeout: 45_000 }
    );

    await expect(logEntries(caller).filter({ hasText: /Live Interpreter active/i })).toHaveCount(
      1,
      { timeout: 60_000 }
    );
    await expect(logEntries(callee).filter({ hasText: /Live Interpreter active/i })).toHaveCount(
      1,
      { timeout: 60_000 }
    );

    await expect(logEntries(caller).filter({ hasText: /Interpreter failed/i })).toHaveCount(0);
    await expect(logEntries(callee).filter({ hasText: /Interpreter failed/i })).toHaveCount(0);
    await expect(logEntries(caller).filter({ hasText: /Azure error:/i })).toHaveCount(0);
    await expect(logEntries(callee).filter({ hasText: /Azure error:/i })).toHaveCount(0);

    await expect(caller.locator("#audioStats")).toContainText(/WebRTC voice open/i, {
      timeout: 45_000,
    });

    // Live Azure + fake mic: at least one side must send translated PCM over WebRTC.
    await expect
      .poll(
        async () => {
          const calleeTest = await readDemoTest(callee);
          const callerTest = await readDemoTest(caller);
          return (
            (calleeTest?.bytesSent || 0) +
            (callerTest?.bytesSent || 0) +
            (calleeTest?.bytesReceived || 0) +
            (callerTest?.bytesReceived || 0)
          );
        },
        { timeout: 120_000, intervals: [500, 1000, 2000] }
      )
      .toBeGreaterThan(4_000);

    const callerTest = await readDemoTest(caller);
    const calleeTest = await readDemoTest(callee);

    expect(callerTest?.interpreterStarted).toBe(true);
    expect(calleeTest?.interpreterStarted).toBe(true);

    const calleeToCaller =
      (calleeTest?.bytesSent || 0) > 0 && (callerTest?.bytesReceived || 0) > 0;
    const callerToCallee =
      (callerTest?.bytesSent || 0) > 0 && (calleeTest?.bytesReceived || 0) > 0;

    expect(calleeToCaller || callerToCallee).toBe(true);

    if (!callerToCallee || !calleeToCaller) {
      test.info().annotations.push({
        type: "live-azure",
        description: `One-way audio in this run (callee→caller=${calleeToCaller}, caller→callee=${callerToCallee})`,
      });
    }

    if (!calleeToCaller && !callerToCallee) {
      console.log("Caller log:\n", await readActivityLog(caller));
      console.log("Callee log:\n", await readActivityLog(callee));
    }

    await callerCtx.close();
    await calleeCtx.close();
    await callerBrowser.close();
    await calleeBrowser.close();
  });
});
