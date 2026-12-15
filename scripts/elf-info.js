/**
 * Minimal ELF header reader for the packaging validators: which CPU a Linux program is built
 * for, and whether it needs a dynamic loader (and therefore the system's shared libraries).
 */
const fs = require("fs");

/** The ELF machine type and whether the program asks for a dynamic loader (PT_INTERP). */
function elfInfo(file) {
  const header = Buffer.alloc(64);
  const fd = fs.openSync(file, "r");
  try {
    if (fs.readSync(fd, header, 0, 64, 0) < 64 || header.readUInt32BE(0) !== 0x7f454c46) return null;
    if (header[4] !== 2 || header[5] !== 1) return { machine: -1, dynamic: false }; // not 64-bit little-endian
    const machine = header.readUInt16LE(18);
    const programHeaders = Number(header.readBigUInt64LE(32));
    const entrySize = header.readUInt16LE(54);
    const count = header.readUInt16LE(56);
    const table = Buffer.alloc(entrySize * count);
    fs.readSync(fd, table, 0, table.length, programHeaders);
    let dynamic = false;
    for (let index = 0; index < count; index += 1) {
      if (table.readUInt32LE(index * entrySize) === 3) dynamic = true; // PT_INTERP
    }
    return { machine, dynamic };
  } finally {
    fs.closeSync(fd);
  }
}

const ELF_MACHINE = { "linux-x64": 62, "linux-arm64": 183 }; // EM_X86_64, EM_AARCH64

module.exports = { ELF_MACHINE, elfInfo };
