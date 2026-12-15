/**
 * Stages the bundled multiple-sequence aligners under bin/aligners/<platform>-<arch>/.
 *
 *   node scripts/prepare-aligners.js [target ...]      (default: the current platform)
 *
 * MAFFT and MUSCLE come from their authors' official release packages, pinned by SHA-256.
 * Only the MAFFT helper programs used by the strategies the app offers are kept, and
 * universal macOS binaries are thinned to the target architecture. Clustal Omega has no
 * maintained binary releases, so it is compiled from source by scripts/build-clustalo.sh.
 *
 * Nothing downloaded here is executed. Archives are cached under .cache/aligners.
 */
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const { spawnSync } = require("child_process");

const projectRoot = path.resolve(__dirname, "..");
const cacheDir = path.join(projectRoot, ".cache", "aligners");
const outputRoot = path.join(projectRoot, "bin", "aligners");

const SUPPORTED_TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"];

const MAFFT_VERSION = "7.526";
const MUSCLE_VERSION = "5.3";
const MAFFT_BASE = "https://mafft.cbrc.jp/alignment/software";
const MUSCLE_BASE = `https://github.com/rcedgar/muscle/releases/download/v${MUSCLE_VERSION}`;

const DOWNLOADS = {
  mafftMac: {
    url: `${MAFFT_BASE}/mafft-${MAFFT_VERSION}-signed.pkg`,
    sha256: "ff88f46521dc90f9e14dfe59add89c5621e0622c73469979b3e333de6e7d03c5"
  },
  mafftLinux: {
    url: `${MAFFT_BASE}/mafft-${MAFFT_VERSION}-linux.tgz`,
    sha256: "bf59d016f1b2030bc7fc83b7715ae1f0823570de3bd059c26eb522a72f9c2952"
  },
  mafftWindows: {
    url: `${MAFFT_BASE}/mafft-${MAFFT_VERSION}-win64-signed.zip`,
    sha256: "7c3a508c8512af04007d68019c6fbd4ff00d891244b58f87ec9aa0e53fbae8a7"
  },
  mafftLicense: { url: `${MAFFT_BASE}/license.txt` },
  muscleLicense: { url: `https://raw.githubusercontent.com/rcedgar/muscle/v${MUSCLE_VERSION}/LICENSE` },
  "muscle-darwin-arm64": {
    url: `${MUSCLE_BASE}/muscle-osx-arm64.v${MUSCLE_VERSION}`,
    sha256: "18ad328595ffa878c9d87bd9cb007e13c4ade81d9daec656a36d3ae244cb09f1"
  },
  "muscle-darwin-x64": {
    url: `${MUSCLE_BASE}/muscle-osx-x86.v${MUSCLE_VERSION}`,
    sha256: "0cfd18b7f7a95b5101ba8e86b4c50fce654247fce26deb6522eb4bb03744d70e"
  },
  "muscle-linux-x64": {
    url: `${MUSCLE_BASE}/muscle-linux-x86.v${MUSCLE_VERSION}`,
    sha256: "318abeb951d786a3e2532714cc81ad3b3d8f79a2b517dc31316eeb5b694db2bc"
  },
  "muscle-win32-x64": {
    url: `${MUSCLE_BASE}/muscle-win64.v${MUSCLE_VERSION}.exe`,
    sha256: "a86637db99deb3efa1cb6762c4e3160ca33644608270eb167e4214f1f9409711"
  }
};

/**
 * MAFFT helpers called by the driver script for --auto, FFT-NS-2, FFT-NS-i, L-INS-i,
 * G-INS-i and E-INS-i (plus output conversion). RNA-structure, BLAST/LAST, MPI and
 * homology extensions are left out.
 */
const MAFFT_HELPERS = [
  "addsingle", "countlen", "disttbfast", "dndfast7", "dndpre", "dvtditr", "f2cl", "filter",
  "makedirectionlist", "nodepair", "pairlocalalign", "replaceu", "restoreu", "setcore",
  "setdirection", "splittbfast", "tbfast", "version"
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

function download(url, destination) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { "User-Agent": "ove-electron-build" } }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        download(new URL(response.headers.location, url).href, destination).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Download failed with HTTP ${response.statusCode}: ${url}`));
        return;
      }
      const file = fs.createWriteStream(destination);
      response.pipe(file);
      file.on("finish", () => file.close(resolve));
      file.on("error", reject);
    });
    request.on("error", reject);
  });
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

async function fetchVerified(key) {
  const { url, sha256: expected } = DOWNLOADS[key];
  fs.mkdirSync(cacheDir, { recursive: true });
  const destination = path.join(cacheDir, path.basename(new URL(url).pathname) || key);
  if (!fs.existsSync(destination) || (expected && sha256(destination) !== expected)) {
    console.info(`Downloading ${url}`);
    await download(url, `${destination}.part`);
    fs.renameSync(`${destination}.part`, destination);
  }
  if (expected) {
    const actual = sha256(destination);
    if (actual !== expected) {
      fs.rmSync(destination, { force: true });
      throw new Error(`Checksum mismatch for ${url}: expected ${expected}, got ${actual}`);
    }
  }
  return destination;
}

function freshDirectory(directory) {
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function extract(archive, key) {
  const directory = freshDirectory(path.join(cacheDir, `extract-${key}`));
  if (archive.endsWith(".pkg")) {
    if (process.platform !== "darwin") throw new Error("The macOS MAFFT package can only be unpacked on macOS.");
    fs.rmSync(directory, { recursive: true, force: true });
    run("pkgutil", ["--expand-full", archive, directory]);
  } else {
    // bsdtar (macOS, Windows 10+) and GNU tar both read .tgz; zip needs bsdtar or unzip.
    if (archive.endsWith(".zip") && process.platform === "linux") run("unzip", ["-q", archive, "-d", directory]);
    else run("tar", ["-xf", archive, "-C", directory]);
  }
  return directory;
}

function findDirectory(root, predicate) {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    if (predicate(current)) return current;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(path.join(current, entry.name));
    }
  }
  throw new Error(`Could not find the expected folder inside ${root}`);
}

function copyExecutable(source, destination, arch) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const thin = arch && process.platform === "darwin" && isUniversal(source);
  if (thin) run("lipo", ["-thin", arch === "x64" ? "x86_64" : "arm64", source, "-output", destination]);
  else fs.copyFileSync(source, destination);
  fs.chmodSync(destination, 0o755);
}

function isUniversal(filePath) {
  const header = Buffer.alloc(4);
  const fd = fs.openSync(filePath, "r");
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  return header.readUInt32BE(0) === 0xcafebabe;
}

async function prepareMafft(target, targetDir) {
  const [platform, arch] = target.split("-");
  const mafftDir = freshDirectory(path.join(targetDir, "mafft"));
  fs.copyFileSync(await fetchVerified("mafftLicense"), path.join(mafftDir, "LICENSE"));

  if (platform === "darwin") {
    const payload = findDirectory(extract(await fetchVerified("mafftMac"), "mafft-mac"), (dir) =>
      fs.existsSync(path.join(dir, "libexec", "mafft", "tbfast")) && fs.existsSync(path.join(dir, "bin", "mafft"))
    );
    copyExecutable(path.join(payload, "bin", "mafft"), path.join(mafftDir, "bin", "mafft"));
    for (const helper of MAFFT_HELPERS) {
      copyExecutable(path.join(payload, "libexec", "mafft", helper), path.join(mafftDir, "libexec", helper), arch);
    }
    return;
  }

  if (platform === "linux") {
    const root = findDirectory(extract(await fetchVerified("mafftLinux"), "mafft-linux"), (dir) =>
      fs.existsSync(path.join(dir, "mafftdir", "libexec", "tbfast"))
    );
    copyExecutable(path.join(root, "mafftdir", "bin", "mafft"), path.join(mafftDir, "bin", "mafft"));
    for (const helper of MAFFT_HELPERS) {
      copyExecutable(path.join(root, "mafftdir", "libexec", helper), path.join(mafftDir, "libexec", helper));
    }
    return;
  }

  // Windows: MAFFT's own MSYS2 runtime (bash and the tools its driver script uses) is kept whole.
  const root = findDirectory(extract(await fetchVerified("mafftWindows"), "mafft-win"), (dir) =>
    fs.existsSync(path.join(dir, "usr", "bin", "bash.exe"))
  );
  fs.cpSync(path.join(root, "usr", "bin"), path.join(mafftDir, "usr", "bin"), { recursive: true });
  for (const helper of MAFFT_HELPERS) {
    copyExecutable(path.join(root, "usr", "lib", "mafft", `${helper}.exe`), path.join(mafftDir, "usr", "lib", "mafft", `${helper}.exe`));
  }
  fs.mkdirSync(path.join(mafftDir, "tmp"), { recursive: true });
}

async function prepareMuscle(target, targetDir) {
  const muscleDir = freshDirectory(path.join(targetDir, "muscle"));
  const executable = target.startsWith("win32") ? "muscle.exe" : "muscle";
  copyExecutable(await fetchVerified(`muscle-${target}`), path.join(muscleDir, executable));
  fs.copyFileSync(await fetchVerified("muscleLicense"), path.join(muscleDir, "LICENSE"));
}

async function main() {
  const requested = process.argv.slice(2);
  const targets = requested.length ? requested : [`${process.platform}-${process.arch}`];
  for (const target of targets) {
    if (!SUPPORTED_TARGETS.includes(target)) {
      throw new Error(`Unsupported aligner target ${target}. Supported: ${SUPPORTED_TARGETS.join(", ")}`);
    }
    const targetDir = path.join(outputRoot, target);
    fs.mkdirSync(targetDir, { recursive: true });
    await prepareMafft(target, targetDir);
    await prepareMuscle(target, targetDir);
    console.info(`Prepared MAFFT ${MAFFT_VERSION} and MUSCLE ${MUSCLE_VERSION} for ${target}.`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
