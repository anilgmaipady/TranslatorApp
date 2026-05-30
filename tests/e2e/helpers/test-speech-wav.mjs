import { execSync } from "child_process";
import { existsSync, mkdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, "../fixtures");
const wavPath = join(fixturesDir, "test-speech-en.wav");

const PHRASE =
  "Hello, this is an automated test. We are checking live speech translation.";

/** 16 kHz mono WAV fed to Chromium's fake microphone for live Azure E2E. */
export function ensureTestSpeechWav() {
  if (existsSync(wavPath)) {
    return wavPath;
  }

  mkdirSync(fixturesDir, { recursive: true });

  if (process.platform === "darwin") {
    const aiff = join(fixturesDir, "test-speech-en.aiff");
    execSync(`say -o "${aiff}" "${PHRASE}"`, { stdio: "pipe" });
    execSync(
      `afconvert -f WAVE -d LEI16@16000 "${aiff}" "${wavPath}"`,
      { stdio: "pipe" }
    );
    return wavPath;
  }

  throw new Error(
    `Missing ${wavPath}. On macOS it is generated via 'say'. Commit the file or run on darwin.`
  );
}

export function getTestSpeechWavPath() {
  return ensureTestSpeechWav();
}
