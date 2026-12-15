/**
 * MAFFT helper programs bundled with the app, shared by prepare-aligners.js (official
 * packages), build-aligners.sh (source builds) and validate-aligners.js.
 *
 * These are the helpers MAFFT's driver script calls for --auto, FFT-NS-2, FFT-NS-i, L-INS-i,
 * G-INS-i and E-INS-i (plus output conversion). RNA-structure, BLAST/LAST, MPI and homology
 * extensions are left out.
 *
 *   node scripts/mafft-helpers.js      prints the names separated by spaces
 */
const MAFFT_HELPERS = [
  "addsingle", "countlen", "disttbfast", "dndfast7", "dndpre", "dvtditr", "f2cl", "filter",
  "makedirectionlist", "nodepair", "pairlocalalign", "replaceu", "restoreu", "setcore",
  "setdirection", "splittbfast", "tbfast", "version"
];

module.exports = { MAFFT_HELPERS };

if (require.main === module) console.log(MAFFT_HELPERS.join(" "));
