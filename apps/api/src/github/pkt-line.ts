/**
 * Git smart-HTTP pkt-line helpers for the git proxy (gitprotocol-pack, receive-pack).
 * A push request starts with ref-update commands ("<old> <new> <ref>"), the first one carrying
 * capabilities after a NUL, then a flush packet ("0000"), then the pack data.
 */

export const ZERO_SHA = /^0+$/;

export interface RefUpdate {
  oldSha: string;
  newSha: string;
  ref: string;
}
export interface PushCommands {
  updates: RefUpdate[];
  capabilities: string[];
  /** The request used a push certificate (not supported by the proxy). */
  pushCert: boolean;
}

/** Reads the command section of a git-receive-pack request body. Throws on malformed input. */
export function parseReceivePackCommands(body: Buffer): PushCommands {
  const updates: RefUpdate[] = [];
  let capabilities: string[] = [];
  let pushCert = false;
  let pos = 0;
  for (;;) {
    if (pos + 4 > body.length) throw new Error("truncated pkt-line");
    const len = parseInt(body.subarray(pos, pos + 4).toString("ascii"), 16);
    if (Number.isNaN(len)) throw new Error("bad pkt-line length");
    if (len === 0) break; // flush: end of commands
    if (len < 4 || pos + len > body.length) throw new Error("bad pkt-line length");
    let line = body.subarray(pos + 4, pos + len).toString("utf8");
    pos += len;
    if (line.endsWith("\n")) line = line.slice(0, -1);
    const nul = line.indexOf("\0");
    if (nul >= 0) {
      capabilities = line
        .slice(nul + 1)
        .split(" ")
        .filter(Boolean);
      line = line.slice(0, nul);
    }
    if (line.startsWith("shallow ")) continue;
    if (line.startsWith("push-cert")) {
      pushCert = true;
      break;
    }
    const m = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) (\S+)$/.exec(line);
    if (!m) throw new Error("bad ref-update command");
    updates.push({ oldSha: m[1]!, newSha: m[2]!, ref: m[3]! });
  }
  return { updates, capabilities, pushCert };
}

/** Why an update is refused, or null when it is allowed under `prefix`. */
export function refusal(update: RefUpdate, prefix: string): string | null {
  if (!update.ref.startsWith(prefix)) {
    return `agents may only push branches under ${prefix.replace("refs/heads/", "")}`;
  }
  if (ZERO_SHA.test(update.newSha)) return "deleting branches is not allowed";
  if (update.ref.includes("..") || update.ref.endsWith("/")) return "invalid ref name";
  return null;
}

export function pkt(line: string | Buffer): Buffer {
  const data = typeof line === "string" ? Buffer.from(line, "utf8") : line;
  return Buffer.concat([
    Buffer.from((data.length + 4).toString(16).padStart(4, "0"), "ascii"),
    data,
  ]);
}
export const FLUSH = Buffer.from("0000", "ascii");

/**
 * A receive-pack result that rejects every update (atomic) with a reason, so the git client
 * prints "! [remote rejected] main -> main (reason)" instead of a bare HTTP error. Wrapped in
 * side-band when the client asked for it.
 */
export function rejectionResponse(cmds: PushCommands, reasons: Map<string, string>): Buffer {
  const report = Buffer.concat([
    pkt("unpack ok\n"),
    ...cmds.updates.map((u) =>
      pkt(
        `ng ${u.ref} ${reasons.get(u.ref) ?? "rejected because another ref in this push was refused"}\n`,
      ),
    ),
    FLUSH,
  ]);
  const sideBand = cmds.capabilities.includes("side-band-64k")
    ? 65515
    : cmds.capabilities.includes("side-band")
      ? 995
      : 0;
  if (!sideBand) return report;
  const chunks: Buffer[] = [];
  for (let i = 0; i < report.length; i += sideBand) {
    chunks.push(pkt(Buffer.concat([Buffer.from([1]), report.subarray(i, i + sideBand)])));
  }
  return Buffer.concat([...chunks, FLUSH]);
}
