/**
 * コミットに乗っている ref のチップ（docs/DESIGN.md §6.3）。
 *
 * 行に収まらない場合は `+N` に畳み、ホバーで全件を出す。**`+N` を押すと畳んだものを選んで操作できる**（T-48）。畳む判断は**幅の実測ではなく
 * 件数**で行う。実測すると行ごとにレイアウトが発生し、仮想スクロールが目に見えて重くなる。
 */
import { ja } from "../../i18n/ja";
import type { RefEntry } from "../../lib/ipc";
import { moreChipTitle, splitChips } from "../../lib/refChips";
import { isHeadRef } from "../../lib/refTree";
import { ContainmentMark } from "../common/ContainmentMark";

/** 1 行に出すチップの上限。これを超えたぶんは `+N` に畳む。 */
export const MAX_CHIPS = 3;

export function RefChips({
  refs,
  headBranch,
  detachedHead,
  onContextMenu,
  onMoreMenu,
  onJumpSquash,
}: {
  refs: RefEntry[];
  /** HEAD が乗っているローカルブランチの**短い名前**。detached なら null。 */
  headBranch: string | null;
  /** この行が detached HEAD の位置か。 */
  detachedHead: boolean;
  /**
   * チップの右クリック（T-18）。**行の右クリックとは別のメニュー**を出す。
   *
   * 行はコミットに対する操作、チップはその ref に対する操作。
   */
  onContextMenu: (entry: RefEntry, x: number, y: number) => void;
  /**
   * `+N` を押した（左でも右でも。T-48）。**畳んだものを選ばせてから**、選んだ ref のいつもの
   * メニューを出す — `+N` だけではどれを指しているか決まらないため。
   */
  onMoreMenu: (hidden: RefEntry[], x: number, y: number) => void;
  /** 取り込まれているかの印のクリック（T-38）。squash コミットへ飛ぶ。 */
  onJumpSquash: (sha: string) => void;
}) {
  if (refs.length === 0 && !detachedHead) return null;

  const { shown, hidden } = splitChips(refs, MAX_CHIPS);
  // **行の選択・行のメニューへ流さない**（チップの右クリックと同じ扱い）。
  const openMore = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onMoreMenu(hidden, event.clientX, event.clientY);
  };

  return (
    <span className="chips">
      {detachedHead && <span className="chip chip--head">{ja.commits.detachedHead}</span>}
      {shown.map((entry) => (
        <span
          key={entry.name}
          className={
            `chip chip--${kindClass(entry.kind)}` +
            `${isHeadRef(entry, headBranch) ? " chip--head" : ""}` +
            `${entry.orphan ? " chip--orphan" : ""}`
          }
          title={entry.orphan ? `${entry.name}
${ja.commits.orphanHint}` : entry.name}
          // **行のメニューへ流さない。** 流すとコミット用のメニューが上書きしてしまう。
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onContextMenu(entry, event.clientX, event.clientY);
          }}
        >
          {/* 幹と繋がっていない履歴。グラフではその島のルートで線が止まる。 */}
          {entry.orphan && <span className="chip__mark">{ja.commits.orphanMark}</span>}
          {/* 取り込まれているか（T-38）。`+N` に畳まれたぶんには付けない。 */}
          {entry.kind !== "tag" && (
            <ContainmentMark entry={entry} variant="chip" onJumpSquash={onJumpSquash} />
          )}
          {entry.shortName}
        </span>
      ))}
      {hidden.length > 0 && (
        <span
          className="chip chip--more"
          title={moreChipTitle(hidden)}
          onClick={openMore}
          onContextMenu={openMore}
        >
          {ja.commits.moreRefs(hidden.length)}
        </span>
      )}
    </span>
  );
}

function kindClass(kind: RefEntry["kind"]): string {
  switch (kind) {
    case "localBranch":
      return "local";
    case "remoteBranch":
      return "remote";
    case "tag":
      return "tag";
  }
}

/**
 * ref を指すコミットごとにまとめる。
 *
 * 並びは ローカル → リモート → タグ。同じ行に何本も乗るとき、どれが手元の
 * ブランチかを最初に見せたい。**グラフ外の ref は除く**（指す行が無い）。
 */
export function groupRefsBySha(refs: RefEntry[]): Map<string, RefEntry[]> {
  const order = { localBranch: 0, remoteBranch: 1, tag: 2 } as const;
  const grouped = new Map<string, RefEntry[]>();

  for (const entry of refs) {
    if (entry.outOfGraph) continue;
    const list = grouped.get(entry.target);
    if (list === undefined) grouped.set(entry.target, [entry]);
    else list.push(entry);
  }

  for (const list of grouped.values()) {
    list.sort((a, b) => order[a.kind] - order[b.kind] || a.shortName.localeCompare(b.shortName));
  }
  return grouped;
}
