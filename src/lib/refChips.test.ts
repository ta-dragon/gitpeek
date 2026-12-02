import { describe, expect, it } from "vitest";

import type { RefEntry } from "./ipc";
import { hiddenRefLabel, moreChipTitle, splitChips } from "./refChips";

// 文言そのものは assert しない（CLAUDE.md §8）。見るのは分け方と、見分けが付くこと。

function ref(kind: RefEntry["kind"], shortName: string): RefEntry {
  const prefix = { localBranch: "refs/heads/", remoteBranch: "refs/remotes/", tag: "refs/tags/" }[
    kind
  ];
  return {
    name: `${prefix}${shortName}`,
    shortName,
    kind,
    target: "a".repeat(40),
    upstream: null,
    outOfGraph: false,
    orphan: false,
  };
}

const refs = [
  ref("localBranch", "main"),
  ref("localBranch", "feature"),
  ref("remoteBranch", "origin/main"),
  ref("remoteBranch", "origin/feature"),
  ref("tag", "v1.0"),
];

describe("splitChips", () => {
  it("決めた本数までを出し、残りを畳む。並びは渡した順のまま", () => {
    const { shown, hidden } = splitChips(refs, 3);
    expect(shown.map((entry) => entry.shortName)).toEqual(["main", "feature", "origin/main"]);
    expect(hidden.map((entry) => entry.shortName)).toEqual(["origin/feature", "v1.0"]);
  });

  it("本数に収まれば何も畳まない", () => {
    expect(splitChips(refs.slice(0, 2), 3).hidden).toEqual([]);
    expect(splitChips([], 3)).toEqual({ shown: [], hidden: [] });
  });
});

describe("hiddenRefLabel", () => {
  it("名前を含み、同じ名前でも種類が違えば見分けられる", () => {
    const local = hiddenRefLabel(ref("localBranch", "main"));
    const tag = hiddenRefLabel(ref("tag", "main"));
    expect(local).toContain("main");
    expect(local).not.toBe(tag);
  });

  it("3 種類とも書き分ける", () => {
    const labels = (["localBranch", "remoteBranch", "tag"] as const).map((kind) =>
      hiddenRefLabel(ref(kind, "x")),
    );
    expect(new Set(labels).size).toBe(3);
  });
});

describe("moreChipTitle", () => {
  it("畳んだものの名前を 1 行ずつ並べ、押せることを添える", () => {
    const lines = moreChipTitle(splitChips(refs, 3).hidden).split("\n");
    expect(lines.slice(0, 2)).toEqual(["origin/feature", "v1.0"]);
    expect(lines).toHaveLength(3);
  });
});
