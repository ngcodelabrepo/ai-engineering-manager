/**
 * Minimal ustar writer and reader for moving files in and out of sandbox containers
 * (Docker's archive API speaks tar). Regular files and directories only.
 */

const BLOCK = 512;

function header(
  name: string,
  size: number,
  type: "0" | "5",
  mode: number,
  uid: number,
  gid: number,
) {
  const h = Buffer.alloc(BLOCK);
  let prefix = "";
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf("/", 155);
    if (cut <= 0 || Buffer.byteLength(name.slice(cut + 1)) > 100)
      throw new Error(`path too long: ${name}`);
    prefix = name.slice(0, cut);
    base = name.slice(cut + 1);
  }
  const octal = (v: number, len: number) => v.toString(8).padStart(len - 1, "0") + "\0";
  h.write(base, 0, 100, "utf8");
  h.write(octal(mode, 8), 100, "ascii");
  h.write(octal(uid, 8), 108, "ascii");
  h.write(octal(gid, 8), 116, "ascii");
  h.write(octal(size, 12), 124, "ascii");
  h.write(octal(Math.floor(Date.now() / 1000), 12), 136, "ascii");
  h.write("        ", 148, "ascii"); // checksum placeholder
  h.write(type, 156, "ascii");
  h.write("ustar\u000000", 257, "binary");
  h.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}

/** Normalises a relative path and refuses anything that escapes the root. */
export function safeRelative(path: string): string {
  const parts: string[] = [];
  for (const p of path.replace(/\\/g, "/").split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") throw new Error(`path escapes the workspace: ${path}`);
    parts.push(p);
  }
  if (!parts.length) throw new Error("empty path");
  return parts.join("/");
}

/** Builds a tar of files (paths relative to the extraction root), owned by uid/gid. */
export function writeTar(files: Record<string, string | Buffer>, uid = 10001, gid = 10001): Buffer {
  const out: Buffer[] = [];
  const dirs = new Set<string>();
  for (const [raw, content] of Object.entries(files)) {
    const path = safeRelative(raw);
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) {
      const dir = segments.slice(0, i).join("/");
      if (!dirs.has(dir)) {
        dirs.add(dir);
        out.push(header(`${dir}/`, 0, "5", 0o755, uid, gid));
      }
    }
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    out.push(header(path, data.length, "0", 0o644, uid, gid), data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) out.push(Buffer.alloc(pad));
  }
  out.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(out);
}

/** Reads regular files from a tar (as Docker returns them). */
export function readTar(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let pos = 0;
  let longName: string | null = null;
  while (pos + BLOCK <= tar.length) {
    const h = tar.subarray(pos, pos + BLOCK);
    if (h.every((b) => b === 0)) break;
    const str = (start: number, len: number) =>
      h
        .subarray(start, start + len)
        .toString("utf8")
        .replace(/\0.*$/s, "");
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] ?? 0);
    const prefix = str(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const data = tar.subarray(pos + BLOCK, pos + BLOCK + size);
    if (type === "L") longName = data.toString("utf8").replace(/\0.*$/s, "");
    else if (type === "0" || type === "\0") files.set(name.replace(/^\.\//, ""), Buffer.from(data));
    pos += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
}
