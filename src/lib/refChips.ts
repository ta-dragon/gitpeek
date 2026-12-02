/**
 * コミットの行に乗る ref チップの分け方（docs/DESIGN.md §6.3。T-48 で純関数へ出した）。
 *
 * 1 行に出すのは `max` 本まで、残りは `+N` に畳む（**幅ではなく件数**で決める — 実測すると
 * 仮想スクロールが重くなる）。`+N` を押すと、畳んだものを 1 段目のメニューに並べ、選んだ ref の
 * いつものメニュー（チップの右クリックと同じもの）を出す。
 */
import { ja } from "../i18n/ja";
import type { RefEntry } from "./ipc";

/** 出すものと畳むもの。**並びは渡した順のまま**（`groupRefsBySha` の ローカル → リモート → タグ）。 */
export function splitChips(
  refs: readonly RefEntry[],
  max: number,
): { shown: RefEntry[]; hidden: RefEntry[] } {
  return { shown: refs.slice(0, max), hidden: refs.slice(max) };
}

/**
 * 1 段目のメニューの 1 行。**メニューにはチップの色が出ない**ので、名前の前に種類を書く
 * （同じ名前のローカルとリモートが並んでも見分けられる）。
 */
export function hiddenRefLabel(entry: RefEntry): string {
  return ja.commits.hiddenRef(ja.commits.refKind[entry.kind], entry.shortName);
}

/** `+N` のツールチップ。**畳んだものの名前を並べ**、押せることを添える。 */
export function moreChipTitle(hidden: readonly RefEntry[]): string {
  return [...hidden.map((entry) => entry.shortName), ja.commits.moreRefsHint].join("\n");
}
