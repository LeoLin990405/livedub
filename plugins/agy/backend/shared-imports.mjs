import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

function resolveSharedUrl(stagedRelative, repoRelative) {
  const stagedUrl = new URL(stagedRelative, import.meta.url);
  if (fs.existsSync(fileURLToPath(stagedUrl))) return stagedUrl;
  return new URL(repoRelative, import.meta.url);
}

const pageParseMod = await import(resolveSharedUrl('../lib/engine/page/parse.mjs', '../../../engine/page/parse.mjs').href);
const protocolMod = await import(resolveSharedUrl('../lib/engine/protocol.mjs', '../../../engine/protocol.mjs').href);
const jobsKitMod = await import(resolveSharedUrl('../lib/studio/jobs-kit.mjs', '../../../studio/jobs-kit.mjs').href);
const sessionParseMod = await import(resolveSharedUrl('../lib/studio/session-parse.mjs', '../../../studio/session-parse.mjs').href);

export const { collectPage, cleanCueText, PageParseError } = pageParseMod;
export const { PROTOCOL_VERSION } = protocolMod;
export const { COURSE_JOBS } = jobsKitMod;
export const { parseSessionJsonl } = sessionParseMod;
