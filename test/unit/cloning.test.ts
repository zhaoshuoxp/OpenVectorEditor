import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  annealingFromPrimer3,
  annealingRegion,
  buildClone,
  buildCloningPrimers,
  checkClonedOrf,
  cleanPastedSequence,
  cloningPrimer3Request,
  cutBackbone,
  cutsInInsert,
  describeBackboneBalance,
  describeInsertCuts,
  digestSequence,
  describeMcs,
  endsPair,
  findEnzyme,
  findMcsRegions,
  isCommonEnzyme,
  isInsideMcs,
  isMcsName,
  listEnzymes,
  mcsRegionAt,
  PRIMER3_MAX_SIZE,
  PRIMER3_MIN_TEMPLATE,
  primer3Unavailable,
  recommendDigests,
  reverseComplement,
  translate
} from "../../src/renderer/domain/cloning";
import { primerDesignRequestSchema } from "@ove/contracts";
import { rangeCovers, rangesOverlap } from "../../src/renderer/domain/cloning/orf";
import type { CutSite } from "../../src/renderer/domain/cloning";
import { groupSiteOptions, siteOptions } from "../../src/renderer/tools/CloneWizardPanel";

const ecoRI = findEnzyme("EcoRI")!;
const bamHI = findEnzyme("BamHI")!;
const bsaI = findEnzyme("BsaI")!;

/** A small circular vector: a filler backbone, then GAATTC - stuffer - GGATCC. */
const BACKBONE_FILLER = "ACGTTGCAAGCTTAGCGGATAACAATTTCACACAGGAAACAGCTATGACCATGATTACG";
const VECTOR_SEQUENCE = `${BACKBONE_FILLER}GAATTCTTTTTTTTTTGGATCCAAAACCCCGGGGTTTTAAAA`;
const vector = {
  name: "pTest",
  circular: true,
  sequence: VECTOR_SEQUENCE,
  features: [{ id: "f1", name: "promoter", start: 0, end: 29, forward: true }]
};

/** The clone is circular, so a junction may sit across position 0. */
function circularContains(sequence: string, motif: string): boolean {
  return `${sequence}${sequence}`.includes(motif);
}

function siteOf(enzyme: typeof ecoRI): CutSite {
  const digest = digestSequence(VECTOR_SEQUENCE, true, [enzyme]);
  return digest[0]!.sites[0]!;
}

describe("pasted sequence cleaning", () => {
  it("reads a FASTA record and keeps only its bases", () => {
    const cleaned = cleanPastedSequence(">gene1 my insert\nacgt acgt\nACGTACGT\n");
    expect(cleaned).toMatchObject({ sequence: "ACGTACGTACGTACGT", name: "gene1", format: "fasta" });
    expect(cleaned.warnings).toEqual([]);
  });

  it("uses the first record of a multi-record FASTA and says so", () => {
    const cleaned = cleanPastedSequence(">one\nACGT\n>two\nTTTT\n");
    expect(cleaned.sequence).toBe("ACGT");
    expect(cleaned.warnings).toEqual([expect.stringContaining("2 FASTA records")]);
  });

  it("reads the ORIGIN block of a GenBank file with its name and topology", () => {
    const genbank = [
      "LOCUS       pUC19        2686 bp    DNA     circular SYN 01-JAN-1980",
      "FEATURES             Location/Qualifiers",
      "ORIGIN",
      "        1 acgtacgtac gtttttttt",
      "       21 ggggcccc",
      "//"
    ].join("\n");
    expect(cleanPastedSequence(genbank)).toMatchObject({
      sequence: "ACGTACGTACGTTTTTTTTGGGGCCCC",
      name: "pUC19",
      format: "genbank",
      circular: true
    });
  });

  it("strips the numbers and spaces of a sequence copied from a web page", () => {
    const cleaned = cleanPastedSequence("  1 atgcatgc atgcatgc\n 17 ttttcccc  ");
    expect(cleaned).toMatchObject({ sequence: "ATGCATGCATGCATGCTTTTCCCC", format: "plain" });
  });

  it("turns RNA into DNA and keeps ambiguity codes with a warning", () => {
    expect(cleanPastedSequence("ACGUACGUACGU").sequence).toBe("ACGTACGTACGT");
    const ambiguous = cleanPastedSequence("ACGTRYACGT");
    expect(ambiguous.sequence).toBe("ACGTRYACGT");
    expect(ambiguous.warnings).toEqual([expect.stringContaining("ambiguity codes R, Y")]);
  });

  it("reads nothing from a protein instead of keeping the letters that look like bases", () => {
    const cleaned = cleanPastedSequence(">pep\nMSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDAT\n");
    expect(cleaned.warnings).toEqual([expect.stringContaining("looks like a protein")]);
    expect(cleaned.sequence).toBe("");
    expect(cleaned.name).toBe("pep");
  });

  it("reads U as T even when the text also holds T", () => {
    const cleaned = cleanPastedSequence("  1 atgc-atgc 9 ACGU*ACGU\n");
    expect(cleaned.sequence).toBe("ATGCATGCACGTACGT");
    expect(cleaned.warnings).toEqual([expect.stringContaining("both T and U")]);
    expect(cleaned.removed).toEqual([]);
  });

  it("returns nothing for empty input", () => {
    expect(cleanPastedSequence("   ")).toEqual({ sequence: "", format: "plain", removed: [], warnings: [] });
  });
});

describe("restriction analysis", () => {
  it("knows the common enzymes", () => {
    expect(listEnzymes().length).toBeGreaterThan(200);
    expect(findEnzyme("ecori")).toMatchObject({ name: "EcoRI", site: "GAATTC" });
  });

  it("finds each cut once in the test vector", () => {
    const digest = digestSequence(VECTOR_SEQUENCE, true, [ecoRI, bamHI]);
    expect(digest.map(({ enzyme, sites }) => [enzyme.name, sites.length])).toEqual([["EcoRI", 1], ["BamHI", 1]]);
    expect(digest[0]!.sites[0]).toMatchObject({
      start: BACKBONE_FILLER.length,
      topSnip: BACKBONE_FILLER.length + 1,
      overhang: "AATT",
      overhangType: "5'"
    });
  });

  it("marks a Type IIS enzyme as unusable here", () => {
    const [digest] = digestSequence(`AAAA${bsaI.site}AAAAAAAAAAAA`, true, [bsaI]);
    expect(digest!.sites[0]!.unusable).toMatch(/Type IIS/);
  });

  it("splits the vector into a backbone and the piece between the cuts", () => {
    const backbone = cutBackbone({ sequence: VECTOR_SEQUENCE, upstream: siteOf(ecoRI), downstream: siteOf(bamHI) });
    expect(backbone.removed).toBe("AATTCTTTTTTTTTTG");
    expect(backbone.sequence).toHaveLength(VECTOR_SEQUENCE.length - backbone.removed.length);
    expect(backbone.sequence.startsWith("GATCC")).toBe(true);
    expect(backbone.sequence.endsWith("G")).toBe(true);
    expect(backbone.upstreamRemnant).toBe("AATTC");
    expect(backbone.downstreamRemnant).toBe("G");
  });
});

describe("clone assembly", () => {
  const insert = "ATG" + "AAACCCGGGTTT".repeat(5) + "TAA";

  it("puts the insert between the sites and leaves both of them intact", () => {
    const clone = buildClone({
      vector,
      insert,
      insertName: "gene",
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      method: "ligation"
    });
    const sequence = clone.document.sequence!;
    expect(circularContains(sequence, `GAATTC${insert}GGATCC`)).toBe(true);
    expect(sequence).toHaveLength(VECTOR_SEQUENCE.length - 16 + insert.length + 6);
    expect(sequence.slice(clone.insertStart, clone.insertEnd + 1)).toBe(insert);
    expect(clone.document.circular).toBe(true);
    expect(clone.document.name).toBe("pTest_gene");
    // The vector's own annotation travelled with its bases.
    const promoter = (clone.document.features as Array<{ name: string; start: number; end: number }>)
      .find(({ name }) => name === "promoter")!;
    expect(sequence.slice(promoter.start, promoter.end + 1)).toBe(VECTOR_SEQUENCE.slice(0, 30));
  });

  it("joins the insert without a scar for Gibson assembly", () => {
    const clone = buildClone({
      vector,
      insert,
      insertName: "gene",
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      method: "gibson"
    });
    const sequence = clone.document.sequence!;
    expect(circularContains(sequence, `G${insert}GATCC`)).toBe(true);
    expect(sequence).not.toContain("GAATTC");
    expect(sequence.slice(clone.insertStart, clone.insertEnd + 1)).toBe(insert);
  });

  it("opens the vector at one site and warns that the insert can go in either way", () => {
    const site = siteOf(ecoRI);
    const clone = buildClone({ vector, insert, insertName: "gene", upstream: site, downstream: site, method: "ligation" });
    const sequence = clone.document.sequence!;
    expect(sequence).toHaveLength(VECTOR_SEQUENCE.length + insert.length + 6);
    expect(circularContains(sequence, `GAATTC${insert}GAATTC`)).toBe(true);
    expect(clone.warnings.join(" ")).toMatch(/either way round/);
  });

  it("refuses a linear vector and an enzyme that cuts outside its site", () => {
    expect(() => buildClone({
      vector: { ...vector, circular: false },
      insert,
      insertName: "gene",
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      method: "ligation"
    })).toThrow(/circular/);
    const type2s = { ...siteOf(ecoRI), unusable: "BsaI cuts outside its recognition site (Type IIS); use a Golden Gate workflow." };
    expect(() => buildClone({ vector, insert, insertName: "g", upstream: type2s, downstream: siteOf(bamHI), method: "ligation" }))
      .toThrow(/Type IIS/);
  });
});

describe("cloning primers", () => {
  const insert = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATTAA";
  const backbone = cutBackbone({ sequence: VECTOR_SEQUENCE, upstream: siteOf(ecoRI), downstream: siteOf(bamHI) });

  it("adds protective bases and the two sites for a ligation", () => {
    const primers = buildCloningPrimers({
      method: "ligation",
      insert,
      vectorSequence: VECTOR_SEQUENCE,
      backbone,
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      protective: "TTTT",
      overlapLength: 25,
      forwardAnneal: insert.slice(0, 20),
      reverseAnneal: reverseComplement(insert.slice(-20))
    });
    expect(primers.forward.sequence).toBe(`TTTTGAATTC${insert.slice(0, 20)}`);
    expect(primers.reverse.sequence).toBe(`TTTTGGATCC${reverseComplement(insert.slice(-20))}`);
    expect(primers.ampliconLength).toBe(insert.length + 20);
    expect(primers.forward.annealTm).toBeGreaterThan(40);
  });

  it("copies the vector ends onto the primers for Gibson assembly", () => {
    const primers = buildCloningPrimers({
      method: "gibson",
      insert,
      vectorSequence: VECTOR_SEQUENCE,
      backbone,
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      protective: "TTTT",
      overlapLength: 25,
      forwardAnneal: insert.slice(0, 20),
      reverseAnneal: reverseComplement(insert.slice(-20))
    });
    expect(primers.forward.tail).toBe(backbone.sequence.slice(-25));
    expect(primers.reverse.tail).toBe(reverseComplement(backbone.sequence.slice(0, 25)));
    expect(primers.overlapTm).toBeGreaterThan(40);
    // The amplicon spans the insert plus both arms, and its ends match the vector.
    const amplicon = `${primers.forward.sequence}${insert.slice(20, insert.length - 20)}${reverseComplement(primers.reverse.sequence)}`;
    expect(amplicon).toBe(`${backbone.sequence.slice(-25)}${insert}${backbone.sequence.slice(0, 25)}`);
  });

  it("warns when the chosen enzyme also cuts the insert", () => {
    const primers = buildCloningPrimers({
      method: "ligation",
      insert: `${insert}GAATTC${insert}`,
      vectorSequence: VECTOR_SEQUENCE,
      backbone,
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      protective: "TTTT",
      overlapLength: 25,
      forwardAnneal: insert.slice(0, 20),
      reverseAnneal: reverseComplement(insert.slice(-20))
    });
    expect(primers.notes.join(" ")).toMatch(/EcoRI cuts inside the insert/);
  });

  it("shows the melting temperature of whoever chose the annealing region", () => {
    const primers = buildCloningPrimers({
      method: "ligation",
      insert,
      vectorSequence: VECTOR_SEQUENCE,
      backbone,
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      protective: "TTTT",
      overlapLength: 25,
      forwardAnneal: insert.slice(0, 20),
      reverseAnneal: reverseComplement(insert.slice(-20)),
      annealTm: { forward: 59.8, reverse: 60.4 }
    });
    expect([primers.forward.annealTm, primers.reverse.annealTm]).toEqual([59.8, 60.4]);
  });

  it("grows the annealing region until it melts at the wanted temperature", () => {
    const anneal = annealingRegion(insert, { targetTm: 60, minLength: 18, maxLength: 32 }, true);
    expect(insert.startsWith(anneal)).toBe(true);
    expect(anneal.length).toBeGreaterThanOrEqual(18);
    const reverse = annealingRegion(insert, { targetTm: 60, minLength: 18, maxLength: 32 }, false);
    expect(reverseComplement(insert).startsWith(reverse)).toBe(true);
  });

  it("warns about an enzyme whose degenerate site matches different bases in the insert", () => {
    // AccI reads GTMKAC: the vector happens to carry GTCGAC, the insert GTATAC.
    const accI = findEnzyme("AccI")!;
    const vectorWithAcc = `${BACKBONE_FILLER}GTCGACTTTTTTTTTTGGATCC`;
    const site = digestSequence(vectorWithAcc, true, [accI])[0]!.sites[0]!;
    const downstream = digestSequence(vectorWithAcc, true, [bamHI])[0]!.sites[0]!;
    const backbone = cutBackbone({ sequence: vectorWithAcc, upstream: site, downstream });
    const set = buildCloningPrimers({
      method: "ligation",
      insert: "ATGAAAGTATACAAACCCGGGTTTAAACCCGGGTTTTAA",
      vectorSequence: vectorWithAcc,
      backbone,
      upstream: site,
      downstream,
      protective: "TTTT",
      overlapLength: 25,
      forwardAnneal: "ATGAAAGTATACAAACCCGG",
      reverseAnneal: "TTAAAACCCGGGTTTAAACC"
    });
    expect(set.notes.join(" ")).toContain("AccI cuts inside the insert once");
  });

  it("takes a lower-ranked Primer3 pair when it is the one that sits at both ends", () => {
    const insert = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTT";
    const result = {
      results: [
        { forward: { sequence: insert.slice(5, 25), tm: "60.0" }, reverse: { sequence: "ACGTACGTACGTACGTACGT", tm: "60.0" } },
        {
          forward: { sequence: insert.slice(0, 20), tm: "61.5" },
          reverse: { sequence: reverseComplement(insert.slice(insert.length - 20)), tm: "61.0" }
        }
      ]
    };
    const picked = annealingFromPrimer3(result, insert);
    expect(picked).not.toBeNull();
    expect(picked!.index).toBe(1);
    expect(picked!.forward).toBe(insert.slice(0, 20));
    expect(picked!.tm.forward).toBe(61.5);
  });

  it("asks Primer3 for a product that is exactly the insert", () => {
    const request = cloningPrimer3Request(insert, { targetTm: 60, minLength: 18, maxLength: 30 });
    expect(request).toMatchObject({
      sequence: insert,
      productSizeRange: `${insert.length}-${insert.length}`,
      task: "cloning",
      includedRegion: { start: 0, length: insert.length }
    });
  });

  it("only takes a Primer3 pair that sits at the ends of the insert, and keeps its Tm", () => {
    const good = {
      results: [{
        forward: { sequence: insert.slice(0, 22), tm: "59.8" },
        reverse: { sequence: reverseComplement(insert.slice(-21)), tm: "60.4" }
      }]
    };
    expect(annealingFromPrimer3(good, insert)).toEqual({
      index: 0,
      forward: insert.slice(0, 22),
      reverse: reverseComplement(insert.slice(-21)),
      tm: { forward: 59.8, reverse: 60.4 }
    });
    const inside = { results: [{ forward: { sequence: insert.slice(3, 25) }, reverse: { sequence: reverseComplement(insert.slice(-21)) } }] };
    expect(annealingFromPrimer3(inside, insert)).toBeNull();
  });
});

describe("reading frame check", () => {
  const codingInsert = `ATG${"AAACCCGGGTTT".repeat(5)}TAA`;

  it("reports an insert that reads cleanly through the clone", () => {
    const clone = buildClone({
      vector,
      insert: codingInsert,
      insertName: "gene",
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      method: "ligation"
    });
    const check = checkClonedOrf(clone.document.sequence!, clone.insertStart, clone.insertEnd);
    expect(check).toMatchObject({ multipleOfThree: true, internalStops: 0, startsWithAtg: true, endsWithStop: true });
    expect(check.insertTranslation).toBe(`M${"KPGF".repeat(5)}*`);
    expect(check.longestSpanningOrf).toMatchObject({ coversInsert: true, forward: true });
    expect(check.notes.join(" ")).toMatch(/runs through the whole insert on the top strand/);
  });

  it("reports an insert whose length shifts the frame", () => {
    const shifted = `${codingInsert}A`;
    const clone = buildClone({
      vector,
      insert: shifted,
      insertName: "gene",
      upstream: siteOf(ecoRI),
      downstream: siteOf(bamHI),
      method: "gibson"
    });
    const check = checkClonedOrf(clone.document.sequence!, clone.insertStart, clone.insertEnd);
    expect(check.multipleOfThree).toBe(false);
    expect(check.notes.join(" ")).toMatch(/not a multiple of 3/);
  });

  it("counts a stop codon inside the insert", () => {
    const stopped = `ATGAAATAACCCGGG${"TTTAAACCCGGG".repeat(4)}TAA`;
    const check = checkClonedOrf(stopped, 0, stopped.length - 1);
    expect(check.internalStops).toBe(1);
    expect(translate("ATGTAA")).toBe("M*");
  });
});

/** A polylinker in the middle of a backbone that carries few sites of its own. */
const POLYLINKER = "GAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTT";
const QUIET_FILLER = "ATATTTACATTTACATTTACAATTTAC".repeat(12);
/** A lone EcoRV site on the far side of the backbone, well outside the polylinker. */
const LONE_SITE = "GATATC";
const POLYLINKER_START = QUIET_FILLER.length * 2 + LONE_SITE.length;
const POLYLINKER_END = POLYLINKER_START + POLYLINKER.length - 1;
const polylinkerVector = {
  name: "pPoly",
  circular: true,
  sequence: `${QUIET_FILLER}${LONE_SITE}${QUIET_FILLER}${POLYLINKER}${QUIET_FILLER}`
};

function mcsOf(document: { name: string; circular: boolean; sequence: string; features?: unknown[] }) {
  const digest = digestSequence(document.sequence, document.circular, listEnzymes());
  return findMcsRegions(document as never, digest);
}

describe("multiple cloning site", () => {
  it("finds the polylinker as the densest run of unique sites", () => {
    const [region, ...rest] = mcsOf(polylinkerVector);
    expect(rest).toHaveLength(0);
    expect(region).toMatchObject({ start: POLYLINKER_START, end: POLYLINKER_END, source: "cluster" });
    expect(region!.sites.map(({ primary }) => primary)).toEqual(
      expect.arrayContaining(["EcoRI", "SacI", "KpnI", "SmaI", "BamHI", "XbaI", "SalI", "PstI", "SphI", "HindIII"])
    );
  });

  it("names the enzyme a protocol uses when several cut in the same place", () => {
    const [region] = mcsOf(polylinkerVector);
    const bam = region!.sites.find(({ names }) => names.includes("BamHI"));
    expect(bam!.primary).toBe("BamHI");
    expect(bam!.names).toContain("BnaI");
  });

  it("takes an annotated polylinker over the densest run", () => {
    const annotated = {
      ...polylinkerVector,
      features: [
        { id: "f1", name: "lacZ", start: 0, end: 20, forward: true },
        { id: "f2", name: "MCS", start: POLYLINKER_START + 12, end: POLYLINKER_END, forward: true }
      ]
    };
    const [region] = mcsOf(annotated);
    expect(region).toMatchObject({ start: POLYLINKER_START + 12, end: POLYLINKER_END, source: "annotation", name: "MCS" });
    // The EcoRI site sits in the first 12 bases, so the annotation leaves it out.
    expect(region!.sites.map(({ primary }) => primary)).not.toContain("EcoRI");
    expect(region!.sites.map(({ primary }) => primary)).toContain("BamHI");
  });

  it("reads a polylinker named in other words, on a part as well as a feature", () => {
    const named = {
      ...polylinkerVector,
      parts: [{ id: "p1", name: "Multiple Cloning Site", start: POLYLINKER_START, end: POLYLINKER_END, forward: true }]
    };
    expect(mcsOf(named)[0]).toMatchObject({ source: "annotation", name: "Multiple Cloning Site" });
  });

  it("falls back to the cluster when the annotation holds no usable site", () => {
    const annotated = {
      ...polylinkerVector,
      features: [{ id: "f1", name: "MCS", start: 5, end: 40, forward: true }]
    };
    const [region] = mcsOf(annotated);
    expect(region).toMatchObject({ source: "cluster", start: POLYLINKER_START });
  });

  it("names each annotated region separately", () => {
    const annotated = {
      ...polylinkerVector,
      features: [
        { id: "f1", name: "MCS1", start: POLYLINKER_START, end: POLYLINKER_START + 20, forward: true },
        { id: "f2", name: "MCS2", start: POLYLINKER_START + 21, end: POLYLINKER_END, forward: true }
      ]
    };
    const regions = mcsOf(annotated);
    expect(regions.map(({ name }) => name)).toEqual(["MCS1", "MCS2"]);
    expect(regions.every(({ sites }) => sites.length > 0)).toBe(true);
    const [first, second] = regions;
    expect(mcsRegionAt(regions, second!.sites[0]!.start, second!.sites[0]!.end)!.name).toBe("MCS2");
    expect(mcsRegionAt(regions, first!.sites[0]!.start, first!.sites[0]!.end)!.name).toBe("MCS1");
  });

  it("says plainly when an annotated region has no unique site", () => {
    const region = { start: 9, end: 39, source: "annotation" as const, name: "MCS", sites: [] };
    expect(describeMcs(region)).toBe("MCS at 10–40: no enzyme cuts there exactly once.");
  });

  it("finds nothing when the unique sites are spread out", () => {
    const spread = { name: "pSpread", circular: true, sequence: `${QUIET_FILLER}GAATTC${QUIET_FILLER}GGATCC${QUIET_FILLER}` };
    expect(mcsOf(spread)).toEqual([]);
  });

  it("answers whether a chosen site is inside the region", () => {
    const regions = mcsOf(polylinkerVector);
    expect(isInsideMcs(regions, POLYLINKER_START, POLYLINKER_START + 5)).toBe(true);
    expect(isInsideMcs(regions, 10, 15)).toBe(false);
    expect(mcsRegionAt(regions, 10, 15)).toBeUndefined();
  });

  it("says where the region is and which enzymes cut there", () => {
    const [cluster] = mcsOf(polylinkerVector);
    expect(describeMcs(cluster!)).toContain("No multiple cloning site is annotated");
    expect(describeMcs(cluster!)).toContain(`${POLYLINKER_START + 1}\u2013${POLYLINKER_END + 1}`);
    expect(describeMcs(cluster!)).toMatch(/and \d+ more\.$/);

    const annotated = {
      ...polylinkerVector,
      features: [{ id: "f1", name: "MCS", start: POLYLINKER_START, end: POLYLINKER_END, forward: true }]
    };
    expect(describeMcs(mcsOf(annotated)[0]!)).toMatch(/^MCS at \d+\u2013\d+: EcoRI, /);
  });
});

describe("site pickers", () => {
  it("offers the polylinker's sites before the rest", () => {
    const digest = digestSequence(polylinkerVector.sequence, true, listEnzymes());
    const regions = findMcsRegions(polylinkerVector as never, digest);
    const grouped = groupSiteOptions(siteOptions(digest), regions);
    expect(grouped.label).toBe("In the densest run of unique sites");
    expect(grouped.inMcs.length).toBeGreaterThan(8);
    expect(grouped.inMcs.every(({ site }) => site.start >= POLYLINKER_START && site.end <= POLYLINKER_END)).toBe(true);
    // Only the lone EcoRV site is left over, once for each name it goes by.
    expect([...new Set(grouped.rest.map(({ site }) => site.start))]).toEqual([QUIET_FILLER.length]);
  });

  it("puts no group in front when nothing stands out", () => {
    const spread = `${QUIET_FILLER}GAATTC${QUIET_FILLER}GGATCC${QUIET_FILLER}`;
    const digest = digestSequence(spread, true, listEnzymes());
    const grouped = groupSiteOptions(siteOptions(digest), findMcsRegions({ name: "p", circular: true, sequence: spread } as never, digest));
    expect(grouped.inMcs).toEqual([]);
    expect(grouped.label).toBe("");
  });
});

describe("the cloning enzymes' own sites in the insert", () => {
  it("separates a site in the middle of the insert from one at its end", () => {
    const insert = `GGTACC${"ATTTACAAA".repeat(6)}GGTACC${"ATTTACAAA".repeat(6)}`;
    const [cut] = cutsInInsert(insert, ["KpnI"]);
    expect(cut).toEqual({ enzyme: "KpnI", internal: [61], nearEnd: [1] });
  });

  it("finds a degenerate site wherever it matches, not only as the vector spells it", () => {
    // AccI reads GTMKAC; the vector carries GTCGAC, the insert GTATAC.
    const insert = `ATGAAA${"CCCTTTAAAGGG".repeat(3)}GTATAC${"CCCTTTAAAGGG".repeat(3)}TAA`;
    expect(cutsInInsert(insert, ["AccI"])).toEqual([{ enzyme: "AccI", internal: [43], nearEnd: [] }]);
  });

  it("says nothing when neither enzyme cuts the insert", () => {
    expect(cutsInInsert("ATGAAACCCGGGTTTTAA", ["KpnI", "XhoI"])).toEqual([]);
  });

  it("explains an internal site differently for each method", () => {
    const cuts = [{ enzyme: "KpnI", internal: [61], nearEnd: [] }];
    expect(describeInsertCuts(cuts, "ligation").join(" ")).toContain("would cut the insert apart");
    expect(describeInsertCuts(cuts, "gibson").join(" ")).toContain("does not digest the insert");
  });

  it("asks about a ready-made fragment when the site sits at an end", () => {
    const notes = describeInsertCuts([{ enzyme: "KpnI", internal: [], nearEnd: [1] }], "ligation");
    expect(notes.join(" ")).toContain("paste the insert without it");
  });
});

describe("the polylinker annotation of the clone", () => {
  const FILLER = "ACGTTGCAAGCTTAGCGGATAACAATTTCACACAGGAAACAGCTATGACCATGATTACG";
  const POLY = "GAATTCTTTTTTGGTACCTTTTTTCTCGAGTTTTTT";
  const PLASMID = `${FILLER}${POLY}AAAACCCCGGGGTTTTAAAACCCCGGGGTTTTAAAACCCC`;
  const polyStart = FILLER.length;
  const polyEnd = FILLER.length + POLY.length - 1;
  const siteIn = (name: string): CutSite => digestSequence(PLASMID, true, [findEnzyme(name)!])[0]!.sites[0]!;

  const cloneWith = (features: unknown) => buildClone({
    vector: { name: "pTest", circular: true, sequence: PLASMID, features: features as never },
    insert: "ATGAAACCCGGGTTTAAACCCGGGTTTAAACCCGGGTAA",
    insertName: "gene",
    upstream: siteIn("KpnI"),
    downstream: siteIn("XhoI"),
    method: "ligation"
  });
  const namesOf = (value: unknown): string[] =>
    (Array.isArray(value) ? value : Object.values(value ?? {})).map((feature) => String((feature as { name: string }).name));

  it("leaves out the polylinker the insert was cloned into", () => {
    const clone = cloneWith([{ id: "m1", name: "MCS", start: polyStart, end: polyEnd }]);
    expect(namesOf(clone.document.features)).toEqual(["gene"]);
    expect(clone.warnings.join(" ")).toContain("MCS was left out of the clone");
  });

  it("keeps a second polylinker the digest never touched", () => {
    const clone = cloneWith([
      { id: "m1", name: "MCS1", start: polyStart, end: polyEnd },
      { id: "m2", name: "MCS2", start: 0, end: 20 }
    ]);
    expect(namesOf(clone.document.features)).toEqual(["MCS2", "gene"]);
    expect(clone.warnings.join(" ")).toContain("MCS1 was left out");
  });

  it("handles the annotations as the editor holds them, keyed by id", () => {
    const clone = cloneWith({ a: { id: "m1", name: "polylinker", start: polyStart, end: polyEnd } });
    expect(namesOf(clone.document.features)).toEqual(["gene"]);
  });

  it("leaves other features alone", () => {
    const clone = cloneWith([{ id: "f1", name: "promoter", start: 0, end: 29 }]);
    expect(namesOf(clone.document.features)).toEqual(["promoter", "gene"]);
    expect(clone.warnings.join(" ")).not.toContain("left out of the clone");
  });
});

describe("enzymes for checking the finished clone", () => {
  const PLASMID = readFileSync(path.resolve("pA11990.gb"), "utf8");
  const VECTOR = PLASMID.slice(PLASMID.indexOf("ORIGIN") + 6).replace(/[^acgtACGT]/g, "").toUpperCase();
  // sfGFP with its own CTCGAG spelled CTGGAG, so each cloning enzyme cuts the clone once.
  const INSERT =
    "ATGAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGG" +
    "CACAAATTTTCTGTCCGTGGAGAGGGTGAAGGTGATGCTACAAACGGAAAACTCACCCTTAAATTTATTTGC" +
    "ACTACTGGAAAACTACCTGTTCCGTGGCCAACACTTGTCACTACTCTGACCTATGGTGTTCAATGCTTTTCC" +
    "CGTTATCCGGATCATATGAAACGGCATGACTTTTTCAAGAGTGCCATGCCCGAAGGTTATGTACAGGAACGC" +
    "ACTATATCTTTCAAAGATGACGGGACCTACAAGACGCGTGCTGAAGTCAAGTTTGAAGGTGATACCCTTGTT" +
    "AATCGTATCGAGTTAAAAGGTATTGATTTTAAAGAAGATGGAAACATTCTTGGACACAAACTGGAGTACAAC" +
    "TTTAACTCACACAATGTATACATCACGGCAGACAAACAAAAGAATGGAATCAAAGCTAACTTCAAAATTCGC" +
    "CACAACGTTGAAGATGGTTCCGTTCAACTAGCAGACCATTATCAACAAAATACTCCAATTGGCGATGGCCCT" +
    "GTCCTTTTACCAGACAACCATTACCTGTCGACACAATCTGCCCTTTCGAAAGATCCCAACGAAAAGCGTGAC" +
    "CACATGGTCCTTCTTGAGTTTGTAACTGCTGCTGGGATTACACATGGCATGGATGAGCTCTACAAATAA";
  const siteIn = (name: string): CutSite => digestSequence(VECTOR, true, [findEnzyme(name)!])[0]!.sites[0]!;

  it("reads the fixture used for these digests", () => {
    expect(VECTOR).toHaveLength(6705);
  });

  it("offers the cloning pair, which cuts the insert back out", () => {
    const clone = buildClone({
      vector: { name: "pA11990", circular: true, sequence: VECTOR },
      insert: INSERT, insertName: "gene",
      upstream: siteIn("KpnI"), downstream: siteIn("XhoI"), method: "ligation"
    });
    const [first] = recommendDigests({
      clone: clone.document.sequence!, vector: VECTOR,
      insertStart: clone.insertStart, insertEnd: clone.insertEnd,
      releaseWith: ["KpnI", "XhoI"], orientationUnknown: clone.orientationUnknown
    });
    expect(first).toMatchObject({ purpose: "release", enzymes: ["KpnI", "XhoI"] });
    expect(first!.fragments[1]).toBe(INSERT.length + 2);
    expect(first!.tells).toContain("Cuts the insert back out");
  });

  it("names enzymes a protocol would use rather than their isoschizomers", () => {
    const clone = buildClone({
      vector: { name: "pA11990", circular: true, sequence: VECTOR },
      insert: INSERT, insertName: "gene",
      upstream: siteIn("KpnI"), downstream: siteIn("XhoI"), method: "ligation"
    });
    const picks = recommendDigests({
      clone: clone.document.sequence!, vector: VECTOR,
      insertStart: clone.insertStart, insertEnd: clone.insertEnd,
      releaseWith: ["KpnI", "XhoI"]
    });
    expect(picks.length).toBeGreaterThan(1);
    expect(picks.flatMap(({ enzymes }) => enzymes).every(isCommonEnzyme)).toBe(true);
  });

  it("adds a digest that reads the direction when the insert could go in either way", () => {
    const stuI = siteIn("StuI");
    const clone = buildClone({
      vector: { name: "pA11990", circular: true, sequence: VECTOR },
      insert: INSERT, insertName: "gene",
      upstream: stuI, downstream: stuI, method: "ligation"
    });
    expect(clone.orientationUnknown).toBe(true);
    const picks = recommendDigests({
      clone: clone.document.sequence!, vector: VECTOR,
      insertStart: clone.insertStart, insertEnd: clone.insertEnd,
      releaseWith: ["StuI"], orientationUnknown: true,
      ...(clone.oppositeOrientation ? { oppositeClone: clone.oppositeOrientation } : {})
    });
    const orientation = picks.find(({ purpose }) => purpose === "orientation");
    expect(orientation).toBeDefined();
    expect(orientation!.flippedFragments).not.toEqual(orientation!.fragments);
    expect(picks.filter(({ purpose }) => purpose === "orientation")).toHaveLength(1);
  });

  it("offers nothing for a plasmid too small to read off a gel", () => {
    expect(recommendDigests({ clone: "ACGT".repeat(50), vector: "ACGT".repeat(40), insertStart: 0, insertEnd: 39 })).toEqual([]);
  });
});

describe("fixes from the review of the cloning domain", () => {
  const insert = "ATG" + "AAACCCGGGTTT".repeat(5) + "TAA";

  describe("the order of the two sites", () => {
    it("warns when the digest keeps the stretch between the cuts and removes the plasmid", () => {
      const options = { vector, insert, insertName: "gene", method: "ligation" as const };
      const straight = buildClone({ ...options, upstream: siteOf(ecoRI), downstream: siteOf(bamHI) });
      expect(straight.warnings.join(" ")).not.toContain("keeps only");

      const swapped = buildClone({ ...options, upstream: siteOf(bamHI), downstream: siteOf(ecoRI) });
      expect(swapped.warnings[0]).toMatch(/removes \d+ bp and keeps only \d+ bp/);
      expect(describeBackboneBalance(cutBackbone({ sequence: VECTOR_SEQUENCE, upstream: siteOf(bamHI), downstream: siteOf(ecoRI) })))
        .toMatch(/keeps only/);
      expect(describeBackboneBalance(cutBackbone({ sequence: VECTOR_SEQUENCE, upstream: siteOf(ecoRI), downstream: siteOf(bamHI) })))
        .toBeNull();
    });

    it("says nothing about a single cut or a polylinker that runs across the origin", () => {
      const single = buildClone({ vector, insert, insertName: "gene", upstream: siteOf(ecoRI), downstream: siteOf(ecoRI), method: "ligation" });
      expect(single.warnings.join(" ")).not.toContain("keeps only");

      // Start the sequence in the middle of the stuffer: EcoRI is now near the end and BamHI near the start.
      const turn = BACKBONE_FILLER.length + 12;
      const wrapped = `${VECTOR_SEQUENCE.slice(turn)}${VECTOR_SEQUENCE.slice(0, turn)}`;
      const siteIn = (name: string) => digestSequence(wrapped, true, [findEnzyme(name)!])[0]!.sites[0]!;
      const clone = buildClone({
        vector: { ...vector, sequence: wrapped, features: [] },
        insert,
        insertName: "gene",
        upstream: siteIn("EcoRI"),
        downstream: siteIn("BamHI"),
        method: "ligation"
      });
      expect(clone.warnings.join(" ")).not.toContain("keeps only");
      expect(circularContains(clone.document.sequence!, `GAATTC${insert}GGATCC`)).toBe(true);
    });
  });

  describe("a vector that does not state its topology", () => {
    const filler = "ACGTTGCAAGCTTAGCGGATAACAATTTCACACAGGAAACAGCTATGACCATGATTACG";
    const plasmid = `${filler}GAATTCTTTTTTGGTACCTTTTTTCTCGAGTTTTTT${"AAAACCCCGGGGTTTT".repeat(3)}`;
    const kpnI = digestSequence(plasmid, true, [findEnzyme("KpnI")!])[0]!.sites[0]!;
    const xhoI = digestSequence(plasmid, true, [findEnzyme("XhoI")!])[0]!.sites[0]!;
    const lacZ = { id: "lacZ", name: "lacZa", start: kpnI.start - 10, end: xhoI.end + 10, forward: true };
    const build = (circular: boolean | undefined) => buildClone({
      vector: { name: "pT", sequence: plasmid, features: [lacZ], ...(circular === undefined ? {} : { circular }) } as never,
      insert,
      insertName: "gene",
      upstream: kpnI,
      downstream: xhoI,
      method: "ligation"
    });

    it("keeps a feature that spans both cuts whole, round the insert, as for a circular vector", () => {
      const clone = build(undefined);
      expect(clone.document.circular).toBe(true);
      expect(clone.document.features).toEqual(build(true).document.features);

      const feature = (clone.document.features as Array<{ name: string; start: number; end: number }>)
        .find(({ name }) => name === "lacZa")!;
      const length = clone.document.sequence!.length;
      const kept = (kpnI.topSnip - lacZ.start) + clone.backbone.upstreamRemnant.length + insert.length
        + clone.backbone.downstreamRemnant.length + (lacZ.end - xhoI.topSnip + 1);
      expect(((feature.end - feature.start + length) % length) + 1).toBe(kept);
    });
  });

  describe("the ends of the two enzymes", () => {
    const polylinker = `${QUIET_FILLER}AAGCTTCCCCCCGAGCTCCCCCCGGATCCAGATCT${QUIET_FILLER}`;
    const siteIn = (name: string) => digestSequence(polylinker, true, [findEnzyme(name)!])[0]!.sites[0]!;
    const cloneWith = (upstream: string, downstream: string) => buildClone({
      vector: { name: "pPoly", circular: true, sequence: polylinker },
      insert,
      insertName: "gene",
      upstream: siteIn(upstream),
      downstream: siteIn(downstream),
      method: "ligation"
    });

    it("does not take a 5' and a 3' overhang with the same bases for compatible ends", () => {
      expect(siteIn("HindIII")).toMatchObject({ overhang: "AGCT", overhangType: "5'" });
      expect(siteIn("SacI")).toMatchObject({ overhang: "AGCT", overhangType: "3'" });
      const clone = cloneWith("HindIII", "SacI");
      expect(clone.orientationUnknown).toBe(false);
      expect(clone.warnings.join(" ")).not.toMatch(/either way round/);
    });

    it("still flags two enzymes that leave the same overhang of the same kind", () => {
      const clone = cloneWith("BamHI", "BglII");
      expect(clone.orientationUnknown).toBe(true);
      expect(clone.warnings.join(" ")).toMatch(/either way round/);
    });
  });

  describe("digests for checking the clone", () => {
    const PLASMID = readFileSync(path.resolve("pA11990.gb"), "utf8");
    const VECTOR = PLASMID.slice(PLASMID.indexOf("ORIGIN") + 6).replace(/[^acgtACGT]/g, "").toUpperCase();
    const siteIn = (sequence: string, name: string): CutSite => digestSequence(sequence, true, [findEnzyme(name)!])[0]!.sites[0]!;
    const GENE = "ATGAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGG".repeat(4);

    it("finds the cloning pair whichever isoschizomer's name was chosen for it", () => {
      const clone = buildClone({
        vector: { name: "pA11990", circular: true, sequence: VECTOR },
        insert: GENE, insertName: "gene",
        upstream: siteIn(VECTOR, "MluI"), downstream: siteIn(VECTOR, "PfaAIII"), method: "ligation"
      });
      const [first] = recommendDigests({
        clone: clone.document.sequence!, vector: VECTOR,
        insertStart: clone.insertStart, insertEnd: clone.insertEnd,
        releaseWith: ["MluI", "PfaAIII"]
      });
      expect(first).toMatchObject({ purpose: "release", enzymes: ["MluI", "PfaAIII"] });
    });

    it("does not offer a band the parent vector gives as well", () => {
      const upstream = siteIn(VECTOR, "KpnI");
      const downstream = siteIn(VECTOR, "XhoI");
      const stuffer = downstream.topSnip - upstream.topSnip;
      const sameSize = "ATGC".repeat(stuffer).slice(0, stuffer - 2);
      const run = (fragment: string) => {
        const clone = buildClone({
          vector: { name: "pA11990", circular: true, sequence: VECTOR },
          insert: fragment, insertName: "gene", upstream, downstream, method: "ligation"
        });
        return recommendDigests({
          clone: clone.document.sequence!, vector: VECTOR,
          insertStart: clone.insertStart, insertEnd: clone.insertEnd,
          releaseWith: ["KpnI", "XhoI"]
        });
      };
      expect(run(sameSize).map(({ purpose }) => purpose)).not.toContain("release");
      expect(run(GENE).map(({ purpose }) => purpose)).toContain("release");
    });

    it("tells an insert from the parent's stuffer by what a gel resolves, not by a fixed gap", () => {
      const upstream = siteIn(VECTOR, "KpnI");
      const downstream = siteIn(VECTOR, "XhoI");
      const stuffer = downstream.topSnip - upstream.topSnip;
      const run = (length: number) => {
        const clone = buildClone({
          vector: { name: "pA11990", circular: true, sequence: VECTOR },
          insert: "ATGC".repeat(length).slice(0, length), insertName: "gene", upstream, downstream, method: "ligation"
        });
        return recommendDigests({
          clone: clone.document.sequence!, vector: VECTOR,
          insertStart: clone.insertStart, insertEnd: clone.insertEnd,
          releaseWith: ["KpnI", "XhoI"]
        }).map(({ purpose }) => purpose);
      };
      // A few bases longer than the stuffer is still the same band on a gel...
      expect(run(stuffer + 6)).not.toContain("release");
      // ...but a band half as long again is not, although it is less than 100 bp apart.
      expect(run(stuffer + 58)).toContain("release");
    });

    it("does not say the parent has no site for an enzyme that cuts it", () => {
      // EagI and EaeI cut this vector in the same place; the insert brings a site only EaeI reads.
      const vector = `${VECTOR.slice(0, 2000)}CGGCCG${VECTOR.slice(2000, 4500)}`;
      const flank = "ACGTACGTTTGACCAGTTCAGGTACGATCGGATTACGGCATTCAGGATCACCGATTAGCAGTCAGG";
      const clone = buildClone({
        vector: { name: "pSpliced", circular: true, sequence: vector },
        insert: `${flank}TGGCCA${flank}${flank}`, insertName: "gene",
        upstream: siteIn(vector, "XbaI"), downstream: siteIn(vector, "DraI"), method: "ligation"
      });
      const picks = recommendDigests({
        clone: clone.document.sequence!, vector,
        insertStart: clone.insertStart, insertEnd: clone.insertEnd,
        releaseWith: ["XbaI", "DraI"], limit: 40
      });
      const eaeI = picks.find(({ enzymes }) => enzymes[0] === "EaeI");
      expect(eaeI).toBeDefined();
      expect(eaeI!.vectorFragments).toEqual([vector.length]);
      expect(eaeI!.tells).not.toMatch(/no site at all/);
    });
  });

  describe("the polylinker", () => {
    it("reads a name joined to its neighbours with underscores", () => {
      for (const name of ["MCS_1", "pUC19_MCS", "T7_MCS", "MCS-2", "MCS2", "Multiple_Cloning_Site"]) {
        expect(isMcsName(name), name).toBe(true);
      }
      for (const name of ["MCSX", "PMCS", "hemcs", "promoter"]) expect(isMcsName(name), name).toBe(false);
    });

    it("lists enzymes that read the same bases and cut them differently as separate sites", () => {
      const [region] = mcsOf(polylinkerVector);
      const sma = region!.sites.find(({ names }) => names.includes("SmaI"));
      const xma = region!.sites.find(({ names }) => names.includes("XmaI"));
      expect(sma).toBeDefined();
      expect(xma).toBeDefined();
      expect(sma).not.toBe(xma);
      expect(sma!.names).not.toContain("XmaI");
    });
  });

  describe("pasted text", () => {
    it("says when it uses the first of several GenBank or EMBL records", () => {
      const genbank = "LOCUS A 8 bp DNA linear\nORIGIN\n 1 acgtacgt\n//\nLOCUS B 8 bp DNA linear\nORIGIN\n 1 ttttcccc\n//\n";
      expect(cleanPastedSequence(genbank)).toMatchObject({
        sequence: "ACGTACGT",
        warnings: [expect.stringContaining("2 GenBank records")]
      });
      const embl = "ID   A; SV 1; linear; DNA; STD; SYN; 8 BP.\nSQ   Sequence 8 BP;\n     acgtacgt 8\n//\nID   B; SV 1; linear; DNA; STD; SYN; 8 BP.\nSQ   Sequence 8 BP;\n     ttttcccc 8\n//\n";
      expect(cleanPastedSequence(embl)).toMatchObject({
        sequence: "ACGTACGT",
        warnings: [expect.stringContaining("2 EMBL records")]
      });
    });

    it("says when text before the first FASTA header was left out", () => {
      const cleaned = cleanPastedSequence("ACGTACGTAC\n>seq1\nGGGGCCCCAAAA\n");
      expect(cleaned.sequence).toBe("GGGGCCCCAAAA");
      expect(cleaned.warnings).toEqual([expect.stringContaining("before the first FASTA header")]);
    });

    describe("copied from the places sequences are copied from", () => {
      const ORIGIN_BLOCK = [
        "ORIGIN      ",
        "        1 agcgctcgct caccctcctc tacggccacg actctgggag tggggaaaca gagagccggt",
        "       61 tcctctgctg cagaagtcct cggggttcct tctcacaact ctgcgaaggg gaaagggttg",
        "      121 tgagaccca"
      ].join("\n");
      const NUMBERED_BLOCK = [
        "agcgctcgct caccctcctc tacggccacg actctgggag tggggaaaca gagagccggt",
        "       61 tcctctgctg cagaagtcct cggggttcct tctcacaact ctgcgaaggg gaaagggttg",
        "      121 tgagacccaa ccagacccca actccagctc ccagcaggag gtggctgcgc cacactcggg",
        "      181 aggcc"
      ].join("\n");
      const TAIL = [
        "aaatgt agatcatagg atagctgact ttgacagtca catttataaa",
        "     1201 gtaattcact taaagatata tatttttttc aaacaagttt tgctactttt gaaaataaat",
        "     1261 ctttctttat attgctaaaa",
        "//"
      ].join("\n");

      it("reads an ORIGIN block that was copied without its record", () => {
        const cleaned = cleanPastedSequence(ORIGIN_BLOCK);
        expect(cleaned.sequence).toHaveLength(129);
        expect(cleaned.sequence.startsWith("AGCGCTCGCTCACCCTCC")).toBe(true);
        expect(cleaned.sequence.endsWith("TGAGACCCA")).toBe(true);
        expect(cleaned).toMatchObject({ format: "genbank", warnings: [] });
      });

      it("reads a numbered block that starts in the middle of a line, and one that ends at the // line", () => {
        expect(cleanPastedSequence(NUMBERED_BLOCK)).toMatchObject({ format: "plain", warnings: [], removed: [] });
        expect(cleanPastedSequence(NUMBERED_BLOCK).sequence).toHaveLength(185);
        const tail = cleanPastedSequence(TAIL);
        expect(tail.sequence).toHaveLength(126);
        expect(tail.sequence.startsWith("AAATGTAGATCATAGG")).toBe(true);
        expect(tail.sequence.endsWith("TTGCTAAAA")).toBe(true);
        expect(tail.warnings).toEqual([]);
      });

      it("reads all three pasted one after the other", () => {
        expect(cleanPastedSequence(`${ORIGIN_BLOCK}\n\n${NUMBERED_BLOCK}\n\n${TAIL}`).sequence).toHaveLength(129 + 185 + 126);
      });

      it("copes with Windows line ends, tabs and a markdown fence", () => {
        const windows = NUMBERED_BLOCK.replace(/\n/g, "\r\n").replace(/ /g, "\t");
        expect(cleanPastedSequence(windows).sequence).toHaveLength(185);
        expect(cleanPastedSequence(`\`\`\`\n${NUMBERED_BLOCK}\n\`\`\``).sequence).toHaveLength(185);
      });

      it("leaves out a title or label that was selected along with the bases", () => {
        const titled = cleanPastedSequence(`Homo sapiens insulin (INS) gene, complete cds\n${NUMBERED_BLOCK}`);
        expect(titled.sequence).toBe(cleanPastedSequence(NUMBERED_BLOCK).sequence);
        expect(titled.warnings).toEqual([expect.stringMatching(/^Left out 7 words that do not read as DNA: Homo, sapiens/)]);

        const labelled = cleanPastedSequence("Sequence: ACGTACGTAC");
        expect(labelled.sequence).toBe("ACGTACGTAC");
        expect(labelled.warnings).toEqual(["Left out 1 word that does not read as DNA: Sequence:."]);
      });

      it("still refuses a protein, and still removes a stray letter from DNA", () => {
        const protein = cleanPastedSequence(
          "MSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTFSYGVQCFSRYPDHMKQHDFFKSAMPEG"
        );
        expect(protein.sequence).toBe("");
        expect(protein.warnings).toEqual([expect.stringContaining("looks like a protein")]);

        const stray = cleanPastedSequence("ACGTACGTACGTACGTACGTXACGTACGTACGTACGTACGT");
        expect(stray.sequence).toHaveLength(40);
        expect(stray.warnings).toEqual(["Removed X: not a nucleotide code."]);
      });

      it("takes the numbered lines of a GenBank record pasted without its ORIGIN line", () => {
        const record = [
          "LOCUS       X                129 bp    DNA     linear",
          "FEATURES             Location/Qualifiers",
          "     gene            1..129",
          '                     /gene="INS"',
          ...ORIGIN_BLOCK.split("\n").slice(1),
          "//"
        ].join("\n");
        const cleaned = cleanPastedSequence(record);
        expect(cleaned.sequence).toBe(cleanPastedSequence(ORIGIN_BLOCK).sequence);
        expect(cleaned).toMatchObject({ name: "X", format: "genbank", circular: false });
        expect(cleaned.warnings).toEqual([expect.stringContaining("No ORIGIN line was found")]);
      });
    });

    it("reads no bases from a GenBank record without an ORIGIN block, and does not guess", () => {
      const cleaned = cleanPastedSequence(
        "LOCUS       pX        20 bp    DNA     circular\nDEFINITION  some plasmid.\nFEATURES             Location/Qualifiers\n     gene            1..10\n//\n"
      );
      expect(cleaned.sequence).toBe("");
      expect(cleaned.name).toBe("pX");
      expect(cleaned.warnings).toEqual([expect.stringContaining("No ORIGIN block")]);
    });
  });

  describe("primers", () => {
    const template = "ATGAAACCCGGGTTTAAACCCGGGTTTAAACCCGGGTAA".repeat(2);

    it("asks Primer3 for no primer longer than it accepts", () => {
      expect(cloningPrimer3Request(template, { targetTm: 60, minLength: 18, maxLength: 60 }).size)
        .toMatchObject({ min: 18, max: 36 });
      expect(cloningPrimer3Request(template, { targetTm: 60, minLength: 40, maxLength: 60 }).size)
        .toEqual({ min: 36, opt: 36, max: 36 });
      expect(cloningPrimer3Request(template, { targetTm: 60, minLength: 18, maxLength: 30 }).size)
        .toEqual({ min: 18, opt: 24, max: 30 });
    });
  });
});

describe("second review of the cloning domain", () => {
  describe("the clone the other way round", () => {
    const IUPAC: Record<string, string> = {
      A: "A", C: "C", G: "G", T: "T", R: "AG", Y: "CT", S: "CG", W: "AT", K: "GT", M: "AC",
      B: "CGT", D: "AGT", H: "ACT", V: "ACG", N: "ACGT"
    };
    const concrete = (site: string): string => [...site].map((letter) => IUPAC[letter]![0]).join("");
    let seed = 7;
    const random = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const bases = (count: number): string => Array.from({ length: count }, () => "ACGT"[Math.floor(random() * 4)]).join("");
    const FILLER = bases(900);
    const INSERT = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCAC";
    const circularHas = (haystack: string, needle: string): boolean => (haystack + haystack).includes(needle);

    /** A vector with the two enzymes' sites 150 bases apart, or one site when it is one enzyme. */
    function vectorWith(first: string, second?: string): string {
      return FILLER.slice(0, 300) + concrete(findEnzyme(first)!.site) + FILLER.slice(300, 450) +
        (second ? concrete(findEnzyme(second)!.site) : "") + FILLER.slice(450, 750);
    }

    function cloneOf(vectorSequence: string, first: string, second?: string) {
      const sites = digestSequence(vectorSequence, true, [findEnzyme(first)!, findEnzyme(second ?? first)!]);
      const of = (name: string) => sites.find(({ enzyme }) => enzyme.name === name)?.sites ?? [];
      const a = of(first)[0]!;
      const b = second ? of(second)[0]! : a;
      const [upstream, downstream] = !second || a.start < b.start ? [a, b] : [b, a];
      return {
        upstream, downstream,
        clone: buildClone({
          vector: { name: "v", circular: true, sequence: vectorSequence },
          insert: INSERT, insertName: "i", upstream, downstream, method: "ligation"
        })
      };
    }

    /** Lengths of the pieces a circular sequence falls into when cut by the enzymes, longest first. */
    function cutLengths(sequence: string, names: string[]): number[] {
      const snips = digestSequence(sequence, true, names.map((name) => findEnzyme(name)!))
        .flatMap(({ sites }) => sites.map(({ topSnip }) => topSnip)).sort((a, b) => a - b);
      return snips
        .map((position, index) => (snips[(index + 1) % snips.length]! - position + sequence.length) % sequence.length || sequence.length)
        .sort((a, b) => b - a);
    }

    /**
     * Joins the four strands of the backbone and the insert piece both ways round, the way
     * a ligase would, and asks whether each product really holds them.
     */
    function ligationsAgree(vectorSequence: string, up: CutSite, down: CutSite, clone: ReturnType<typeof buildClone>): boolean {
      const wrap = (from: number, to: number): string =>
        from <= to ? vectorSequence.slice(from, to) : vectorSequence.slice(from) + vectorSequence.slice(0, to);
      const pieceTop = vectorSequence.slice(up.topSnip, up.end + 1) + INSERT + vectorSequence.slice(down.start, down.topSnip);
      const pieceBottomSpan = vectorSequence.slice(up.bottomSnip, up.end + 1) + INSERT + vectorSequence.slice(down.start, down.bottomSnip);
      const pieceBottom = reverseComplement(pieceBottomSpan);
      const backboneTop = clone.backbone.sequence;
      const backboneBottom = reverseComplement(wrap(down.bottomSnip, up.bottomSnip));
      const same = clone.document.sequence!;
      const other = clone.oppositeOrientation;
      if (!other) return false;
      const sameWay = circularHas(same, backboneTop) && circularHas(same, pieceTop)
        && circularHas(reverseComplement(same), backboneBottom) && circularHas(reverseComplement(same), pieceBottom);
      const otherWay = circularHas(other, backboneTop) && circularHas(other, pieceBottom)
        && circularHas(reverseComplement(other), backboneBottom) && circularHas(reverseComplement(other), pieceTop);
      return sameWay && otherWay;
    }

    it("is what a ligase makes when the insert is turned round, for every pair of ends that pair", () => {
      const enzymes = listEnzymes().filter((enzyme) => !enzyme.isType2S && enzyme.site.length >= 4);
      const usable = enzymes.map((enzyme) => {
        const v = FILLER.slice(0, 300) + concrete(enzyme.site) + FILLER.slice(300, 600);
        const found = digestSequence(v, true, [enzyme])[0]?.sites;
        return found?.length === 1 && !found[0]!.unusable ? { enzyme, site: found[0]! } : null;
      }).filter((item): item is NonNullable<typeof item> => item !== null);

      let checked = 0;
      const wrong: string[] = [];
      for (const x of usable) {
        for (const y of usable) {
          if (x.site.overhangType !== y.site.overhangType) continue;
          if (x.site.overhang !== reverseComplement(y.site.overhang)) continue;
          if (x !== y && x.enzyme.name === y.enzyme.name) continue;
          const single = x === y;
          const v = vectorWith(x.enzyme.name, single ? undefined : y.enzyme.name);
          const sites = digestSequence(v, true, [x.enzyme, y.enzyme]);
          const count = (name: string) => sites.find(({ enzyme }) => enzyme.name === name)?.sites.length ?? 0;
          if (count(x.enzyme.name) !== 1 || count(y.enzyme.name) !== 1) continue;
          const { upstream, downstream, clone } = cloneOf(v, x.enzyme.name, single ? undefined : y.enzyme.name);
          // The overhang of some enzymes depends on the bases next to the site; judge the
          // ends this vector really gives, by the rule itself and not by the code under test.
          if (upstream.overhangType !== downstream.overhangType) continue;
          if (upstream.overhang !== reverseComplement(downstream.overhang)) continue;
          checked += 1;
          if (!clone.orientationUnknown || !ligationsAgree(v, upstream, downstream, clone)) {
            wrong.push(upstream.enzyme + "/" + downstream.enzyme);
          }
        }
      }
      expect(checked).toBeGreaterThan(1000);
      expect(wrong.slice(0, 12)).toEqual([]);
      // It digests a vector for each of the thousands of pairs, so it takes a couple of
      // seconds here and about three times that on a shared CI machine.
    }, 30_000);

    it("keeps the hybrid joins that neither enzyme cuts, which the plain flip of the insert does not", () => {
      for (const [first, second] of [["BamHI", "BglII"], ["XbaI", "SpeI"], ["SalI", "XhoI"]] as const) {
        const v = vectorWith(first, second);
        const { upstream, downstream, clone } = cloneOf(v, first, second);
        expect(clone.orientationUnknown).toBe(true);
        const other = clone.oppositeOrientation!;
        expect(other).toHaveLength(clone.document.sequence!.length);
        expect(other).not.toBe(clone.document.sequence);
        expect(ligationsAgree(v, upstream, downstream, clone)).toBe(true);
        // Joined the other way round, the two ends make sites that neither enzyme recognises.
        const enzymes = [findEnzyme(first)!, findEnzyme(second)!];
        const total = (sequence: string): number =>
          digestSequence(sequence, true, enzymes).reduce((sum, { sites }) => sum + sites.length, 0);
        expect(total(other)).toBeLessThan(total(clone.document.sequence!));
      }
    });

    it("lets the digest that reads the direction cut the other clone as it really cuts", () => {
      const plasmid = readFileSync(path.resolve("pA11990.gb"), "utf8");
      const backbone = plasmid.slice(plasmid.indexOf("ORIGIN") + 6).replace(/[^acgtACGT]/g, "").toUpperCase();
      // sfGFP, with its own XhoI site spelled away so that SalI and XhoI each cut the clone once.
      const gene = "ATGAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCCGTGGAGAGGGTGAAGGTGATGCTACAAACGGAAAACTCACCCTTAAATTTATTTGCACTACTGGAAAACTACCTGTTCCGTGGCCAACACTTGTCACTACTCTGACCTATGGTGTTCAATGCTTTTCCCGTTATCCGGATCATATGAAACGGCATGACTTTTTCAAGAGTGCCATGCCCGAAGGTTATGTACAGGAACGCACTATATCTTTCAAAGATGACGGGACCTACAAGACGCGTGCTGAAGTCAAGTTTGAAGGTGATACCCTTGTTAATCGTATCGAGTTAAAAGGTATTGATTTTAAAGAAGATGGAAACATTCTTGGACACAAACTGGAGTACAACTTTAACTCACACAATGTATACATCACGGCAGACAAACAAAAGAATGGAATCAAAGCTAACTTCAAAATTCGCCACAACGTTGAAGATGGTTCCGTTCAACTAGCAGACCATTATCAACAAAATACTCCAATTGGCGATGGCCCTGTCCTTTTACCAGACAACCATTACCTGTCGACACAATCTGCCCTTTCGAAAGATCCCAACGAAAAGCGTGACCACATGGTCCTTCTTGAGTTTGTAACTGCTGCTGGGATTACACATGGCATGGATGAGCTCTACAAATAA";
      const site = (name: string): CutSite => digestSequence(backbone, true, [findEnzyme(name)!])[0]!.sites[0]!;
      const clone = buildClone({
        vector: { name: "pA11990", circular: true, sequence: backbone },
        insert: gene, insertName: "gene", upstream: site("SalI"), downstream: site("XhoI"), method: "ligation"
      });
      expect(clone.orientationUnknown).toBe(true);
      const picks = recommendDigests({
        clone: clone.document.sequence!, vector: backbone, insertStart: clone.insertStart, insertEnd: clone.insertEnd,
        releaseWith: ["SalI", "XhoI"], orientationUnknown: true, oppositeClone: clone.oppositeOrientation!
      });
      const orientation = picks.find(({ purpose }) => purpose === "orientation");
      expect(orientation).toBeDefined();
      expect(orientation!.fragments).toEqual(cutLengths(clone.document.sequence!, orientation!.enzymes));
      expect(orientation!.flippedFragments).toEqual(cutLengths(clone.oppositeOrientation!, orientation!.enzymes));
      expect(orientation!.flippedFragments).not.toEqual(orientation!.fragments);
    });

    it("reads the direction from the clone that will really be made, not from a flipped copy of the insert", () => {
      let compared = 0;
      for (let round = 0; round < 12; round += 1) {
        const filler = bases(1400);
        const gene = bases(40) + "ATG" + bases(500) + "TAA" + bases(30);
        for (const [first, second] of [["BamHI", "BglII"], ["XbaI", "SpeI"], ["SalI", "XhoI"]] as const) {
          const v = filler.slice(0, 500) + concrete(findEnzyme(first)!.site) + filler.slice(500, 650)
            + concrete(findEnzyme(second)!.site) + filler.slice(650, 1200);
          const digest = digestSequence(v, true, [findEnzyme(first)!, findEnzyme(second)!]);
          const sites = (name: string) => digest.find(({ enzyme }) => enzyme.name === name)?.sites ?? [];
          if (sites(first).length !== 1 || sites(second).length !== 1) continue;
          const [upstream, downstream] = sites(first)[0]!.start < sites(second)[0]!.start
            ? [sites(first)[0]!, sites(second)[0]!] : [sites(second)[0]!, sites(first)[0]!];
          const clone = buildClone({
            vector: { name: "v", circular: true, sequence: v }, insert: gene, insertName: "g",
            upstream, downstream, method: "ligation"
          });
          const orientation = recommendDigests({
            clone: clone.document.sequence!, vector: v, insertStart: clone.insertStart, insertEnd: clone.insertEnd,
            releaseWith: [first, second], orientationUnknown: true, oppositeClone: clone.oppositeOrientation!
          }).find(({ purpose }) => purpose === "orientation");
          if (!orientation) continue;
          compared += 1;
          expect(orientation.flippedFragments).toEqual(cutLengths(clone.oppositeOrientation!, orientation.enzymes));
        }
      }
      expect(compared).toBeGreaterThan(10);
    });

    it("tells which ends can join each other", () => {
      const site = (name: string): CutSite => digestSequence(vectorWith(name), true, [findEnzyme(name)!])[0]!.sites[0]!;
      expect(endsPair(site("EcoRI"), site("EcoRI"))).toBe(true);
      expect(endsPair(site("BamHI"), site("BglII"))).toBe(true);
      expect(endsPair(site("XbaI"), site("SpeI"))).toBe(true);
      expect(endsPair(site("EcoRI"), site("BamHI"))).toBe(false);
      expect(endsPair(site("StuI"), site("SmaI"))).toBe(true);
      expect(endsPair(site("HindIII"), site("SacI"))).toBe(false);
    });

    it("does not offer the other way round for a single cut that leaves a non-palindromic end", () => {
      const enzyme = listEnzymes().filter((candidate) => !candidate.isType2S && candidate.site.length >= 4).find((candidate) => {
        const found = digestSequence(vectorWith(candidate.name), true, [candidate])[0]?.sites;
        const only = found?.length === 1 ? found[0]! : undefined;
        return only !== undefined && !only.unusable && only.overhangType !== "blunt" && only.overhang !== reverseComplement(only.overhang);
      });
      expect(enzyme).toBeDefined();
      const v = vectorWith(enzyme!.name);
      const { clone } = cloneOf(v, enzyme!.name);
      expect(clone.orientationUnknown).toBe(false);
      expect(clone.oppositeOrientation).toBeUndefined();
      // The two ends of one cut are halves of one duplex, so they always re-ligate to the parent
      // plasmid; what a non-palindromic overhang rules out is the insert going in backwards.
      expect(clone.warnings.join(" ")).toMatch(/only one way round/);
      expect(clone.warnings.join(" ")).toMatch(/close on itself again/);
      expect(clone.warnings.join(" ")).not.toMatch(/cannot close on itself/);
    });

    it("says how the two ends pair in each case", () => {
      const warn = (first: string, second?: string): string => cloneOf(vectorWith(first, second), first, second).clone.warnings.join(" ");
      expect(warn("StuI", "SmaI")).toMatch(/Both ends are blunt/);
      expect(warn("EcoRI")).toMatch(/free to go in either way round/);
      expect(warn("BamHI", "BglII")).toMatch(/Both ends leave the same overhang/);
      expect(warn("EcoRI", "BamHI")).not.toMatch(/either way round/);
    });
  });

  describe("the reading frame check on large clones", () => {
    it("treats a range across the origin as two stretches", () => {
      expect(rangesOverlap(100, [90, 5], [2, 3])).toBe(true);
      expect(rangesOverlap(100, [90, 5], [6, 89])).toBe(false);
      expect(rangesOverlap(100, [90, 5], [95, 99])).toBe(true);
      expect(rangesOverlap(100, [10, 20], [20, 30])).toBe(true);
      expect(rangesOverlap(100, [10, 20], [21, 30])).toBe(false);
      expect(rangesOverlap(0, [0, 1], [0, 1])).toBe(false);
      expect(rangeCovers(100, [90, 20], [95, 5])).toBe(true);
      expect(rangeCovers(100, [90, 20], [95, 25])).toBe(false);
      expect(rangeCovers(100, [10, 20], [90, 5])).toBe(false);
    });

    it("gives the same answer as walking every base", () => {
      const walk = (length: number, [start, end]: [number, number]): Set<number> => {
        const covered = new Set<number>();
        let index = ((start % length) + length) % length;
        const last = ((end % length) + length) % length;
        for (let step = 0; step < length; step += 1) {
          covered.add(index);
          if (index === last) break;
          index = (index + 1) % length;
        }
        return covered;
      };
      let state = 11;
      const next = (limit: number): number => (state = (state * 1664525 + 1013904223) >>> 0) % limit;
      for (let round = 0; round < 3000; round += 1) {
        const length = 5 + next(60);
        const first: [number, number] = [next(length), next(length)];
        const second: [number, number] = [next(length), next(length)];
        const a = walk(length, first);
        const b = walk(length, second);
        expect(rangesOverlap(length, first, second)).toBe([...a].some((index) => b.has(index)));
        expect(rangeCovers(length, first, second)).toBe([...b].every((index) => a.has(index)));
      }
    });

    it("stays fast when the clone is large", () => {
      const insert = "ATG" + "GCTAAGTTCGAC".repeat(2500) + "TAA";
      const flank = (start: number): string => {
        let state = start;
        let out = "";
        for (let index = 0; index < 50_000; index += 1) {
          state = (state * 1664525 + 1013904223) >>> 0;
          out += "ACGT"[state >>> 30];
        }
        return out;
      };
      const sequence = flank(3) + insert + flank(5);
      const started = performance.now();
      const check = checkClonedOrf(sequence, 50_000, 50_000 + insert.length - 1);
      expect(performance.now() - started).toBeLessThan(5000);
      expect(check).toBeDefined();
    });
  });

  describe("Primer3's limits", () => {
    const limits = { targetTm: 60, minLength: 18, maxLength: 32 };

    it("knows the longest primer the bundled program accepts", () => {
      expect(PRIMER3_MAX_SIZE).toBe(36);
    });

    it("keeps the shortest template in step with what the request accepts", () => {
      const request = (length: number) => ({
        sequence: "A".repeat(length), sequenceId: "t", task: "cloning", numReturn: 5,
        productSizeRange: length + "-" + length,
        size: { min: 18, opt: 20, max: 27 }, tm: { min: 57, opt: 60, max: 63 }, gc: { min: 20, opt: 50, max: 80 }
      });
      expect(primerDesignRequestSchema.safeParse(request(PRIMER3_MIN_TEMPLATE)).success).toBe(true);
      expect(primerDesignRequestSchema.safeParse(request(PRIMER3_MIN_TEMPLATE - 1)).success).toBe(false);
    });

    it("goes straight to melting temperature for an insert it cannot design from", () => {
      expect(primer3Unavailable("ACGT".repeat(4), limits)).toMatch(/shorter than the 20/);
      expect(primer3Unavailable("ACGT".repeat(5), limits)).toBeNull();
    });

    it("does the same when the shortest primer asked for is longer than it can make", () => {
      expect(primer3Unavailable("ACGT".repeat(20), { ...limits, minLength: PRIMER3_MAX_SIZE + 1, maxLength: 60 }))
        .toMatch(/cannot design primers of 37 bases/);
      expect(primer3Unavailable("ACGT".repeat(20), { ...limits, minLength: PRIMER3_MAX_SIZE, maxLength: 60 })).toBeNull();
    });
  });

  describe("pasted text with invisible characters", () => {
    it("ignores zero-width characters between the bases", () => {
      const cleaned = cleanPastedSequence("ACGT​ACGT‌‍AC⁠GT­AC﻿GT");
      expect(cleaned.sequence).toBe("ACGTACGTACGTACGT");
      expect(cleaned.removed).toEqual([]);
      expect(cleaned.warnings).toEqual([]);
    });

    it("does not let them split a word of bases into one that is dropped as text", () => {
      const cleaned = cleanPastedSequence("Sequence​: ACGTACGT​ACGTACGTACGT");
      expect(cleaned.sequence).toBe("ACGTACGTACGTACGTACGT");
    });
  });
});
