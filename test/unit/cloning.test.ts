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
  digestSequence,
  describeMcs,
  findEnzyme,
  findMcsRegions,
  isInsideMcs,
  listEnzymes,
  mcsRegionAt,
  reverseComplement,
  translate
} from "../../src/renderer/domain/cloning";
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
